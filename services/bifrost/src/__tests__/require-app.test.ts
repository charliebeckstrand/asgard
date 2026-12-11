import { stubServiceEnv } from 'vali/env'

const KEY = 'an-app-signing-key-of-at-least-32-chars'

// Bifrost refuses a request that no app signed only in production.
stubServiceEnv({
	NODE_ENV: 'production',
	DATABASE_CA_CERT: 'ca',
	MIMIR_URL: 'http://mimir.test',
	MIMIR_API_KEY: 'a-mimir-api-key-of-at-least-32-chars',
	CLIENT_IP_SECRET: 'a-client-ip-secret-of-at-least-32-chars',
	APP_SIGNING_KEY: KEY,
	RESEND_API_KEY: 'resend',
	TURNSTILE_SITE_KEY: 'site',
	TURNSTILE_SECRET_KEY: 'secret',
})

vi.mock('../auth/index.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('../auth/index.js')>()),
	configure: vi.fn(),
	findSession: vi.fn(),
}))

vi.mock('vidar/client', () => import('./vidar-client-mock.js'))

vi.mock('../lib/db.js', () => import('./db-mock.js'))

import { appSignature } from 'grid/middleware'
import { createBifrostApp } from '../app.js'

const app = createBifrostApp()

/** The headers of a GET of `path` that an app signed now. */
function signed(path: string) {
	const time = Math.floor(Date.now() / 1000)

	return {
		'x-client-ip': '203.0.113.7',
		'x-app-signature': appSignature(KEY, { method: 'GET', path, ip: '203.0.113.7', time }),
	}
}

describe('requireApp in production', () => {
	it.each(['/auth/session', '/api/users', '/api/places'])(
		'refuses %s without a signature',
		async (path) => {
			const res = await app.request(path)

			expect(res.status).toBe(403)

			await expect(res.json()).resolves.toMatchObject({ code: 'app_signature_required' })
		},
	)

	it('lets a signed request reach its route', async () => {
		const res = await app.request('/auth/session', { headers: signed('/auth/session') })

		expect(res.status).toBe(401)

		await expect(res.json()).resolves.toMatchObject({ code: 'not_authenticated' })
	})

	it('lets a request with the legacy secret reach its route', async () => {
		const res = await app.request('/auth/session', {
			headers: { 'x-client-ip-secret': 'a-client-ip-secret-of-at-least-32-chars' },
		})

		expect(res.status).toBe(401)
	})

	it.each(['/api/health', '/auth/oauth/providers', '/auth/register/options'])(
		'answers %s without a signature',
		async (path) => {
			const res = await app.request(path)

			expect(res.status).toBe(200)
		},
	)
})
