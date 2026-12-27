import { stubServiceEnv } from 'vali/env'

stubServiceEnv()

vi.mock('../auth/index.js', { spy: true })

vi.mock('../lib/repositories.js')

const BANNED = '203.0.113.66'

vi.mock('vidar/client', async () => ({
	...(await import('./vidar-client-mock.js')),
	banCheck: (): MiddlewareHandler => async (c, next) => {
		if (getIpAddress(c) === BANNED) throw new HTTPException(403, { message: 'Banned' })

		await next()
	},
}))

vi.mock('../lib/db.js', () => import('./db-mock.js'))

import { HTTPException } from 'grid'
import { getIpAddress } from 'grid/middleware'
import type { MiddlewareHandler } from 'hono'
import { reportEvent } from 'vidar/client'
import { createBifrostApp } from '../app.js'
import { ORIGIN } from './fixtures.js'

/** Sends `count` requests from one address and returns the status of the last. */
async function flood(method: string, path: string, ip: string, count: number) {
	const app = createBifrostApp()

	let status = 0

	for (let sent = 0; sent < count; sent++) {
		const res = await app.request(path, {
			method,
			headers: { 'do-connecting-ip': ip, origin: ORIGIN },
		})

		status = res.status
	}

	return status
}

describe('ban check', () => {
	it.each([
		['POST', '/auth/login'],
		['POST', '/auth/login/passkey'],
		['POST', '/auth/session/verify'],
		['POST', '/auth/session/confirm'],
		['GET', '/auth/oauth/google/start'],
		['GET', '/auth/oauth/google/callback'],
		['POST', '/auth/register'],
		['POST', '/auth/verify-email'],
		['POST', '/auth/reset-password'],
		['POST', '/auth/reset-password/confirm'],
		['POST', '/auth/account/email'],
		['POST', '/auth/account/email/confirm'],
		['POST', '/auth/account/password'],
	])('refuses %s %s from a banned address', async (method, path) => {
		const res = await createBifrostApp().request(path, {
			method,
			headers: { 'do-connecting-ip': BANNED, origin: ORIGIN },
		})

		expect(res.status).toBe(403)

		await expect(res.json()).resolves.toMatchObject({ message: 'Banned' })
	})
})

describe('rate limit reports', () => {
	beforeEach(() => {
		vi.mocked(reportEvent).mockClear()
	})

	it('reports a write that a limit turns away', async () => {
		expect(await flood('POST', '/auth/login', '203.0.113.7', 11)).toBe(429)

		expect(reportEvent).toHaveBeenCalledExactlyOnceWith({
			type: 'rate_limited',
			ip: '203.0.113.7',
			details: { route: '/auth/login' },
		})
	})

	// Any site can make its visitor's browser send these, and Vidar bans an
	// address with enough reports.
	it.each([
		['GET', '/auth/oauth/google/start'],
		['HEAD', '/auth/oauth/google/start'],
		['GET', '/auth/login'],
	])('limits %s %s without reporting it', async (method, path) => {
		expect(await flood(method, path, '203.0.113.8', 11)).toBe(429)

		expect(reportEvent).not.toHaveBeenCalled()
	})
})
