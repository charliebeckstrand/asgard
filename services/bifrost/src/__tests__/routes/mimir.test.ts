import { stubServiceEnv } from 'vali/env'

const MIMIR_URL = 'http://mimir.internal:8000'

const MIMIR_API_KEY = 'test-mimir-api-key-that-is-at-least-32-chars'

stubServiceEnv({ MIMIR_URL, MIMIR_API_KEY })

vi.mock('../../auth/index.ts', { spy: true })

vi.mock('vidar/client', () => import('../vidar-client-mock.ts'))

vi.mock('../../lib/db.ts', () => import('../db-mock.ts'))

import { createBifrostApp } from '../../app.ts'
import * as auth from '../../auth/index.ts'
import { makeSession, makeUser, ORIGIN } from '../fixtures.ts'

const mockFindSession = vi.mocked(auth.findSession)

const app = createBifrostApp()

const user = makeUser()

const headers = {
	'Content-Type': 'application/json',
	Cookie: '__Host-session=token',
	Origin: ORIGIN,
}

const fetchMock = vi.fn()

beforeEach(() => {
	vi.resetAllMocks()

	vi.stubGlobal('fetch', fetchMock)

	mockFindSession.mockResolvedValue(makeSession({ user }))

	fetchMock.mockResolvedValue(
		Response.json([], { headers: { 'cache-control': 'private, no-store', 'set-cookie': 'x=1' } }),
	)
})

afterEach(() => {
	vi.unstubAllGlobals()
})

describe('Mimir routes', () => {
	it.each([
		['GET', '/api/places'],
		['PUT', '/api/places/abc'],
		['POST', '/api/places/trips'],
		['DELETE', '/api/picks/2026/5'],
		['GET', '/api/numbers/stats?today=20261116'],
		['GET', '/api/vinyl'],
		['PUT', '/api/vinyl/folders/order'],
		['POST', '/api/photos/uploads'],
	])('forwards %s %s to the same path on Mimir', async (method, path) => {
		await app.request(path, { method, headers, body: method === 'GET' ? undefined : '{}' })

		expect(fetchMock).toHaveBeenCalledWith(
			`${MIMIR_URL}${path}`,
			expect.objectContaining({ method }),
		)
	})

	it('sends the API key and the signed-in user', async () => {
		await app.request('/api/places', { headers })

		const init = fetchMock.mock.calls[0][1] as RequestInit

		const sent = init.headers as Record<string, string>

		expect(sent.authorization).toBe(`Bearer ${MIMIR_API_KEY}`)

		expect(JSON.parse(sent['x-mimir-user'])).toEqual({
			id: user.id,
			roles: ['user'],
			is_verified: true,
		})
	})

	describe('of a public vinyl collection', () => {
		it.each(['/api/vinyl/collections/abc/records', '/api/vinyl/collections/abc/folders'])(
			'forwards GET %s without a session',
			async (path) => {
				mockFindSession.mockResolvedValue(null)

				const res = await app.request(path)

				expect(res.status).toBe(200)

				expect(res.headers.get('set-cookie')).toBeNull()

				expect(fetchMock).toHaveBeenCalledWith(
					`${MIMIR_URL}${path}`,
					expect.objectContaining({ method: 'GET' }),
				)
			},
		)

		it('sends no user, also for one who is signed in', async () => {
			await app.request('/api/vinyl/collections/abc/records', { headers })

			const init = fetchMock.mock.calls[0][1] as RequestInit

			expect(init.headers).not.toHaveProperty('x-mimir-user')
		})

		it.each([
			['GET', '/api/vinyl'],
			['GET', '/api/vinyl/collection'],
			['POST', '/api/vinyl/collections/abc/records'],
			['DELETE', '/api/vinyl/collections/abc/records/def'],
		])('refuses %s %s without a session', async (method, path) => {
			mockFindSession.mockResolvedValue(null)

			const res = await app.request(path, { method, headers: { Origin: ORIGIN } })

			expect(res.status).toBe(401)

			expect(fetchMock).not.toHaveBeenCalled()
		})
	})

	it("sends the request's own id, so both services log the same one", async () => {
		await app.request('/api/places', {
			headers: { ...headers, 'X-Request-Id': 'incoming-42' },
		})

		const init = fetchMock.mock.calls[0][1] as RequestInit

		expect((init.headers as Record<string, string>)['x-request-id']).toBe('incoming-42')
	})

	it.each([
		['GET', 10_000],
		['POST', 30_000],
		['PUT', 30_000],
		['DELETE', 30_000],
	])('waits for a %s for %i ms', async (method, ms) => {
		const timeout = vi.spyOn(AbortSignal, 'timeout')

		await app.request('/api/places/abc', {
			method,
			headers,
			body: method === 'GET' ? undefined : '{}',
		})

		expect(timeout).toHaveBeenCalledExactlyOnceWith(ms)
	})

	it('keeps the query and the body', async () => {
		await app.request('/api/places?sort=name', {
			method: 'POST',
			headers,
			body: JSON.stringify({ name: 'Cafe' }),
		})

		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]

		expect(url).toBe(`${MIMIR_URL}/api/places?sort=name`)

		expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe('{"name":"Cafe"}')

		expect((init.headers as Record<string, string>)['content-type']).toBe('application/json')
	})

	it("passes Mimir's answer through without its cookies", async () => {
		fetchMock.mockResolvedValue(
			Response.json(
				{ error: 'Conflict', message: 'Full', statusCode: 409 },
				{ status: 409, headers: { 'set-cookie': 'x=1', 'cache-control': 'private, no-store' } },
			),
		)

		const res = await app.request('/api/places', {
			method: 'POST',
			headers,
			body: '{}',
		})

		expect(res.status).toBe(409)

		expect(await res.json()).toMatchObject({ message: 'Full' })

		expect(res.headers.get('cache-control')).toBe('private, no-store')

		expect(res.headers.get('set-cookie')).toBeNull()
	})

	it('passes on how long to wait after a rate limit', async () => {
		fetchMock.mockResolvedValue(
			Response.json(
				{ message: 'Too many requests' },
				{ status: 429, headers: { 'retry-after': '6' } },
			),
		)

		const res = await app.request('/api/photos/uploads', { method: 'POST', headers, body: '{}' })

		expect(res.status).toBe(429)

		expect(res.headers.get('retry-after')).toBe('6')
	})

	it('returns 401 without a session and never calls Mimir', async () => {
		mockFindSession.mockResolvedValue(null)

		const res = await app.request('/api/places', { headers })

		expect(res.status).toBe(401)

		expect(fetchMock).not.toHaveBeenCalled()
	})

	it('returns 503 when Mimir is unreachable', async () => {
		fetchMock.mockRejectedValue(new TypeError('fetch failed'))

		const res = await app.request('/api/places', { headers })

		expect(res.status).toBe(503)
	})

	it.each([401, 500])('returns 503 when Mimir answers %i', async (status) => {
		fetchMock.mockResolvedValue(new Response(null, { status }))

		const res = await app.request('/api/places', { headers })

		expect(res.status).toBe(503)
	})

	it.each(['/api/placesx', '/api/account'])('leaves %s alone', async (path) => {
		const res = await app.request(path, { method: 'DELETE', headers })

		expect(res.status).toBe(404)

		expect(fetchMock).not.toHaveBeenCalled()
	})
})
