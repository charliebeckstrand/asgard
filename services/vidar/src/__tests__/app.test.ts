import { stubServiceEnv } from 'vali/env'

const API_KEY = 'test-vidar-api-key-that-is-at-least-32-chars'

stubServiceEnv({ VIDAR_API_KEY: API_KEY })

vi.mock('../lib/db.ts')

vi.mock('../handlers/bans.ts')

vi.mock('../handlers/events.ts')

vi.mock('../handlers/threats.ts')

import { createVidarApp } from '../app.ts'
import { isIpBanned, listActiveBans, removeBan } from '../handlers/bans.ts'
import { ingestEvent } from '../handlers/events.ts'
import { listThreats, setThreatResolved } from '../handlers/threats.ts'
import { db } from '../lib/db.ts'

const app = createVidarApp()

const auth = { Authorization: `Bearer ${API_KEY}` }

const THREAT_ID = '550e8400-e29b-41d4-a716-446655440000'

beforeEach(() => {
	vi.clearAllMocks()
})

describe('api key auth', () => {
	it('rejects requests without the key', async () => {
		const res = await app.request('/vidar/threats')

		expect(res.status).toBe(401)
	})

	it('rejects requests with the wrong key', async () => {
		const res = await app.request('/vidar/threats', {
			headers: { Authorization: 'Bearer wrong-key' },
		})

		expect(res.status).toBe(401)
	})

	it('leaves health open', async () => {
		vi.mocked(db.ping).mockResolvedValue(true)

		const res = await app.request('/vidar/health')

		expect(res.status).toBe(200)
	})
})

describe('GET /vidar/health', () => {
	it('reports unhealthy when the database is down', async () => {
		vi.mocked(db.ping).mockResolvedValue(false)

		const res = await app.request('/vidar/health')

		expect(res.status).toBe(503)
	})
})

describe('PATCH /vidar/threats/:id', () => {
	function patch(id: string, body: unknown) {
		return app.request(`/vidar/threats/${id}`, {
			method: 'PATCH',
			headers: { ...auth, 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		})
	}

	it('returns the updated threat', async () => {
		vi.mocked(setThreatResolved).mockResolvedValue({
			id: THREAT_ID,
			threat_type: 'brute_force',
			severity: 'medium',
			ip: '203.0.113.42',
			details: {},
			action_taken: 'Banned for 1h',
			resolved: true,
			created_at: '2026-09-25T12:00:00.000Z',
		})

		const res = await patch(THREAT_ID, { resolved: true })

		expect(res.status).toBe(200)

		expect(setThreatResolved).toHaveBeenCalledWith(THREAT_ID, true)
	})

	it('returns 404 when the threat does not exist', async () => {
		vi.mocked(setThreatResolved).mockResolvedValue(null)

		const res = await patch(THREAT_ID, { resolved: true })

		expect(res.status).toBe(404)
	})

	it('rejects an id that is not a UUID', async () => {
		const res = await patch('not-a-uuid', { resolved: true })

		expect(res.status).toBe(400)

		expect(setThreatResolved).not.toHaveBeenCalled()
	})
})

describe('GET /vidar/threats', () => {
	it('reads the resolved filter as a boolean', async () => {
		vi.mocked(listThreats).mockResolvedValue({ data: [], total: 0 })

		const res = await app.request('/vidar/threats?resolved=false', { headers: auth })

		expect(res.status).toBe(200)

		expect(listThreats).toHaveBeenCalledWith(false)
	})
})

describe('address validation', () => {
	it.each([
		['GET', '/vidar/check-ip?ip=not-an-ip', undefined],
		['POST', '/vidar/events', { ip: 'not-an-ip', event_type: 'login_failed', service: 'bifrost' }],
		['DELETE', '/vidar/bans/not-an-ip', undefined],
	])('rejects a bad address on %s %s', async (method, path, body) => {
		const res = await app.request(path, {
			method,
			headers: { ...auth, 'Content-Type': 'application/json' },
			body: body && JSON.stringify(body),
		})

		expect(res.status).toBe(400)
	})
})

describe('GET /vidar/check-ip', () => {
	it('answers whether the address is banned', async () => {
		vi.mocked(isIpBanned).mockResolvedValue(true)

		const res = await app.request('/vidar/check-ip?ip=203.0.113.42', { headers: auth })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ banned: true })

		expect(isIpBanned).toHaveBeenCalledWith('203.0.113.42')
	})
})

describe('POST /vidar/events', () => {
	it('stores the event', async () => {
		const event = {
			ip: '203.0.113.42',
			event_type: 'login_failed',
			details: { email: 'a@example.com' },
			service: 'bifrost',
		}

		const res = await app.request('/vidar/events', {
			method: 'POST',
			headers: { ...auth, 'Content-Type': 'application/json' },
			body: JSON.stringify(event),
		})

		expect(res.status).toBe(204)

		expect(ingestEvent).toHaveBeenCalledWith(event)
	})
})

describe('GET /vidar/bans', () => {
	it('lists the bans in force', async () => {
		vi.mocked(listActiveBans).mockResolvedValue({ data: [], total: 0 })

		const res = await app.request('/vidar/bans', { headers: auth })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ data: [], total: 0 })
	})
})

describe('DELETE /vidar/bans/:ip', () => {
	it('lifts the ban in force', async () => {
		vi.mocked(removeBan).mockResolvedValue(true)

		const res = await app.request('/vidar/bans/203.0.113.42', { method: 'DELETE', headers: auth })

		expect(res.status).toBe(204)

		expect(removeBan).toHaveBeenCalledWith('203.0.113.42')
	})

	it('answers 404 when no ban is in force', async () => {
		vi.mocked(removeBan).mockResolvedValue(false)

		const res = await app.request('/vidar/bans/203.0.113.42', { method: 'DELETE', headers: auth })

		expect(res.status).toBe(404)

		expect(removeBan).toHaveBeenCalledWith('203.0.113.42')
	})
})
