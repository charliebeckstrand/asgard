import { stubServiceEnv } from 'vali/env'

const KEY = 'an-app-signing-key-of-at-least-32-chars'

stubServiceEnv({
	NODE_ENV: 'production',
	DATABASE_CA_CERT: 'ca',
	MIMIR_URL: 'http://mimir.test',
	MIMIR_API_KEY: 'a-mimir-api-key-of-at-least-32-chars',
	APP_SIGNING_KEY: KEY,
	RESEND_API_KEY: 'resend',
	TURNSTILE_SITE_KEY: 'site',
	TURNSTILE_SECRET_KEY: 'secret',
})

vi.mock('../auth/index.js', { spy: true })

vi.mock('../lib/repositories.js')

vi.mock('vidar/client', () => import('./vidar-client-mock.js'))

vi.mock('../lib/db.js', () => import('./db-mock.js'))

import { appSignature } from 'grid/middleware'
import spec from '../../openapi.json' with { type: 'json' }
import { createBifrostApp } from '../app.js'
import * as auth from '../auth/index.js'
import { mfaRepository } from '../lib/repositories.js'
import type { Session } from '../lib/schemas.js'
import { makeSession, makeUser, ORIGIN, USER_ID } from './fixtures.js'

// Who each route lets in. The routes come from the spec, so a new route fails
// here until it refuses the wrong caller or joins one of the lists below.

const app = createBifrostApp()

/** The routes that answer with no session: the ways to sign in, sign up and recover. */
const NO_SESSION = [
	'GET /api/health',
	'GET /auth/oauth/providers',
	'GET /auth/register/options',
	'POST /auth/login',
	'POST /auth/login/options',
	'POST /auth/login/passkey',
	'POST /auth/logout',
	'POST /auth/register',
	'POST /auth/reset-password',
	'POST /auth/reset-password/confirm',
	'POST /auth/verify-email/confirm',
]

/** The routes that answer with no signature either (`OPEN_TO_ALL`). */
const NO_SIGNATURE = NO_SESSION.slice(0, 3)

/** The routes that a session uses to pass its second step. */
const PENDING = [
	'GET /auth/mfa',
	'GET /auth/session',
	'POST /auth/session/verify',
	'POST /auth/session/verify/email',
	'POST /auth/session/verify/options',
]

/** The routes that change how a user signs in. */
const SIGN_IN_CHANGES = [
	'DELETE /auth/account/password',
	'DELETE /auth/mfa/email',
	'DELETE /auth/mfa/totp',
	'DELETE /auth/oauth/identities/{provider}',
	'DELETE /auth/passkeys/{id}',
	'POST /auth/mfa/recovery-codes',
	'POST /auth/mfa/totp',
	'POST /auth/mfa/totp/setup',
	'POST /auth/passkeys',
	'POST /auth/passkeys/options',
	'PUT /auth/mfa/email',
	// Without the current password: a first password is a new way to sign in.
	'PUT /auth/account/password',
]

/** The routes that need a recent sign-in and the second step, but no verified email. */
const ACCOUNT_CHANGES = ['DELETE /auth/account', 'POST /auth/account/email']

/** Bodies for the routes that check the body before the session. */
const BODIES: Record<string, unknown> = {
	'PATCH /auth/account': { name: 'Alice' },
	'POST /auth/session/confirm': { password: 'correct-password' },
	'PUT /auth/account/password': { password: 'a-new-password' },
	'PATCH /auth/passkeys/{id}': { name: 'Phone' },
	'POST /auth/account/email': { email: 'new@example.com' },
	'POST /auth/account/email/confirm': { code: '123456' },
	'POST /auth/mfa/totp': { code: '123456' },
	'POST /auth/passkeys': {
		id: 'id',
		rawId: 'id',
		type: 'public-key',
		response: {},
		clientExtensionResults: {},
	},
	'POST /auth/session/verify': { email_code: '123456' },
}

const routes = Object.entries(spec.paths).flatMap(([path, methods]) =>
	Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`),
)

const sessionRoutes = routes.filter((route) => !NO_SESSION.includes(route))

const adminRoutes = routes.filter((route) => / \/api\/(users|security)(\/|$)/.test(route))

let caller = 0

interface Caller {
	session?: Session
	signed?: boolean
	origin?: string
}

/** Sends `route` as a browser on an app does. Each request has its own address, so none is limited. */
function send(route: string, { session, signed = true, origin = ORIGIN }: Caller = {}) {
	vi.mocked(auth.findSession).mockResolvedValue(session ?? null)

	const [method = '', template = ''] = route.split(' ')

	const path = template
		.replace('{id}', USER_ID)
		.replace('{provider}', 'github')
		.replace('{ip}', '203.0.113.9')

	caller += 1

	const ip = `198.51.100.${caller % 250}`

	const time = Math.floor(Date.now() / 1000)

	const headers = new Headers({ Origin: origin })

	if (session) headers.set('Cookie', '__Host-session=token')

	if (signed) {
		headers.set('x-client-ip', ip)

		headers.set('x-app-signature', appSignature(KEY, { method, path, ip, time }))
	}

	const body = method === 'GET' ? undefined : JSON.stringify(BODIES[route] ?? {})

	if (body) headers.set('Content-Type', 'application/json')

	return app.request(path, { method, headers, body })
}

async function expectRefusal(res: Response, status: number, code: string) {
	expect(res.status).toBe(status)

	expect(await res.json()).toMatchObject({ code })
}

/** An admin whose session passed the second step just now: the caller that may do the most. */
const admin = () =>
	makeSession({ ...now(), two_step: true, user: makeUser({ roles: ['user', 'admin'] }) })

const now = () => ({ created_at: new Date().toISOString() })

const stale = () => ({ created_at: new Date(Date.now() - 11 * 60 * 1000).toISOString() })

describe('access to each route', () => {
	beforeEach(() => {
		vi.mocked(mfaRepository.getFactors).mockResolvedValue({
			email: true,
			passkeys: 0,
			totp: false,
			recovery_codes: 0,
		})
	})

	it('knows each route that it lists', () => {
		expect(routes).toEqual(
			expect.arrayContaining([...NO_SESSION, ...PENDING, ...SIGN_IN_CHANGES, ...ACCOUNT_CHANGES]),
		)

		expect(adminRoutes).toHaveLength(8)
	})

	it.each(routes.filter((route) => !NO_SIGNATURE.includes(route)))(
		'%s refuses even an admin when no app signed the request',
		async (route) => {
			await expectRefusal(
				await send(route, { session: admin(), signed: false }),
				403,
				'app_signature_required',
			)
		},
	)

	it.each(sessionRoutes)('%s refuses a request with no session', async (route) => {
		await expectRefusal(await send(route), 401, 'not_authenticated')
	})

	it.each(sessionRoutes.filter((route) => !PENDING.includes(route)))(
		'%s refuses a session that waits for its second step',
		async (route) => {
			const session = makeSession({ ...now(), pending: true })

			await expectRefusal(await send(route, { session }), 403, 'second_step_required')
		},
	)

	it.each(adminRoutes)('%s refuses a user who is not an admin', async (route) => {
		const session = makeSession({ ...now(), two_step: true })

		await expectRefusal(await send(route, { session }), 403, 'role_required')
	})

	it.each(adminRoutes)('%s refuses an admin before the second step', async (route) => {
		await expectRefusal(
			await send(route, { session: { ...admin(), two_step: false } }),
			403,
			'second_step_required',
		)
	})

	it.each([...SIGN_IN_CHANGES, ...ACCOUNT_CHANGES])(
		'%s refuses a user with a second factor before the second step',
		async (route) => {
			await expectRefusal(
				await send(route, { session: makeSession(now()) }),
				403,
				'second_step_required',
			)
		},
	)

	it.each([...SIGN_IN_CHANGES, ...ACCOUNT_CHANGES])(
		'%s refuses a sign-in older than ten minutes',
		async (route) => {
			const session = makeSession({ ...stale(), two_step: true })

			await expectRefusal(await send(route, { session }), 403, 'sign_in_again')
		},
	)

	it.each(SIGN_IN_CHANGES)('%s refuses an unverified email', async (route) => {
		const session = makeSession({
			...now(),
			two_step: true,
			user: makeUser({ is_verified: false }),
		})

		await expectRefusal(await send(route, { session }), 403, 'email_unverified')
	})
})

describe('a confirmation on an old session', () => {
	it('stands in for a recent sign-in', async () => {
		vi.mocked(mfaRepository.getFactors).mockResolvedValue({
			email: true,
			passkeys: 0,
			totp: false,
			recovery_codes: 0,
		})

		const session = makeSession({
			...stale(),
			confirmed_at: new Date().toISOString(),
			two_step: true,
		})

		vi.mocked(mfaRepository.setEmailCodes).mockResolvedValue(undefined)

		const res = await send('PUT /auth/mfa/email', { session })

		expect(res.status).toBe(204)
	})

	it.each([...SIGN_IN_CHANGES, ...ACCOUNT_CHANGES])(
		'lapses after ten minutes for %s',
		async (route) => {
			const session = makeSession({ ...stale(), confirmed_at: stale().created_at, two_step: true })

			await expectRefusal(await send(route, { session }), 403, 'sign_in_again')
		},
	)
})

describe('access from another site', () => {
	const FOREIGN = 'https://evil.example'

	/** The preflight that a browser sends before `route`. No app signs one, because no browser calls bifrost. */
	function preflight(route: string, origin: string) {
		const [method = '', path = ''] = route.split(' ')

		return app.request(path.replace('{id}', USER_ID), {
			method: 'OPTIONS',
			headers: { Origin: origin, 'Access-Control-Request-Method': method },
		})
	}

	it.each(sessionRoutes)('%s gives another site no leave to call it', async (route) => {
		const res = await preflight(route, FOREIGN)

		expect(res.headers.get('access-control-allow-origin')).toBeNull()
	})

	it('gives an app leave to call a route', async () => {
		const res = await preflight('GET /auth/session', ORIGIN)

		expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN)

		expect(res.headers.get('access-control-allow-credentials')).toBe('true')
	})

	it('gives another site no leave to read an answer', async () => {
		const res = await send('GET /auth/session', { session: admin(), origin: FOREIGN })

		expect(res.headers.get('access-control-allow-origin')).toBeNull()
	})
})
