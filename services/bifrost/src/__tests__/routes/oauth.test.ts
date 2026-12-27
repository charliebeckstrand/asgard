import { stubServiceEnv } from 'vali/env'

stubServiceEnv()

vi.mock('../../auth/index.js', { spy: true })

vi.mock('../../lib/repositories.js')

// Records each request that a rate limit sees, then lets it through.
const { limited } = vi.hoisted(() => ({ limited: [] as string[] }))

vi.mock('grid/middleware', async (importOriginal) => ({
	...(await importOriginal<typeof import('grid/middleware')>()),
	rateLimit: vi
		.fn()
		.mockReturnValue(
			async (c: { req: { method: string; path: string } }, next: () => Promise<void>) => {
				limited.push(`${c.req.method} ${c.req.path}`)

				await next()
			},
		),
}))

vi.mock('vidar/client', () => import('../vidar-client-mock.js'))

vi.mock('../../lib/db.js', () => import('../db-mock.js'))

import { createBifrostApp } from '../../app.js'
import { AuthError } from '../../auth/errors.js'
import * as auth from '../../auth/index.js'
import { OAuthFailure } from '../../auth/oauth.js'
import type { LinkedIdentity } from '../../lib/oauth-repository.js'
import { activityRepository, mfaRepository, oauthRepository } from '../../lib/repositories.js'
import type { Session } from '../../lib/schemas.js'
import { makeSession, makeUser, ORIGIN, USER_ID } from '../fixtures.js'

const mockFindSession = vi.mocked(auth.findSession)

const mockStartOAuth = vi.mocked(auth.startOAuth)

const mockCompleteOAuth = vi.mocked(auth.completeOAuth)

const mockGetFactors = vi.mocked(mfaRepository.getFactors)

const mockCreateSession = vi.mocked(auth.createSession)

const mockEnabledProviders = vi.mocked(auth.enabledProviders)

const mockGetIdentities = vi.mocked(oauthRepository.getIdentities)

const mockUnlinkIdentity = vi.mocked(auth.unlinkIdentity)

const mockSendSecurityNotice = vi.mocked(auth.sendSecurityNotice)

const mockRecordActivity = vi.mocked(activityRepository.record)

const app = createBifrostApp()

// The Midgard app forwards `/auth/*` with its own host in `x-forwarded-host`.
const viaApp = { 'x-forwarded-host': 'localhost:3000' }

// A recent session that passed a second step, so the step-up check lets it through.
function signedIn(overrides: Partial<Session> = {}) {
	mockFindSession.mockResolvedValue(
		makeSession({ created_at: new Date().toISOString(), two_step: true, ...overrides }),
	)
}

function callback(query: string, cookie = '__Host-oauth=the-state') {
	return app.request(`/auth/oauth/google/callback?${query}`, {
		headers: { ...viaApp, Cookie: cookie },
	})
}

function cookies(res: Response): string[] {
	return res.headers.getSetCookie()
}

describe('OAuth routes', () => {
	beforeEach(() => {
		vi.resetAllMocks()

		limited.length = 0

		mockFindSession.mockResolvedValue(null)

		mockStartOAuth.mockResolvedValue({
			state: 'the-state',
			url: 'https://accounts.google.com/o/oauth2/v2/auth?state=the-state',
		})

		mockCompleteOAuth.mockResolvedValue({ kind: 'sign_in', userId: USER_ID, returnTo: '/users' })

		mockGetFactors.mockResolvedValue({ email: false, passkeys: 0, totp: false, recovery_codes: 0 })

		mockCreateSession.mockResolvedValue({ token: 'session-token', session: {} as Session })
	})

	describe('GET /auth/oauth/providers', () => {
		it('lists the providers set up', async () => {
			mockEnabledProviders.mockReturnValue(['github'])

			const res = await app.request('/auth/oauth/providers')

			expect(res.status).toBe(200)

			expect(await res.json()).toEqual({ providers: ['github'] })
		})

		it('leaves the answer cacheable, since Midgard caches it', async () => {
			mockEnabledProviders.mockReturnValue(['github'])

			const res = await app.request('/auth/oauth/providers')

			expect(res.headers.get('cache-control')).toBeNull()
		})
	})

	describe('GET /auth/oauth/:provider/start', () => {
		it('goes to the provider with the state in a cookie', async () => {
			const res = await app.request('/auth/oauth/google/start?return_to=/users', {
				headers: viaApp,
			})

			expect(res.status).toBe(302)

			expect(res.headers.get('Location')).toBe(
				'https://accounts.google.com/o/oauth2/v2/auth?state=the-state',
			)

			expect(mockStartOAuth).toHaveBeenCalledWith('google', {
				origin: ORIGIN,
				returnTo: '/users',
				linkTo: undefined,
			})

			const [stateCookie] = cookies(res)

			expect(stateCookie).toContain('__Host-oauth=the-state')

			expect(stateCookie).toContain('HttpOnly')

			expect(stateCookie).toContain('SameSite=Lax')

			expect(limited).toContain('GET /auth/oauth/google/start')
		})

		it('never returns to another site', async () => {
			await app.request('/auth/oauth/google/start?return_to=//evil.example', { headers: viaApp })

			expect(mockStartOAuth.mock.calls[0]?.[1]).toMatchObject({ returnTo: '/' })
		})

		it('refuses a host that is not one of the apps', async () => {
			const res = await app.request('/auth/oauth/google/start', {
				headers: { 'x-forwarded-host': 'evil.example' },
			})

			expect(res.status).toBe(400)

			expect(await res.json()).toMatchObject({
				statusCode: 400,
				code: 'unknown_origin',
				message: 'Unknown app origin',
			})

			expect(mockStartOAuth).not.toHaveBeenCalled()
		})

		it('answers 404 for an unknown provider', async () => {
			const res = await app.request('/auth/oauth/gitlab/start', { headers: viaApp })

			expect(res.status).toBe(404)
		})

		it('goes back to sign-in when the provider is not set up', async () => {
			mockStartOAuth.mockRejectedValue(new AuthError('oauth_unavailable', 'Not set up'))

			const res = await app.request('/auth/oauth/google/start', { headers: viaApp })

			expect(res.headers.get('Location')).toBe('/login?error=oauth_unavailable')
		})

		describe('with link=1', () => {
			it('binds the sign-in to the session', async () => {
				signedIn()

				await app.request('/auth/oauth/google/start?link=1', {
					headers: { ...viaApp, Cookie: '__Host-session=token' },
				})

				expect(mockStartOAuth).toHaveBeenCalledWith('google', {
					origin: ORIGIN,
					returnTo: '/account',
					linkTo: expect.objectContaining({ id: 'session-hash' }),
				})
			})

			it('goes to sign-in without a session', async () => {
				const res = await app.request('/auth/oauth/google/start?link=1', { headers: viaApp })

				expect(res.headers.get('Location')).toBe('/login')

				expect(mockStartOAuth).not.toHaveBeenCalled()
			})

			it('asks for a recent sign-in', async () => {
				signedIn({ created_at: '2026-01-01T00:00:00.000Z' })

				const res = await app.request('/auth/oauth/google/start?link=1', {
					headers: { ...viaApp, Cookie: '__Host-session=token' },
				})

				expect(res.headers.get('Location')).toBe('/account?error=sign_in_again')

				expect(mockStartOAuth).not.toHaveBeenCalled()
			})

			it('asks for the second step', async () => {
				signedIn({ two_step: false })

				mockGetFactors.mockResolvedValue({
					email: false,
					passkeys: 1,
					totp: false,
					recovery_codes: 0,
				})

				const res = await app.request('/auth/oauth/google/start?link=1', {
					headers: { ...viaApp, Cookie: '__Host-session=token' },
				})

				expect(res.headers.get('Location')).toBe('/account?error=second_step_required')

				expect(mockStartOAuth).not.toHaveBeenCalled()
			})

			it('asks for a verified email', async () => {
				signedIn({ user: makeUser({ is_verified: false }) })

				const res = await app.request('/auth/oauth/google/start?link=1', {
					headers: { ...viaApp, Cookie: '__Host-session=token' },
				})

				expect(res.headers.get('Location')).toBe('/account?error=email_unverified')

				expect(mockStartOAuth).not.toHaveBeenCalled()
			})
		})
	})

	describe('GET /auth/oauth/:provider/callback', () => {
		it('starts a session and goes to the return path', async () => {
			const res = await callback('code=the-code&state=the-state')

			expect(res.status).toBe(302)

			expect(res.headers.get('Location')).toBe('/users')

			expect(mockCompleteOAuth).toHaveBeenCalledWith('google', 'the-state', 'the-code')

			expect(mockCreateSession).toHaveBeenCalledWith(USER_ID, {
				replacing: undefined,
				twoStep: false,
			})

			expect(cookies(res).some((c) => c.startsWith('__Host-session=session-token'))).toBe(true)

			expect(cookies(res).some((c) => c.startsWith('__Host-oauth=;'))).toBe(true)

			expect(limited).toContain('GET /auth/oauth/google/callback')

			expect(mockRecordActivity).toHaveBeenCalledWith(
				expect.objectContaining({ userId: USER_ID, action: 'signed_in', detail: 'google' }),
			)
		})

		it('starts a one-step session when the user has a second factor', async () => {
			mockGetFactors.mockResolvedValue({
				email: false,
				passkeys: 1,
				totp: false,
				recovery_codes: 0,
			})

			const res = await callback('code=the-code&state=the-state')

			expect(res.headers.get('Location')).toBe('/users')

			expect(mockCreateSession).toHaveBeenCalledWith(USER_ID, {
				replacing: undefined,
				twoStep: false,
			})
		})

		it('goes to the return path after connecting an account', async () => {
			mockCompleteOAuth.mockResolvedValue({ kind: 'linked', userId: USER_ID, returnTo: '/account' })

			const res = await callback('code=the-code&state=the-state')

			expect(res.headers.get('Location')).toBe('/account')

			expect(mockCreateSession).not.toHaveBeenCalled()

			expect(mockSendSecurityNotice).toHaveBeenCalledWith(
				USER_ID,
				'A Google account was connected to your account',
				'http://localhost:3000',
			)

			expect(mockRecordActivity).toHaveBeenCalledWith(
				expect.objectContaining({ userId: USER_ID, action: 'account_connected', detail: 'google' }),
			)
		})

		it.each([
			['a state that differs from the cookie', 'code=c&state=other', '__Host-oauth=the-state'],
			['no state cookie', 'code=c&state=the-state', ''],
			['no state', 'code=c', undefined],
		])('refuses %s', async (_case, query, cookie) => {
			const res = await callback(query, cookie)

			expect(res.headers.get('Location')).toBe('/login?error=oauth_failed')

			expect(mockCompleteOAuth).not.toHaveBeenCalled()
		})

		it('passes a cancel at the provider on without a code', async () => {
			mockCompleteOAuth.mockRejectedValue(new OAuthFailure('oauth_failed', 'Canceled', true))

			const res = await callback('error=access_denied&state=the-state')

			expect(mockCompleteOAuth).toHaveBeenCalledWith('google', 'the-state', undefined)

			expect(res.headers.get('Location')).toBe('/account?error=oauth_failed')
		})

		it.each([
			[new OAuthFailure('account_exists', 'Exists'), '/login?error=account_exists'],
			[new OAuthFailure('identity_in_use', 'In use', true), '/account?error=identity_in_use'],
			[new Error('boom'), '/login?error=oauth_failed'],
		])('sends a failure back with its code', async (err, location) => {
			mockCompleteOAuth.mockRejectedValue(err)

			const res = await callback('code=the-code&state=the-state')

			expect(res.headers.get('Location')).toBe(location)

			expect(mockCreateSession).not.toHaveBeenCalled()
		})
	})

	describe('connected accounts', () => {
		const headers = { Cookie: '__Host-session=token', Origin: ORIGIN }

		it('lists the accounts of the signed-in user', async () => {
			signedIn()

			const identities: LinkedIdentity[] = [
				{ provider: 'github', email: 'alice@example.com', created_at: '2026-09-26T00:00:00Z' },
			]

			mockGetIdentities.mockResolvedValue(identities)

			const res = await app.request('/auth/oauth/identities', { headers })

			expect(res.status).toBe(200)

			expect(await res.json()).toEqual({ identities })

			expect(mockGetIdentities).toHaveBeenCalledWith(USER_ID)
		})

		it('needs a session', async () => {
			const res = await app.request('/auth/oauth/identities')

			expect(res.status).toBe(401)
		})

		it('disconnects an account after a recent sign-in', async () => {
			signedIn()

			const res = await app.request('/auth/oauth/identities/github', {
				method: 'DELETE',
				headers,
			})

			expect(res.status).toBe(204)

			expect(mockUnlinkIdentity).toHaveBeenCalledWith(USER_ID, 'github')
		})

		it('asks for a recent sign-in to disconnect', async () => {
			signedIn({ created_at: '2026-01-01T00:00:00.000Z' })

			const res = await app.request('/auth/oauth/identities/github', {
				method: 'DELETE',
				headers,
			})

			expect(res.status).toBe(403)

			expect(mockUnlinkIdentity).not.toHaveBeenCalled()
		})

		it('asks for the second step to disconnect', async () => {
			signedIn({ two_step: false })

			mockGetFactors.mockResolvedValue({
				email: false,
				passkeys: 1,
				totp: false,
				recovery_codes: 0,
			})

			const res = await app.request('/auth/oauth/identities/github', {
				method: 'DELETE',
				headers,
			})

			expect(res.status).toBe(403)

			expect(await res.json()).toMatchObject({ code: 'second_step_required' })

			expect(mockUnlinkIdentity).not.toHaveBeenCalled()
		})

		it('keeps the last way to sign in', async () => {
			signedIn()

			mockUnlinkIdentity.mockRejectedValue(new AuthError('last_sign_in', 'Keep one'))

			const res = await app.request('/auth/oauth/identities/github', {
				method: 'DELETE',
				headers,
			})

			expect(res.status).toBe(409)
		})
	})
})
