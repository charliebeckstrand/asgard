import { reportEvent } from 'vidar/client'
import { sessionRepository } from '../lib/repositories.ts'
import type { Session } from '../lib/schemas.ts'
import { AuthError } from './errors.ts'

/** The wrong passwords, passkeys and codes a session gets. The last one ends it. */
export const MAX_SESSION_TRIES = 5

/**
 * Returns what `check` gives, or throws `refusal` when it gives nothing. The try
 * counts before the check, so tries at the same time can't pass the limit, and
 * one that passes clears the count. The last wrong one ends the session, so
 * someone who holds a stolen session can't guess with it. `method` names what was
 * tried to Vidar.
 */
export async function checkTry<T>(
	{ id, user }: Session,
	ip: string,
	check: () => Promise<T | null | false>,
	refusal: AuthError,
	method?: string,
): Promise<T> {
	const expired = () => new AuthError('sign_in_expired', 'Too many tries. Sign in again')

	const tries = await sessionRepository.countTry(id, MAX_SESSION_TRIES)

	if (tries === null) throw expired()

	const passed = await check()

	if (passed) {
		await sessionRepository.clearTries(id)

		return passed
	}

	reportEvent({
		type: 'login_failed',
		ip,
		details: { user_id: user.id, ...(method && { method }) },
	})

	if (tries < MAX_SESSION_TRIES) throw refusal

	await sessionRepository.deleteSession(id)

	throw expired()
}
