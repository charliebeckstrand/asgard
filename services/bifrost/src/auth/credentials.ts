import { hash, verify } from '@node-rs/argon2'
import type { User } from 'skuld'
import { reportEvent } from 'vidar/client'
import { isBreachedPassword } from '../lib/breached-passwords.js'
import { userRepository } from '../lib/repositories.js'
import { normalizeEmail } from '../lib/schemas.js'
import { turnstile } from '../lib/turnstile.js'
import { AuthError } from './errors.js'
import { expiresIn, hashToken, randomToken } from './sessions.js'

// Pre-compute a dummy hash for timing-safe login.
// Ensures argon2 always runs even when the user is not found,
// preventing timing-based email enumeration.
const dummyHashPromise = hash('dummy-timing-pad')

/**
 * How an email is named to Vidar: its SHA-256, so the security log can tell
 * accounts apart, for its credential-stuffing rule, without keeping anyone's
 * address.
 */
export function emailDigest(email: string): string {
	return hashToken(normalizeEmail(email))
}

/** Wrong passwords an email gets before its tries are spaced out. */
export const MAX_FAILED_LOGINS = 5

/** How long a try waits after the last one, past `MAX_FAILED_LOGINS`. */
export const FAILED_LOGIN_WAIT_SECONDS = 60

/** Sign-ups a network gets in a day. */
export const MAX_DAILY_SIGN_UPS = 3

/** How long a browser that signed in stays known. */
export const KNOWN_DEVICE_TTL_SECONDS = 365 * 24 * 60 * 60

/** The known browsers each user keeps. */
export const MAX_KNOWN_DEVICES = 20

/** How long an email's wrong passwords are remembered. */
const FAILED_LOGIN_TTL_SECONDS = 24 * 60 * 60

/**
 * Checks the credentials and returns the user's id. Each email gets
 * `MAX_FAILED_LOGINS` wrong passwords, then one try a minute, from any address.
 * Unknown emails count the same, so the limit reveals no accounts. A browser
 * that signed in to the account before (`device`, the token of its
 * `__Host-device` cookie) skips that wait, so someone guessing at an email
 * can't lock its owner out; the per-address rate limit still holds it.
 */
export async function authenticateUser(
	email: string,
	password: string,
	ip: string,
	device?: string,
): Promise<string> {
	const normalizedEmail = normalizeEmail(email)

	if (
		!(await userRepository.countFailedLogin(
			normalizedEmail,
			MAX_FAILED_LOGINS,
			FAILED_LOGIN_WAIT_SECONDS,
		)) &&
		!(device && (await userRepository.isKnownDevice(hashToken(device), normalizedEmail)))
	) {
		throw new AuthError('too_many_logins', 'Too many wrong passwords. Try again in a minute')
	}

	const creds = await userRepository.getCredentialsByEmail(normalizedEmail)

	const dummyHash = await dummyHashPromise

	const hashToVerify = creds?.hashed_password ?? dummyHash

	const passwordOk = await verify(hashToVerify, password)

	// An account made with GitHub or Google has no password, and the dummy hash
	// must never let one in.
	if (!creds?.hashed_password || !passwordOk) {
		reportEvent({ type: 'login_failed', ip, details: { email: emailDigest(normalizedEmail) } })

		throw new AuthError('invalid_credentials', 'Incorrect email or password')
	}

	await userRepository.clearFailedLogins(normalizedEmail)

	if (!creds.is_active) {
		throw new AuthError('account_inactive', 'Account is inactive')
	}

	return creds.id
}

/**
 * Remembers the browser that just signed in as `userId`, keeping the token it
 * already holds unless that one is another user's. Returns the token for its
 * cookie.
 */
export async function rememberDevice(userId: string, current?: string): Promise<string> {
	const token = current ?? randomToken()

	const stored = await userRepository.rememberDevice(
		hashToken(token),
		userId,
		expiresIn(KNOWN_DEVICE_TTL_SECONDS),
		MAX_KNOWN_DEVICES,
	)

	// A token that names another user's browser stays theirs; this one gets a new one.
	if (!stored && current) return rememberDevice(userId)

	return token
}

export function deleteExpiredDevices(): Promise<number> {
	return userRepository.deleteExpiredDevices()
}

export function deleteStaleFailedLogins(): Promise<number> {
	return userRepository.deleteStaleFailedLogins(FAILED_LOGIN_TTL_SECONDS)
}

export function deleteOldSignUps(): Promise<number> {
	return userRepository.deleteOldSignUps()
}

/**
 * Hashes a password the user chose, after refusing one known from a data breach,
 * since anyone trying leaked passwords against accounts would guess it first.
 */
export async function hashNewPassword(password: string): Promise<string> {
	if (await isBreachedPassword(password)) {
		throw new AuthError(
			'password_breached',
			'This password has appeared in a data breach. Choose a different one.',
		)
	}

	return hash(password)
}

/** The key that the sign-up page shows Turnstile with, or null when sign-up has no check. */
export function turnstileSiteKey(): string | null {
	return turnstile()?.siteKey ?? null
}

/** Refuses a sign-up without a valid Turnstile token, when Turnstile is on. */
export async function checkTurnstile(token: string | undefined, ip?: string): Promise<void> {
	const check = turnstile()

	if (check && !(token && (await check.verify(token, ip)))) {
		throw new AuthError('turnstile_failed', 'We could not confirm that you are human. Try again.')
	}
}

/**
 * Creates an account for `email`, with the `name` the user gave, or returns null
 * when it already has one. The password is hashed either way, so the two take
 * the same time. Each network gets `MAX_DAILY_SIGN_UPS` a day, and a taken email
 * counts too, so the limit reveals no accounts.
 */
export async function registerUser(
	email: string,
	password: string,
	ip: string,
	name?: string,
): Promise<User | null> {
	const normalizedEmail = normalizeEmail(email)

	const hashedPassword = await hashNewPassword(password)

	if (!(await userRepository.countSignUp(ip, MAX_DAILY_SIGN_UPS))) {
		throw new AuthError(
			'too_many_sign_ups',
			'Too many sign-ups from your network today. Try again tomorrow.',
		)
	}

	const user = await userRepository.insertUser(normalizedEmail, hashedPassword, name)

	if (user) {
		reportEvent({ type: 'registration', ip, details: { email: emailDigest(normalizedEmail) } })
	}

	return user
}
