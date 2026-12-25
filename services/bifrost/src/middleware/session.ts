import type { Context, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { Role } from 'skuld'
import {
	AuthError,
	createSession,
	findSession,
	KNOWN_DEVICE_TTL_SECONDS,
	type OAuthProvider,
	rememberDevice,
	SESSION_TTL_SECONDS,
	secondFactorMethods,
} from '../auth/index.js'
import { record } from '../lib/activity.js'
import { mfaRepository } from '../lib/repositories.js'
import type { Session } from '../lib/schemas.js'

export type SessionEnv = {
	Variables: {
		session: Session | null
	}
}

// Sent as `__Host-session`: Secure, path `/` and no Domain, so a sibling
// subdomain or a plain-HTTP page can't set or overwrite it.
const COOKIE_NAME = 'session'

function getSessionToken(c: Context): string | undefined {
	return getCookie(c, COOKIE_NAME, 'host')
}

function setSessionCookie(c: Context, token: string): void {
	setCookie(c, COOKIE_NAME, token, {
		prefix: 'host',
		httpOnly: true,
		secure: true,
		sameSite: 'Lax',
		path: '/',
		maxAge: SESSION_TTL_SECONDS,
	})
}

// `__Host-device` marks a browser that signed in before, so a password sign-in
// from it skips the wait that someone else's wrong guesses set off.
const DEVICE_COOKIE_NAME = 'device'

/** The token of the browser's `__Host-device` cookie, if it has one. */
export function getDeviceToken(c: Context): string | undefined {
	return getCookie(c, DEVICE_COOKIE_NAME, 'host')
}

export function clearSessionCookie(c: Context): void {
	deleteCookie(c, COOKIE_NAME, { prefix: 'host', secure: true, path: '/' })
}

/** Waits for `check`, and clears the cookie when its last wrong try ended the session. */
export async function endingSession(c: Context, check: Promise<void>): Promise<void> {
	try {
		await check
	} catch (err) {
		if (err instanceof AuthError && err.code === 'sign_in_expired') clearSessionCookie(c)

		throw err
	}
}

/**
 * Starts a session for `userId`, replacing the one the browser still holds, and
 * sets its cookie. Every way to sign in ends here. A passkey sign-in passes the
 * second step.
 */
export async function signIn(
	c: Context,
	userId: string,
	method: 'password' | 'passkey' | OAuthProvider,
) {
	const { token, session } = await createSession(userId, {
		replacing: getSessionToken(c),
		twoStep: method === 'passkey',
	})

	setSessionCookie(c, token)

	setCookie(c, DEVICE_COOKIE_NAME, await rememberDevice(userId, getDeviceToken(c)), {
		prefix: 'host',
		httpOnly: true,
		secure: true,
		sameSite: 'Lax',
		path: '/',
		maxAge: KNOWN_DEVICE_TTL_SECONDS,
	})

	await record(c, { userId, actorId: userId, action: 'signed_in', detail: method })

	return session
}

/**
 * Resolves the cookie to a live session on every request, so signing out,
 * expiry and deactivation apply at once. Requests without a cookie never reach
 * the database.
 */
export function session(): MiddlewareHandler<SessionEnv> {
	return async (c, next) => {
		const token = getSessionToken(c)

		const current = token ? await findSession(token) : null

		if (token && !current) {
			clearSessionCookie(c)
		}

		c.set('session', current)

		return next()
	}
}

/** The current session, also one that waits for its second step, or a 401. */
export function requireAnySession(c: Context<SessionEnv>): Session {
	const current = c.get('session')

	if (!current) {
		throw new AuthError('not_authenticated', 'Not authenticated')
	}

	return current
}

/** The current session, or a 401, or a 403 while it waits for its second step. */
export function requireSession(c: Context<SessionEnv>): Session {
	const current = requireAnySession(c)

	if (current.pending) throw secondStepRequired()

	return current
}

function secondStepRequired(): AuthError {
	return new AuthError('second_step_required', 'Confirm that it is you with a second step')
}

/** Answers 401 without a session, before a route validates its body. */
export const sessionRequired: MiddlewareHandler<SessionEnv> = async (c, next) => {
	requireAnySession(c)

	return next()
}

// How long after a sign-in or a confirmation a session may still change how its user signs in.
const RECENT_SIGN_IN_SECONDS = 10 * 60

/**
 * The current session, when it may change how its user signs in, or a 403.
 * Guards every such change. It asks first for a verified email, so someone who
 * registered an email they don't own can't add a passkey or a connected
 * account that would outlive the owner's password reset, and then for what
 * {@link confirmRecentSecondStep} asks.
 */
export async function authorizeSignInChange(c: Context<SessionEnv>): Promise<Session> {
	const current = requireSession(c)

	if (!current.user.is_verified) {
		throw new AuthError('email_unverified', 'Verify your email to change how you sign in')
	}

	return confirmRecentSecondStep(current, 'change how you sign in')
}

/**
 * The current session, when it may delete its account, or a 403. An unverified
 * email is no bar: an account made with someone else's email is its maker's
 * to delete.
 */
export function authorizeAccountDeletion(c: Context<SessionEnv>): Promise<Session> {
	return confirmRecentSecondStep(requireSession(c), 'delete your account')
}

/**
 * The current session, when it may replace its password, or a 403. Asks for no
 * recent sign-in, since the current password, which the route checks, is as
 * good. An unverified email is no bar either.
 */
export function authorizePasswordChange(c: Context<SessionEnv>): Promise<Session> {
	return confirmSecondStep(requireSession(c))
}

/**
 * The current session, when it may change the email of its account, or a 403. An
 * unverified email is no bar, so a user who mistyped it can still correct it.
 */
export function authorizeEmailChange(c: Context<SessionEnv>): Promise<Session> {
	return confirmRecentSecondStep(requireSession(c), 'change your email')
}

/** Returns `current` when it passed its second step or its user has no second factor, or a 403. */
async function confirmSecondStep(current: Session): Promise<Session> {
	if (
		!current.two_step &&
		secondFactorMethods(await mfaRepository.getFactors(current.user.id)).length > 0
	) {
		throw secondStepRequired()
	}

	return current
}

/**
 * Returns `current` when it may `action`, or a 403. Asks for two things in turn:
 *
 * - A passed second step. A user with no second factor yet passes, so they can
 *   add their first one.
 * - A sign-in or a confirmation from the last ten minutes, so a stolen session
 *   can't add a factor of its own and keep the account, move it to another
 *   email, or delete it.
 */
async function confirmRecentSecondStep(current: Session, action: string): Promise<Session> {
	await confirmSecondStep(current)

	const provenAt = new Date(current.confirmed_at ?? current.created_at).getTime()

	if (Date.now() - provenAt > RECENT_SIGN_IN_SECONDS * 1000) {
		throw new AuthError('sign_in_again', `Sign in again to ${action}`)
	}

	return current
}

// Roles whose routes also need a session that passed the second step.
const STEP_UP_ROLES: ReadonlySet<Role> = new Set(['admin'])

/**
 * Lets only a user with `role` through. For a role in `STEP_UP_ROLES`, the
 * session must also have passed the second step. Unlike {@link authorizeSignInChange},
 * it has no pass for a user without a second factor: an admin always has email
 * codes.
 */
export function requireRole(role: Role): MiddlewareHandler<SessionEnv> {
	return async (c, next) => {
		const current = requireSession(c)

		if (!current.user.roles.includes(role)) {
			throw new AuthError('role_required', `The ${role} role is required`)
		}

		if (STEP_UP_ROLES.has(role) && !current.two_step) {
			throw secondStepRequired()
		}

		return next()
	}
}
