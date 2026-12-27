import { type Db, type Queryable, sql } from 'saga'
import { deleteUnusedRecoveryCodes } from './mfa-repository.ts'
import { type ActivityAction, normalizeEmail } from './schemas.ts'

// Admins are made and unmade by the operator from the command line, never through
// the API, so a compromised admin can't make more admins.

/** Records what the operator did, in the same transaction. The operator has no account. */
function recordOperatorAction(q: Queryable, userId: string, action: ActivityAction) {
	return q.exec(sql`INSERT INTO activity (user_id, action) VALUES (${userId}, ${action})`)
}

/**
 * Makes the user an admin. The user must have verified their email, so the
 * account is theirs and not one someone made with their address first, and the
 * codes that an admin signs in with reach them. Their sessions end, since each
 * may have begun with one step.
 */
export function promote(db: Db, email: string): Promise<'promoted' | 'not_found' | 'unverified'> {
	return db.tx(async (tx) => {
		const user = await tx.first<{ id: string; is_verified: boolean }>(
			sql`SELECT id, is_verified FROM users WHERE email = ${normalizeEmail(email)} FOR UPDATE`,
		)

		if (!user) return 'not_found'

		if (!user.is_verified) return 'unverified'

		await tx.exec(sql`
				UPDATE users SET roles = array_append(roles, 'admin')
				WHERE id = ${user.id} AND NOT 'admin' = ANY(roles)
			`)

		await tx.exec(sql`DELETE FROM sessions WHERE user_id = ${user.id}`)

		await recordOperatorAction(tx, user.id, 'promoted')

		return 'promoted'
	})
}

/**
 * Takes the admin role away. The user keeps their other roles. Their recovery
 * codes go when the emailed codes of an admin were their only second factor.
 */
export function demote(db: Db, email: string): Promise<'demoted' | 'not_found'> {
	return db.tx(async (tx) => {
		const user = await tx.first<{ id: string }>(
			sql`
				UPDATE users SET roles = array_remove(roles, 'admin')
				WHERE email = ${normalizeEmail(email)}
				RETURNING id
			`,
		)

		if (!user) return 'not_found'

		await deleteUnusedRecoveryCodes(tx, user.id)

		await recordOperatorAction(tx, user.id, 'demoted')

		return 'demoted'
	})
}

/**
 * Removes every second factor of the user, for one who lost them all, and ends
 * their sessions and pending sign-ins. They then sign in with the password
 * alone, or set one through a reset link when they have none. An admin keeps
 * the role, and passes the second step with an emailed code.
 */
export function resetSecondFactors(db: Db, email: string): Promise<'reset' | 'not_found'> {
	return db.tx(async (tx) => {
		const user = await tx.first<{ id: string }>(
			sql`SELECT id FROM users WHERE email = ${normalizeEmail(email)} FOR UPDATE`,
		)

		if (!user) return 'not_found'

		await tx.exec(sql`DELETE FROM passkeys WHERE user_id = ${user.id}`)

		await tx.exec(sql`DELETE FROM totp_secrets WHERE user_id = ${user.id}`)

		await tx.exec(sql`DELETE FROM recovery_codes WHERE user_id = ${user.id}`)

		await tx.exec(sql`UPDATE users SET email_codes = false WHERE id = ${user.id}`)

		await tx.exec(sql`DELETE FROM sessions WHERE user_id = ${user.id}`)

		await recordOperatorAction(tx, user.id, 'second_factors_reset')

		return 'reset'
	})
}
