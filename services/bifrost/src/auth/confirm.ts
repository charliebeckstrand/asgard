import { verify } from '@node-rs/argon2'
import type { AuthenticationResponseJSON } from '@simplewebauthn/server'
import { reportEvent } from 'vidar/client'
import { sessionRepository, userRepository } from '../lib/repositories.js'
import type { Session } from '../lib/schemas.js'
import { hashNewPassword } from './credentials.js'
import { AuthError } from './errors.js'
import { MAX_FAILED_STEPS } from './mfa.js'
import { verifyPasskey } from './passkeys.js'

export type SignInProof = { password: string } | { passkey: AuthenticationResponseJSON }

async function getHash({ user }: Session): Promise<string | null> {
	return (await userRepository.getCredentialsByEmail(user.email))?.hashed_password ?? null
}

/**
 * Checks the password or a passkey of the session's user, and marks the session
 * as confirmed, so it may make the changes that need a recent sign-in. It never
 * starts another session: a passkey of another account is refused, not signed in.
 */
export async function confirmSession(
	session: Session,
	proof: SignInProof,
	ip: string,
): Promise<void> {
	if ('passkey' in proof) {
		await checkTry(
			session,
			ip,
			async () => (await verifyPasskey(proof.passkey)) === session.user.id,
			new AuthError('passkey_rejected', 'That passkey was not accepted'),
		)

		// A passkey is a second step in itself, as it is at sign-in.
		await sessionRepository.passSecondStep(session.id)
	} else {
		await checkPassword(session, proof.password, ip)
	}

	await sessionRepository.confirmSession(session.id)
}

/**
 * Changes the password of the session's user, who proves it is them with
 * `currentPassword`, and signs them out everywhere else.
 */
export async function changePassword(
	session: Session,
	password: string,
	currentPassword: string,
	ip: string,
): Promise<void> {
	const current = await checkPassword(session, currentPassword, ip)

	await storePassword(session, password, current)
}

/** Sets the first password of the session's user, and signs them out everywhere else. */
export async function addPassword(session: Session, password: string): Promise<void> {
	await storePassword(session, password, null)
}

/** Removes the password of the session's user, and signs them out everywhere else. */
export async function removePassword({ id, user }: Session): Promise<void> {
	const result = await userRepository.removePassword(user.id, id)

	if (result === 'not_found') {
		throw new AuthError('password_not_found', 'Your account has no password')
	}

	if (result === 'passkey_needed') {
		throw new AuthError('passkey_needed', 'Add a passkey first, so that you can still sign in')
	}
}

/** Stores the password when `current` is still the hash of the one it replaces. */
async function storePassword(
	{ id, user }: Session,
	password: string,
	current: string | null,
): Promise<void> {
	const stored = await userRepository.replacePassword(user.id, {
		current,
		hashedPassword: await hashNewPassword(password),
		sessionId: id,
	})

	if (stored) return

	throw current
		? wrongPassword()
		: new AuthError('password_exists', 'Your account already has a password. Type it to change it')
}

const wrongPassword = () => new AuthError('password_rejected', 'That password is not correct')

/** Returns the hash that `password` matches, or refuses it. */
async function checkPassword(session: Session, password: string, ip: string): Promise<string> {
	const check = async () => {
		const hash = await getHash(session)

		return hash && (await verify(hash, password)) ? hash : null
	}

	return checkTry(session, ip, check, wrongPassword())
}

/**
 * Returns what `check` gives, or throws `refusal` when it gives nothing. The try
 * counts before the check, so tries at the same time can't pass the limit, and
 * one that passes clears the count. The fifth wrong one ends the session, so
 * someone who holds a stolen session can't guess the password with it.
 */
async function checkTry<T>(
	{ id, user }: Session,
	ip: string,
	check: () => Promise<T | null | false>,
	refusal: AuthError,
): Promise<T> {
	const expired = () => new AuthError('sign_in_expired', 'Too many tries. Sign in again')

	const tries = await sessionRepository.countTry(id, MAX_FAILED_STEPS)

	if (tries === null) throw expired()

	const passed = await check()

	if (passed) {
		await sessionRepository.clearTries(id)

		return passed
	}

	reportEvent({ type: 'login_failed', ip, details: { user_id: user.id } })

	if (tries < MAX_FAILED_STEPS) throw refusal

	await sessionRepository.deleteSession(id)

	throw expired()
}
