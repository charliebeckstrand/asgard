import { type Queryable, sql } from 'saga'

interface SignInWays {
	has_password: boolean
	identities: number
	passkeys: number
}

/**
 * Locks the user until `tx` ends and counts their ways to sign in, so that two
 * removals can't each see the other's way as the one left. Null for an unknown id.
 */
export async function lockSignInWays(tx: Queryable, userId: string): Promise<SignInWays | null> {
	const user = await tx.first(sql`SELECT 1 FROM users WHERE id = ${userId} FOR UPDATE`)

	if (!user) return null

	// A second statement, so it sees what the last holder of the lock removed.
	return tx.one<SignInWays>(
		sql`
			SELECT
				hashed_password IS NOT NULL AS has_password,
				(SELECT count(*) FROM identities WHERE user_id = ${userId})::int AS identities,
				(SELECT count(*) FROM passkeys WHERE user_id = ${userId})::int AS passkeys
			FROM users WHERE id = ${userId}
		`,
	)
}

/** Whether removing one passkey or identity leaves no way to sign in. */
export function isLastSignIn({ has_password, identities, passkeys }: SignInWays): boolean {
	return !has_password && identities + passkeys === 1
}
