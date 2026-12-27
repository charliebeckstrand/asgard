import type { Logger } from 'grid/log'
import { clientIp } from 'grid/middleware'
import { Hono } from 'hono'
import {
	banCheck,
	configure,
	listBans,
	listThreats,
	removeBan,
	reportEvent,
	resolveThreat,
} from '../client.js'

const VIDAR_URL = 'http://vidar.test'

const logger = { warn: vi.fn(), info: vi.fn() } as unknown as Logger

const base = { service: 'bifrost', logger }

function makeApp() {
	const app = new Hono()

	app.use('*', clientIp({ header: 'do-connecting-ip' }))

	app.use('*', banCheck())

	app.get('/test', (c) => c.text('OK'))

	return app
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' },
	})
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
	fetchMock = vi.fn()

	vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
	vi.unstubAllGlobals()
})

describe('banCheck middleware', () => {
	describe('when unconfigured (no vidarUrl)', () => {
		beforeEach(() => {
			configure(base)
		})

		it('passes the request through without calling fetch', async () => {
			const app = makeApp()

			const res = await app.request('/test')

			expect(res.status).toBe(200)

			expect(fetchMock).not.toHaveBeenCalled()
		})
	})

	describe('when configured', () => {
		beforeEach(() => {
			configure({ ...base, vidarUrl: VIDAR_URL })
		})

		it('blocks the request with 403 when Vidar reports banned', async () => {
			fetchMock.mockResolvedValueOnce(jsonResponse({ banned: true, reason: 'brute-force' }))

			const res = await makeApp().request('/test')

			expect(res.status).toBe(403)
		})

		it('names the ban with a code', async () => {
			fetchMock.mockResolvedValueOnce(jsonResponse({ banned: true }))

			const app = makeApp()

			app.onError((err, c) => c.json({ code: 'code' in err ? err.code : undefined }))

			const res = await app.request('/test')

			expect(await res.json()).toEqual({ code: 'address_banned' })
		})

		it('checks the /64 of an IPv6 address, with the API key', async () => {
			configure({ ...base, vidarUrl: VIDAR_URL, vidarApiKey: 'key' })

			fetchMock.mockResolvedValueOnce(jsonResponse({ banned: false }))

			await makeApp().request('/test', { headers: { 'do-connecting-ip': '2001:db8:1:2:3:4:5:6' } })

			const [url, init] = fetchMock.mock.calls[0] ?? []

			expect(new URL(url).searchParams.get('ip')).toBe('2001:db8:1:2::')

			expect(new Headers(init.headers).get('authorization')).toBe('Bearer key')
		})

		it('proceeds when Vidar reports not-banned', async () => {
			fetchMock.mockResolvedValueOnce(jsonResponse({ banned: false }))

			const res = await makeApp().request('/test')

			expect(res.status).toBe(200)
		})

		it.each([
			['Vidar fails', () => Promise.resolve(new Response('boom', { status: 503 }))],
			['Vidar is unreachable', () => Promise.reject(new TypeError('connect ECONNREFUSED'))],
			[
				'the answer has another shape',
				() => Promise.resolve(jsonResponse({ unexpected: 'shape' })),
			],
		])('lets the request through when %s', async (_, answer) => {
			fetchMock.mockImplementationOnce(answer)

			const res = await makeApp().request('/test')

			expect(res.status).toBe(200)
		})

		it.each([401, 500])('stops asking Vidar after repeated %i answers', async (status) => {
			const app = makeApp()

			for (let i = 0; i < 6; i++) {
				fetchMock.mockResolvedValueOnce(new Response('nope', { status }))

				await app.request('/test')
			}

			const callsBefore = fetchMock.mock.calls.length

			await app.request('/test')

			expect(fetchMock.mock.calls.length).toBe(callsBefore)
		})
	})
})

describe('reportEvent', () => {
	/** Waits for the request that reports the event. */
	const reported = () =>
		vi.waitFor(() => {
			expect(fetchMock).toHaveBeenCalledWith(`${VIDAR_URL}/vidar/events`, expect.anything())

			return fetchMock.mock.calls[0]?.[1] as RequestInit
		})

	beforeEach(() => {
		configure({ ...base, vidarUrl: VIDAR_URL })
	})

	it('swallows a network failure', async () => {
		fetchMock.mockRejectedValueOnce(new TypeError('network down'))

		expect(() => reportEvent({ type: 'login_failed', ip: '1.2.3.4' })).not.toThrow()

		await vi.waitFor(() => {
			expect(fetchMock).toHaveBeenCalledOnce()
		})
	})

	it('does not throw when Vidar is unconfigured', () => {
		configure(base)

		expect(() => reportEvent({ type: 'login_failed', ip: '1.2.3.4' })).not.toThrow()

		expect(fetchMock).not.toHaveBeenCalled()
	})

	it('reports an IPv6 address as its /64', async () => {
		fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }))

		reportEvent({ type: 'login_failed', ip: '2001:db8:1:2::77' })

		const init = await reported()

		expect(JSON.parse(init.body as string)).toMatchObject({ ip: '2001:db8:1:2::' })
	})

	it('posts the event payload to /vidar/events', async () => {
		fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }))

		reportEvent({ type: 'login_failed', ip: '1.2.3.4', details: { user_id: 'u1' } })

		const init = await reported()

		expect(init.method).toBe('POST')

		expect(JSON.parse(init.body as string)).toEqual({
			ip: '1.2.3.4',
			event_type: 'login_failed',
			details: { user_id: 'u1' },
			service: 'bifrost',
		})
	})
})

describe('admin calls', () => {
	const threat = {
		id: '00000000-0000-4000-8000-000000000003',
		threat_type: 'brute_force',
		severity: 'medium',
		ip: '203.0.113.7',
		details: {},
		action_taken: 'Banned for 1h',
		resolved: false,
		created_at: '2026-09-27T00:00:00.000Z',
	}

	beforeEach(() => {
		configure({ ...base, vidarUrl: VIDAR_URL })
	})

	it('lists threats with the resolved filter', async () => {
		fetchMock.mockResolvedValueOnce(jsonResponse({ data: [threat], total: 1 }))

		const result = await listThreats(false)

		expect(result).toEqual({ data: [threat], total: 1 })

		expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${VIDAR_URL}/vidar/threats?resolved=false`)
	})

	it('answers null for an unknown threat', async () => {
		fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'Not found' }, 404))

		expect(await resolveThreat(threat.id, true)).toBeNull()
	})

	it('lists the bans in force', async () => {
		const ban = {
			id: '00000000-0000-4000-8000-000000000004',
			ip: '203.0.113.7',
			reason: 'brute_force',
			rule_id: 'brute_force',
			created_by: 'vidar',
			expires_at: '2026-09-27T01:00:00.000Z',
			created_at: '2026-09-27T00:00:00.000Z',
		}

		fetchMock.mockResolvedValueOnce(jsonResponse({ data: [ban], total: 1 }))

		expect(await listBans()).toEqual({ data: [ban], total: 1 })

		expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${VIDAR_URL}/vidar/bans`)
	})

	it('lifts a ban', async () => {
		fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'Ban removed' }))

		expect(await removeBan('203.0.113.7')).toBe(true)

		expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${VIDAR_URL}/vidar/bans/203.0.113.7`)
	})

	it('answers false when the address is not banned', async () => {
		fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'Not found' }, 404))

		expect(await removeBan('203.0.113.7')).toBe(false)
	})

	it('fails with 503 when Vidar is unconfigured', async () => {
		configure(base)

		await expect(listThreats()).rejects.toMatchObject({ status: 503 })

		expect(fetchMock).not.toHaveBeenCalled()
	})

	it.each([
		['listThreats', () => listThreats()],
		['resolveThreat', () => resolveThreat('00000000-0000-4000-8000-000000000003', true)],
		['listBans', () => listBans()],
		['removeBan', () => removeBan('203.0.113.7')],
	])('fails %s with 503 when Vidar is down', async (_, call) => {
		fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'Oops' }, 500))

		await expect(call()).rejects.toMatchObject({ status: 503 })
	})

	it('fails with 503 on a response it does not recognize', async () => {
		fetchMock.mockResolvedValueOnce(jsonResponse({ nope: true }))

		await expect(listThreats()).rejects.toMatchObject({ status: 503 })
	})
})
