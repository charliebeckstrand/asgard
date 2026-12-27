import { type Queryable, sql } from 'saga'

/**
 * Forgets the known browsers of the user except `keep`, the one that makes the
 * change. Runs when a password changes: someone who knew the old one may have
 * signed in with it, and their browser must not skip the wait that wrong
 * passwords set off.
 */
export async function forgetDevices(tx: Queryable, userId: string, keep?: string): Promise<void> {
	await tx.exec(
		sql`DELETE FROM known_devices WHERE user_id = ${userId} AND id IS DISTINCT FROM ${keep ?? null}`,
	)
}
