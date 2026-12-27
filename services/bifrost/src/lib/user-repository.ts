import { type Db, type Queryable, sql } from 'saga'
import type { User } from 'skuld'
import { isEmailFree } from './free-email.js'
import { forgetDevices } from './known-devices.js'
import { lockSignInWays } from './sign-in-ways.js'

export interface CredentialsRow {
	id: string
	/** Null for an account made with GitHub or Google, or whose owner removed it. */
	hashed_password: string | null
	is_active: boolean
	is_verified: boolean
}

const userColumns = sql`id, email, name, is_active, is_verified, roles, created_at, updated_at`

/** An address's network: itself for IPv4, its /64 for IPv6. */
const network = (ip: string) =>
	sql`network(set_masklen(${ip}::inet, CASE family(${ip}::inet) WHEN 6 THEN 64 ELSE 32 END))`

/** The browser that changes a password: its session, and its known-browser id if it has one. */
interface CurrentBrowser {
	sessionId: string
	deviceId?: string
}

/** Deletes the user's reset links, and every session and known browser but the current one. */
async function endOtherSignIns(
	tx: Queryable,
	id: string,
	{ sessionId, deviceId }: CurrentBrowser,
): Promise<void> {
	await tx.exec(sql`DELETE FROM email_tokens WHERE user_id = ${id} AND purpose = 'reset_password'`)

	await tx.exec(sql`DELETE FROM sessions WHERE user_id = ${id} AND id <> ${sessionId}`)

	await forgetDevices(tx, id, deviceId)
}

export function createUserRepository(db: Db) {
	return {
		/**
		 * Returns null, and inserts nothing, when a user already has the email, or had
		 * it until a change that they can still undo.
		 */
		async insertUser(email: string, hashedPassword: string, name: string | null = null) {
			return db.tx(async (tx) => {
				if (!(await isEmailFree(tx, email))) return null

				return tx.first<User>(
					sql`
						INSERT INTO users (email, hashed_password, name)
						VALUES (${email}, ${hashedPassword}, ${name})
						ON CONFLICT (email) DO NOTHING
						RETURNING ${userColumns}
					`,
				)
			})
		},

		async getCredentialsByEmail(email: string) {
			return db.first<CredentialsRow>(
				sql`
					SELECT id, hashed_password, is_active, is_verified
					FROM users
					WHERE email = ${email}
				`,
			)
		},

		/** Whether the user has a password, and when they last set it, null when unknown. */
		async getPasswordState(id: string) {
			return db.one<{ has_password: boolean; password_changed_at: string | null }>(
				sql`
					SELECT hashed_password IS NOT NULL AS has_password, password_changed_at
					FROM users WHERE id = ${id}
				`,
			)
		},

		async getUsers() {
			return db.many<User>(sql`SELECT ${userColumns} FROM users ORDER BY created_at`)
		},

		async getUserById(id: string) {
			return db.first<User>(
				sql`
					SELECT ${userColumns}
					FROM users
					WHERE id = ${id}
				`,
			)
		},

		/** Returns null for unknown ids. */
		async setUserName(id: string, name: string | null) {
			return db.first<User>(
				sql`UPDATE users SET name = ${name} WHERE id = ${id} RETURNING ${userColumns}`,
			)
		},

		/**
		 * Replaces the password whose hash is `current`, null for none, and deletes
		 * the user's reset links, and every session and known browser but the
		 * current one. Returns false, and changes nothing, when the password is no
		 * longer that one.
		 */
		async replacePassword(
			id: string,
			{
				current,
				hashedPassword,
				...browser
			}: { current: string | null; hashedPassword: string } & CurrentBrowser,
		) {
			return db.tx(async (tx) => {
				const replaced = await tx.exec(
					sql`
						UPDATE users SET hashed_password = ${hashedPassword}
						WHERE id = ${id} AND hashed_password IS NOT DISTINCT FROM ${current}
					`,
				)

				if (replaced === 0) return false

				await endOtherSignIns(tx, id, browser)

				return true
			})
		},

		/**
		 * Removes the password of a user who has a passkey, and deletes their reset
		 * links, and every session and known browser but the current one.
		 */
		async removePassword(id: string, browser: CurrentBrowser) {
			return db.tx(async (tx) => {
				const ways = await lockSignInWays(tx, id)

				if (!ways?.has_password) return 'not_found' as const

				if (ways.passkeys === 0) return 'passkey_needed' as const

				await tx.exec(sql`UPDATE users SET hashed_password = NULL WHERE id = ${id}`)

				await endOtherSignIns(tx, id, browser)

				return 'deleted' as const
			})
		},

		/** Returns null for admins and unknown ids. */
		async setUserActive(id: string, isActive: boolean) {
			return db.first<User>(
				sql`
					UPDATE users
					SET is_active = ${isActive}
					WHERE id = ${id} AND NOT 'admin' = ANY(roles)
					RETURNING ${userColumns}
				`,
			)
		},

		/**
		 * Deletes the user, and with them everything that names them. Returns null
		 * for admins and unknown ids.
		 */
		async deleteUser(id: string) {
			return db.first<User>(
				sql`
					DELETE FROM users
					WHERE id = ${id} AND NOT 'admin' = ANY(roles)
					RETURNING ${userColumns}
				`,
			)
		},

		/**
		 * Counts a login for `email` as failed until its password proves right. Past
		 * `limit`, one try is let through each `waitSeconds`; returns false when this
		 * one must wait.
		 */
		async countFailedLogin(email: string, limit: number, waitSeconds: number) {
			// The row lock orders concurrent tries, so each sees the count of the last.
			const counted = await db.exec(
				sql`
					INSERT INTO failed_logins (email) VALUES (${email})
					ON CONFLICT (email) DO UPDATE
					SET count = failed_logins.count + 1, last_failed_at = now()
					WHERE failed_logins.count < ${limit}
					OR failed_logins.last_failed_at <= now() - make_interval(secs => ${waitSeconds})
				`,
			)

			return counted > 0
		},

		async clearFailedLogins(email: string) {
			await db.exec(sql`DELETE FROM failed_logins WHERE email = ${email}`)
		},

		/** Deletes the counts of emails with no failed login in the last `seconds`. */
		async deleteStaleFailedLogins(seconds: number) {
			return db.exec(
				sql`DELETE FROM failed_logins WHERE last_failed_at <= now() - make_interval(secs => ${seconds})`,
			)
		},

		/**
		 * Counts a sign-up from `ip`'s network, unless it already made `limit` in the
		 * last day. Returns false, and counts nothing, when it has.
		 */
		async countSignUp(ip: string, limit: number) {
			return db.tx(async (tx) => {
				// Lets other sign-ups wait, so two can't both take the last one.
				await tx.exec(sql`LOCK TABLE sign_ups IN EXCLUSIVE MODE`)

				const { count } = await tx.one<{ count: number }>(
					sql`
						SELECT count(*)::int AS count
						FROM sign_ups
						WHERE network = ${network(ip)} AND created_at > now() - interval '1 day'
					`,
				)

				if (count >= limit) return false

				await tx.exec(sql`INSERT INTO sign_ups (network) VALUES (${network(ip)})`)

				return true
			})
		},

		/** Whether `id` is a live known browser of the user with `email`. */
		async isKnownDevice(id: string, email: string) {
			const row = await db.first(
				sql`
					SELECT 1 FROM known_devices d
					JOIN users u ON u.id = d.user_id
					WHERE d.id = ${id} AND u.email = ${email} AND d.expires_at > now()
				`,
			)

			return row !== null
		},

		/**
		 * Remembers a browser of the user until `expiresAt`, and keeps only the
		 * `limit` that signed in last. Returns false, and changes nothing, when `id` is another
		 * user's browser.
		 */
		async rememberDevice(id: string, userId: string, expiresAt: Date, limit: number) {
			return db.tx(async (tx) => {
				const stored = await tx.exec(
					sql`
						INSERT INTO known_devices (id, user_id, expires_at)
						VALUES (${id}, ${userId}, ${expiresAt})
						ON CONFLICT (id) DO UPDATE SET expires_at = EXCLUDED.expires_at
						WHERE known_devices.user_id = EXCLUDED.user_id
					`,
				)

				await tx.exec(
					sql`
						DELETE FROM known_devices
						WHERE user_id = ${userId} AND id NOT IN (
							SELECT id FROM known_devices
							WHERE user_id = ${userId}
							ORDER BY expires_at DESC, id
							LIMIT ${limit}
						)
					`,
				)

				return stored > 0
			})
		},

		async deleteExpiredDevices() {
			return db.exec(sql`DELETE FROM known_devices WHERE expires_at <= now()`)
		},

		/** Deletes the counts of sign-ups made more than a day ago. */
		async deleteOldSignUps() {
			return db.exec(sql`DELETE FROM sign_ups WHERE created_at <= now() - interval '1 day'`)
		},
	}
}

export type UserRepository = ReturnType<typeof createUserRepository>
