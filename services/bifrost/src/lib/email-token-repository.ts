import { type Db, type Queryable, type SqlFragment, sql } from 'saga'

export type EmailPurpose = 'verify_email' | 'reset_password'

type EmailKind = 'link' | 'notice' | 'code'

/** The most emails that can have gone out in a day for one of `kind` to still go. */
export interface EmailLimits {
	kind: EmailKind
	/** Of any kind, to all addresses. */
	total: number
	/** Of any kind, to addresses no one has proven are theirs. */
	unverified: number
	/** Of `kind`, to any one address. */
	recipient: number
}

/** Lets other writers wait, so two emails can't both take the last room. */
async function lockSentEmails(tx: Queryable): Promise<void> {
	await tx.exec(sql`LOCK TABLE sent_emails IN EXCLUSIVE MODE`)
}

/**
 * Counts an email to `to` as sent, unless it would pass one of `limits` for the
 * last day. Returns false, and counts nothing, when it would. Runs under
 * {@link lockSentEmails}.
 */
async function countSent(
	tx: Queryable,
	to: string,
	verified: boolean,
	limits: EmailLimits,
): Promise<boolean> {
	const sent = await tx.one<{ total: number; unverified: number; recipient: number }>(
		sql`
			SELECT
				count(*)::int AS total,
				count(*) FILTER (WHERE NOT verified)::int AS unverified,
				count(*) FILTER (WHERE recipient = ${to} AND kind = ${limits.kind})::int AS recipient
			FROM sent_emails
			WHERE sent_at > now() - interval '1 day'
		`,
	)

	if (
		sent.total >= limits.total ||
		sent.recipient >= limits.recipient ||
		(!verified && sent.unverified >= limits.unverified)
	) {
		return false
	}

	await tx.exec(
		sql`INSERT INTO sent_emails (recipient, verified, kind) VALUES (${to}, ${verified}, ${limits.kind})`,
	)

	return true
}

interface CountedEmail {
	email: { to: string; verified: boolean }
	limits: EmailLimits
}

interface SendOptions extends CountedEmail {
	/** The least seconds since the last one. */
	interval: number
	/** A second email that goes with the first. */
	also?: CountedEmail
}

interface EmailChange {
	userId: string
	/** The session that asked, the only one that can finish it. */
	sessionId: string
	email: string
	codeHash: string
	/** The hash of the code sent to the email the user has now, or null when none was. */
	currentCodeHash: string | null
	expiresAt: Date
}

/**
 * Runs `store` and counts the email that carries what it stores against
 * `limits`. Stores and counts nothing when `recent` finds one that is less than
 * `interval` seconds old (`recently_sent`), or when the email would pass a limit
 * (`over_budget`).
 */
function storeAndCount(
	db: Db,
	recent: SqlFragment,
	store: SqlFragment,
	{ interval, email, limits, also }: SendOptions,
) {
	return db.tx(async (tx) => {
		// Taken before the checks, so two emails can't both pass them.
		await lockSentEmails(tx)

		const sent = await tx.first(
			sql`${recent} AND created_at > now() - make_interval(secs => ${interval})`,
		)

		if (sent) return 'recently_sent' as const

		if (!(await countSent(tx, email.to, email.verified, limits))) return 'over_budget' as const

		if (also && !(await countSent(tx, also.email.to, also.email.verified, also.limits))) {
			return 'over_budget' as const
		}

		await tx.exec(store)

		return 'created' as const
	})
}

export function createEmailTokenRepository(db: Db) {
	return {
		/**
		 * Stores a link for the user, replacing their live link of the same purpose,
		 * unless {@link storeAndCount} refuses it.
		 */
		async createToken(
			id: string,
			userId: string,
			purpose: EmailPurpose,
			expiresAt: Date,
			options: SendOptions,
		) {
			return storeAndCount(
				db,
				sql`SELECT 1 FROM email_tokens WHERE user_id = ${userId} AND purpose = ${purpose}`,
				sql`
					INSERT INTO email_tokens (id, user_id, purpose, expires_at)
					VALUES (${id}, ${userId}, ${purpose}, ${expiresAt})
					ON CONFLICT (user_id, purpose) DO UPDATE
					SET id = EXCLUDED.id, created_at = now(), expires_at = EXCLUDED.expires_at
				`,
				options,
			)
		},

		/**
		 * Stores a second-step code for the session, replacing its live one, unless
		 * {@link storeAndCount} refuses it.
		 */
		async createCode(sessionId: string, hash: string, expiresAt: Date, options: SendOptions) {
			return storeAndCount(
				db,
				sql`SELECT 1 FROM email_codes WHERE session_id = ${sessionId}`,
				sql`
					INSERT INTO email_codes (session_id, code_hash, expires_at)
					VALUES (${sessionId}, ${hash}, ${expiresAt})
					ON CONFLICT (session_id) DO UPDATE
					SET code_hash = EXCLUDED.code_hash, created_at = now(), expires_at = EXCLUDED.expires_at
				`,
				options,
			)
		},

		/** Uses the live code of the session. Returns false when `hash` is not it. */
		async useCode(sessionId: string, hash: string) {
			const deleted = await db.exec(
				sql`
					DELETE FROM email_codes
					WHERE session_id = ${sessionId} AND code_hash = ${hash} AND expires_at > now()
				`,
			)

			return deleted > 0
		},

		/** Forgets the code of a session whose email failed, so another can go at once. */
		async deleteCode(sessionId: string) {
			await db.exec(sql`DELETE FROM email_codes WHERE session_id = ${sessionId}`)
		},

		async deleteExpiredCodes() {
			return db.exec(sql`DELETE FROM email_codes WHERE expires_at <= now()`)
		},

		/**
		 * Stores the email that the user wants to change to, replacing the last one
		 * they asked for, unless {@link storeAndCount} refuses it.
		 */
		async createEmailChange(change: EmailChange, options: SendOptions) {
			return storeAndCount(
				db,
				sql`SELECT 1 FROM email_changes WHERE user_id = ${change.userId}`,
				sql`
					INSERT INTO email_changes
						(user_id, session_id, email, code_hash, current_code_hash, expires_at)
					VALUES (
						${change.userId}, ${change.sessionId}, ${change.email}, ${change.codeHash},
						${change.currentCodeHash}, ${change.expiresAt}
					)
					ON CONFLICT (user_id) DO UPDATE
					SET session_id = EXCLUDED.session_id, email = EXCLUDED.email,
						code_hash = EXCLUDED.code_hash, current_code_hash = EXCLUDED.current_code_hash,
						failed_tries = 0, created_at = now(), expires_at = EXCLUDED.expires_at
				`,
				options,
			)
		},

		/**
		 * Finishes the email change that the session asked for: sets the email, marks
		 * it verified, and deletes the user's other sessions and the links and codes
		 * sent to the old email. Returns the old email, or null when a code is wrong,
		 * the change is not live, or another user has the email. The `limit`th wrong
		 * try deletes the change.
		 */
		async confirmEmailChange(
			{
				userId,
				sessionId,
				codeHash,
				currentCodeHash,
			}: Pick<EmailChange, 'userId' | 'sessionId' | 'codeHash' | 'currentCodeHash'>,
			limit: number,
		) {
			return db.tx(async (tx) => {
				const change = await tx.first<{
					email: string
					code_hash: string
					current_code_hash: string | null
					failed_tries: number
				}>(
					sql`
						SELECT email, code_hash, current_code_hash, failed_tries
						FROM email_changes
						WHERE user_id = ${userId} AND session_id = ${sessionId} AND expires_at > now()
						FOR UPDATE
					`,
				)

				if (!change) return null

				const correct =
					change.code_hash === codeHash &&
					(change.current_code_hash === null || change.current_code_hash === currentCodeHash)

				if (!correct && change.failed_tries + 1 < limit) {
					await tx.exec(
						sql`UPDATE email_changes SET failed_tries = failed_tries + 1 WHERE user_id = ${userId}`,
					)

					return null
				}

				await tx.exec(sql`DELETE FROM email_changes WHERE user_id = ${userId}`)

				if (!correct) return null

				const changed = await tx.first<{ old_email: string }>(
					sql`
						UPDATE users SET email = ${change.email}, is_verified = true
						FROM (SELECT email FROM users WHERE id = ${userId}) old
						WHERE id = ${userId}
						AND NOT EXISTS (SELECT 1 FROM users WHERE email = ${change.email})
						RETURNING old.email AS old_email
					`,
				)

				if (!changed) return null

				await tx.exec(sql`DELETE FROM email_tokens WHERE user_id = ${userId}`)

				await tx.exec(sql`DELETE FROM email_codes WHERE session_id = ${sessionId}`)

				await tx.exec(sql`DELETE FROM sessions WHERE user_id = ${userId} AND id <> ${sessionId}`)

				return changed.old_email
			})
		},

		/** Forgets an email change whose email failed, so the user can ask again at once. */
		async deleteEmailChange(userId: string) {
			await db.exec(sql`DELETE FROM email_changes WHERE user_id = ${userId}`)
		},

		async deleteExpiredEmailChanges() {
			return db.exec(sql`DELETE FROM email_changes WHERE expires_at <= now()`)
		},

		/**
		 * Uses a live verification link and marks its user's email verified. Returns
		 * the user's id, or null when the link is not live.
		 */
		async verifyEmail(id: string) {
			const verified = await db.first<{ id: string }>(
				sql`
					WITH used AS (
						DELETE FROM email_tokens
						WHERE id = ${id} AND purpose = 'verify_email' AND expires_at > now()
						RETURNING user_id
					)
					UPDATE users SET is_verified = true
					WHERE id = (SELECT user_id FROM used)
					RETURNING id
				`,
			)

			return verified?.id ?? null
		},

		/**
		 * Uses a live reset link: sets the password, marks the email verified,
		 * clears the failed logins of the email, and deletes the user's sessions and
		 * other links. With `removeSignIns`, also deletes every passkey, authenticator
		 * app, recovery code and connected account, so one someone else added can't
		 * outlive the reset. Returns the user's id, or null when the link is not live.
		 */
		async resetPassword(
			id: string,
			hashedPassword: string,
			{ removeSignIns = false }: { removeSignIns?: boolean } = {},
		) {
			return db.tx(async (tx) => {
				const used = await tx.first<{ user_id: string }>(
					sql`
						DELETE FROM email_tokens
						WHERE id = ${id} AND purpose = 'reset_password' AND expires_at > now()
						RETURNING user_id
					`,
				)

				if (!used) return null

				// The link reached the inbox, so the email is the user's.
				const user = await tx.one<{ email: string }>(
					sql`
						UPDATE users SET hashed_password = ${hashedPassword}, is_verified = true
						WHERE id = ${used.user_id}
						RETURNING email
					`,
				)

				// The wrong passwords before the reset no longer hold back a sign-in.
				await tx.exec(sql`DELETE FROM failed_logins WHERE email = ${user.email}`)

				await tx.exec(sql`DELETE FROM email_tokens WHERE user_id = ${used.user_id}`)

				await tx.exec(sql`DELETE FROM sessions WHERE user_id = ${used.user_id}`)

				if (removeSignIns) {
					for (const table of [
						sql`passkeys`,
						sql`totp_secrets`,
						sql`recovery_codes`,
						sql`identities`,
					]) {
						await tx.exec(sql`DELETE FROM ${table} WHERE user_id = ${used.user_id}`)
					}
				}

				return used.user_id
			})
		},

		async deleteExpiredTokens() {
			return db.exec(sql`DELETE FROM email_tokens WHERE expires_at <= now()`)
		},

		/**
		 * Counts an email to `to` as sent, unless it would pass one of `limits` for
		 * the last day. Returns false, and counts nothing, when it would.
		 */
		async countSentEmail(to: string, verified: boolean, limits: EmailLimits) {
			return db.tx(async (tx) => {
				await lockSentEmails(tx)

				return countSent(tx, to, verified, limits)
			})
		},

		/** Deletes the counts of emails sent more than a day ago. */
		async deleteOldSentEmails() {
			return db.exec(sql`DELETE FROM sent_emails WHERE sent_at <= now() - interval '1 day'`)
		},
	}
}

export type EmailTokenRepository = ReturnType<typeof createEmailTokenRepository>
