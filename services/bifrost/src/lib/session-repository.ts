import { type Db, sql } from 'saga'
import type { Role } from 'skuld'
import type { Session } from './schemas.js'

interface SessionRow {
	id: string
	created_at: string
	expires_at: string
	two_step: boolean
	second_step_required: boolean
	user_id: string
	email: string
	name: string | null
	is_active: boolean
	is_verified: boolean
	roles: Role[]
	user_created_at: string
	user_updated_at: string
}

const selectSession = sql`
	SELECT s.id, s.created_at, s.expires_at, s.two_step,
		NOT s.two_step AND (
			EXISTS (SELECT 1 FROM passkeys p WHERE p.user_id = u.id)
			OR EXISTS (SELECT 1 FROM totp_secrets t WHERE t.user_id = u.id AND t.confirmed_at IS NOT NULL)
		) AS second_step_required,
		u.id AS user_id, u.email, u.name, u.is_active, u.is_verified, u.roles,
		u.created_at AS user_created_at, u.updated_at AS user_updated_at
	FROM sessions s
	JOIN users u ON u.id = s.user_id
`

function toSession(row: SessionRow): Session {
	return {
		id: row.id,
		created_at: row.created_at,
		expires_at: row.expires_at,
		two_step: row.two_step,
		second_step_required: row.second_step_required,
		user: {
			id: row.user_id,
			email: row.email,
			name: row.name,
			is_active: row.is_active,
			is_verified: row.is_verified,
			roles: row.roles,
			created_at: row.user_created_at,
			updated_at: row.user_updated_at,
		},
	}
}

export function createSessionRepository(db: Db) {
	return {
		/**
		 * Inserts the session, deletes `replacing` (the browser's previous session) and
		 * keeps at most `limit` live sessions for the user, evicting the oldest.
		 */
		async createSession(
			id: string,
			userId: string,
			expiresAt: Date,
			{ replacing, limit, twoStep }: { replacing?: string; limit: number; twoStep: boolean },
		): Promise<Session> {
			return db.tx(async (tx) => {
				// Serializes concurrent sign-ins of one user, so the cap holds.
				await tx.exec(sql`SELECT 1 FROM users WHERE id = ${userId} FOR UPDATE`)

				if (replacing) {
					await tx.exec(sql`DELETE FROM sessions WHERE id = ${replacing}`)
				}

				await tx.exec(
					sql`
						INSERT INTO sessions (id, user_id, expires_at, two_step)
						VALUES (${id}, ${userId}, ${expiresAt}, ${twoStep})
					`,
				)

				// Keeps the new session and the newest others. `now()` is when the transaction
				// began, so a sign-in that waited on the lock can look older than the one it
				// waited for; the new session is kept by id, never by its age.
				await tx.exec(
					sql`
						DELETE FROM sessions
						WHERE user_id = ${userId} AND id <> ${id}
						AND id NOT IN (
							SELECT id FROM sessions
							WHERE user_id = ${userId} AND id <> ${id} AND expires_at > now()
							ORDER BY created_at DESC, id
							LIMIT ${limit - 1}
						)
					`,
				)

				return toSession(await tx.one<SessionRow>(sql`${selectSession} WHERE s.id = ${id}`))
			})
		},

		/** A live session: not expired, and its user is active. */
		async findSession(id: string): Promise<Session | null> {
			const row = await db.first<SessionRow>(
				sql`${selectSession} WHERE s.id = ${id} AND s.expires_at > now() AND u.is_active`,
			)

			return row ? toSession(row) : null
		},

		/** Marks the session as past its second step, and clears its failed tries. */
		async passSecondStep(id: string) {
			await db.exec(sql`UPDATE sessions SET two_step = true, failed_steps = 0 WHERE id = ${id}`)
		},

		/** Counts a wrong second step. The `limit`th ends the session; returns whether it did. */
		async failSecondStep(id: string, limit: number) {
			return db.tx(async (tx) => {
				const row = await tx.first<{ failed_steps: number }>(
					sql`
						UPDATE sessions SET failed_steps = failed_steps + 1
						WHERE id = ${id}
						RETURNING failed_steps
					`,
				)

				if (!row || row.failed_steps < limit) return false

				await tx.exec(sql`DELETE FROM sessions WHERE id = ${id}`)

				return true
			})
		},

		async deleteSession(id: string) {
			await db.exec(sql`DELETE FROM sessions WHERE id = ${id}`)
		},

		async deleteUserSessions(userId: string, options?: { except?: string }) {
			const except = options?.except ? sql`AND id <> ${options.except}` : sql``

			await db.exec(sql`DELETE FROM sessions WHERE user_id = ${userId} ${except}`)
		},

		async deleteExpiredSessions() {
			return db.exec(sql`DELETE FROM sessions WHERE expires_at <= now()`)
		},
	}
}

export type SessionRepository = ReturnType<typeof createSessionRepository>
