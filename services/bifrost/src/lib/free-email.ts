import { type Queryable, sql } from 'saga'

/**
 * Whether no user has `email`, and none can still take it back by undoing a
 * change. `userId` may take back an email of their own.
 */
export async function isEmailFree(
	tx: Queryable,
	email: string,
	userId: string | null = null,
): Promise<boolean> {
	// Waits for a change that is giving the email up, so the next statement sees its undo link.
	await tx.exec(sql`SELECT 1 FROM users WHERE email = ${email} FOR KEY SHARE`)

	const { free } = await tx.one<{ free: boolean }>(
		sql`
			SELECT NOT EXISTS (SELECT 1 FROM users WHERE email = ${email})
				AND NOT EXISTS (
					SELECT 1 FROM email_reversals
					WHERE email = ${email} AND expires_at > now()
					AND user_id IS DISTINCT FROM ${userId}::uuid
				) AS free
		`,
	)

	return free
}
