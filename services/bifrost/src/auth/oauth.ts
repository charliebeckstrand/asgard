import { hash } from 'node:crypto'
import { reportEvent } from 'vidar/client'
import { environment } from '../lib/env.js'
import type { OAuthIdentity, OAuthProvider, StoredOAuthState } from '../lib/oauth-repository.js'
import { oauthRepository, userRepository } from '../lib/repositories.js'
import { normalizeEmail, type Session } from '../lib/schemas.js'
import { emailDigest } from './credentials.js'
import { AuthError } from './errors.js'
import { expiresIn, hashToken, randomToken } from './sessions.js'

export const OAUTH_STATE_TTL_SECONDS = 5 * 60

export const OAUTH_PROVIDERS = ['github', 'google'] as const satisfies readonly OAuthProvider[]

/** Why a sign-in with a provider failed. The callback sends the browser back with it. */
export type OAuthFailureCode =
	| 'oauth_failed'
	| 'email_unverified'
	| 'account_exists'
	| 'identity_in_use'
	| 'provider_linked'
	| 'account_inactive'

export class OAuthFailure extends Error {
	constructor(
		public readonly code: OAuthFailureCode,
		message: string,
		/** Whether the failure ended a connect from the account page, not a sign-in. */
		public readonly linking = false,
	) {
		super(message)
		this.name = 'OAuthFailure'
	}
}

/** The result of a callback: the user to sign in, or the user who connected an account. */
export type OAuthOutcome =
	| { kind: 'sign_in'; userId: string; returnTo: string }
	| { kind: 'linked'; userId: string; returnTo: string }

const endpoints = {
	google: {
		authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
		token: 'https://oauth2.googleapis.com/token',
		scope: 'openid email',
	},
	github: {
		authorize: 'https://github.com/login/oauth/authorize',
		token: 'https://github.com/login/oauth/access_token',
		scope: 'user:email',
	},
} as const

interface OAuthClient {
	clientId: string
	clientSecret: string
}

/** The provider's OAuth client, or undefined without both of its values, which turns it off. */
function findClient(provider: OAuthProvider): OAuthClient | undefined {
	const env = environment()

	const [clientId, clientSecret] =
		provider === 'github'
			? [env.OAUTH_GITHUB_CLIENT_ID, env.OAUTH_GITHUB_CLIENT_SECRET]
			: [env.OAUTH_GOOGLE_CLIENT_ID, env.OAUTH_GOOGLE_CLIENT_SECRET]

	return clientId && clientSecret ? { clientId, clientSecret } : undefined
}

/** The providers that have a client, in a fixed order. */
export function enabledProviders(): OAuthProvider[] {
	return OAUTH_PROVIDERS.filter((provider) => findClient(provider))
}

function client(provider: OAuthProvider): OAuthClient {
	const found = findClient(provider)

	if (!found) {
		throw new AuthError('oauth_unavailable', 'This sign-in method is not set up')
	}

	return found
}

function callbackUrl(origin: string, provider: OAuthProvider): string {
	return `${origin}/auth/oauth/${provider}/callback`
}

// Stands in for the app's origin, to check where a browser would resolve a path.
const SAME_ORIGIN = 'http://return.to'

/**
 * A path on the app to go to after the sign-in. Anything else, such as a full
 * URL or `//host`, falls back to `fallback`, so the callback never sends the
 * browser to another site. The path is parsed the way a browser parses it, so
 * tricks such as `/\t/host`, whose tab the browser drops, resolve to their host
 * and fall back too. `/.//host` is on the app until its dot is resolved away,
 * which leaves `//host`, so the resolved path is checked again.
 */
export function safeReturnTo(value: string | undefined, fallback: string): string {
	if (!value?.startsWith('/')) return fallback

	const url = URL.parse(value, SAME_ORIGIN)

	if (url?.origin !== SAME_ORIGIN || url.pathname.startsWith('//')) return fallback

	return `${url.pathname}${url.search}${url.hash}`
}

/**
 * Starts a sign-in with the provider, or connects its account to the user of `linkTo`.
 * Returns the `state` for the browser's cookie and the provider URL to go to.
 * The state and the PKCE verifier stay in the database for five minutes.
 */
export async function startOAuth(
	provider: OAuthProvider,
	options: { origin: string; returnTo: string; linkTo?: Session },
): Promise<{ state: string; url: string }> {
	const { clientId } = client(provider)

	const state = randomToken()

	const verifier = randomToken()

	await oauthRepository.createState(
		hashToken(state),
		{
			provider,
			verifier,
			origin: options.origin,
			return_to: options.returnTo,
			user_id: options.linkTo?.user.id ?? null,
			session_id: options.linkTo?.id ?? null,
		},
		expiresIn(OAUTH_STATE_TTL_SECONDS),
	)

	const url = new URL(endpoints[provider].authorize)

	url.search = new URLSearchParams({
		client_id: clientId,
		redirect_uri: callbackUrl(options.origin, provider),
		response_type: 'code',
		scope: endpoints[provider].scope,
		state,
		code_challenge: hash('sha256', verifier, 'base64url'),
		code_challenge_method: 'S256',
	}).toString()

	return { state, url: url.toString() }
}

/**
 * Finishes the sign-in that `state` started: trades the code for a token, reads
 * the account, and finds, makes, or connects its user. Without a `code`, the
 * user canceled at the provider.
 *
 * @remarks
 * An account whose email already belongs to a user never signs in as that
 * user. A user can register an email before verifying it, so someone who
 * registered the email first could otherwise keep a password on the account. The user must
 * sign in first and connect the account from the account page.
 */
export async function completeOAuth(
	provider: OAuthProvider,
	state: string,
	code: string | undefined,
	ip: string,
): Promise<OAuthOutcome> {
	const stored = await oauthRepository.useState(hashToken(state))

	if (!stored || stored.provider !== provider) {
		throw new OAuthFailure('oauth_failed', 'The sign-in expired. Please try again.')
	}

	if (!code) {
		throw new OAuthFailure('oauth_failed', 'The sign-in was canceled', stored.user_id !== null)
	}

	const identity = await fetchIdentity(provider, code, stored).catch((err: unknown) => {
		if (err instanceof OAuthFailure && stored.user_id) {
			throw new OAuthFailure(err.code, err.message, true)
		}

		throw err
	})

	if (stored.user_id) {
		const result = await oauthRepository.linkIdentity(
			{ userId: stored.user_id, sessionId: stored.session_id },
			identity,
		)

		if (result === 'session_ended') {
			throw new OAuthFailure('oauth_failed', 'You signed out. Sign in and try again.')
		}

		if (result === 'in_use') {
			throw new OAuthFailure('identity_in_use', 'That account is connected to another user', true)
		}

		if (result === 'provider_linked') {
			throw new OAuthFailure('provider_linked', 'Disconnect your other account first', true)
		}

		return { kind: 'linked', userId: stored.user_id, returnTo: stored.return_to }
	}

	let userId = await oauthRepository.findIdentityUser(provider, identity.subject)

	if (!userId) {
		if (!identity.email) {
			throw new OAuthFailure('email_unverified', 'That account has no verified email')
		}

		const created = await oauthRepository.createUserWithIdentity({
			...identity,
			email: normalizeEmail(identity.email),
		})

		if (created === 'email_exists') {
			throw new OAuthFailure(
				'account_exists',
				'An account with that email exists. Sign in with it, then connect this account from the account page.',
			)
		}

		userId = created.userId

		reportEvent({
			type: 'registration',
			ip,
			details: { email: emailDigest(identity.email), provider },
		})
	}

	const user = await userRepository.getUserById(userId)

	if (!user?.is_active) {
		throw new OAuthFailure('account_inactive', 'Account is inactive')
	}

	return { kind: 'sign_in', userId, returnTo: stored.return_to }
}

async function fetchIdentity(
	provider: OAuthProvider,
	code: string,
	stored: StoredOAuthState,
): Promise<OAuthIdentity> {
	const { clientId, clientSecret } = client(provider)

	const token = await requestJson<{ access_token?: string }>(endpoints[provider].token, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/x-www-form-urlencoded',
		},
		body: new URLSearchParams({
			client_id: clientId,
			client_secret: clientSecret,
			code,
			code_verifier: stored.verifier,
			grant_type: 'authorization_code',
			redirect_uri: callbackUrl(stored.origin, provider),
		}),
	})

	if (!token?.access_token) {
		throw new OAuthFailure('oauth_failed', 'The provider did not accept the sign-in')
	}

	const identity =
		provider === 'google'
			? await fetchGoogleIdentity(token.access_token)
			: await fetchGithubIdentity(token.access_token)

	if (!identity) {
		throw new OAuthFailure('oauth_failed', 'The provider did not return the account')
	}

	return identity
}

// How long a provider gets to answer each call, so a hung one can't hold the callback open.
const PROVIDER_TIMEOUT_MS = 10_000

/** The provider's JSON answer, or null when it fails, times out, or isn't JSON. */
async function requestJson<T>(url: string, init: RequestInit): Promise<T | null> {
	try {
		const res = await fetch(url, { ...init, signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) })

		return res.ok ? ((await res.json()) as T) : null
	} catch {
		return null
	}
}

function getJson<T>(url: string, accessToken: string): Promise<T | null> {
	return requestJson<T>(url, {
		headers: {
			Accept: 'application/json',
			Authorization: `Bearer ${accessToken}`,
			'User-Agent': 'bifrost',
		},
	})
}

async function fetchGoogleIdentity(accessToken: string): Promise<OAuthIdentity | null> {
	const info = await getJson<{ sub?: string; email?: string; email_verified?: boolean }>(
		'https://openidconnect.googleapis.com/v1/userinfo',
		accessToken,
	)

	if (!info?.sub) return null

	return {
		provider: 'google',
		subject: info.sub,
		email: info.email && info.email_verified === true ? info.email : null,
	}
}

async function fetchGithubIdentity(accessToken: string): Promise<OAuthIdentity | null> {
	const user = await getJson<{ id?: number }>('https://api.github.com/user', accessToken)

	if (typeof user?.id !== 'number') return null

	const emails = await getJson<{ email: string; primary: boolean; verified: boolean }[]>(
		'https://api.github.com/user/emails',
		accessToken,
	)

	const primary = emails?.find((entry) => entry.primary && entry.verified)

	return { provider: 'github', subject: String(user.id), email: primary?.email ?? null }
}

export async function unlinkIdentity(userId: string, provider: OAuthProvider): Promise<void> {
	const result = await oauthRepository.unlinkIdentity(userId, provider)

	if (result === 'not_found') {
		throw new AuthError('identity_not_found', 'That account is not connected')
	}

	if (result === 'last_sign_in') {
		throw new AuthError(
			'last_sign_in',
			'Add a passkey or connect another account first, so that you can still sign in',
		)
	}
}

export function deleteExpiredOAuthStates(): Promise<number> {
	return oauthRepository.deleteExpiredStates()
}
