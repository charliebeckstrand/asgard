vi.mock('../lib/db.ts')

vi.mock('../lib/documents.ts')

vi.mock('../apps/places/places.ts')

vi.mock('../apps/places/trips.ts')

vi.mock('../apps/picks/picks.ts')

vi.mock('../apps/numbers/numbers.ts')

vi.mock('../apps/vinyl/vinyl.ts')

vi.mock('../lib/storage.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../lib/storage.ts')>()),
	uploadUrl: vi.fn(),
	deleteUserPhotos: vi.fn(),
}))

import type { Queryable } from 'saga'
import spec from '../../openapi.json' with { type: 'json' }
import { createMimirApp } from '../app.ts'
import { listNumbers } from '../apps/numbers/numbers.ts'
import { listAllPicks } from '../apps/picks/picks.ts'
import { listPlaces } from '../apps/places/places.ts'
import { listTrips } from '../apps/places/trips.ts'
import { deleteVinyl, exportRecords, listFolders } from '../apps/vinyl/vinyl.ts'
import { db } from '../lib/db.ts'
import { deleteDocuments } from '../lib/documents.ts'
import { deleteUserPhotos, uploadUrl } from '../lib/storage.ts'
import { headers, member, send, USER_ID } from './client.ts'

// Each test gets a new app, so the rate limit of one user starts full in each.
let app = createMimirApp()

const noRuns = { scores: Array.from({ length: 21 }, () => 0) }

const numbers = { solo: noRuns, vsCpu: noRuns }

beforeEach(() => {
	vi.resetAllMocks()

	app = createMimirApp()
})

describe('api key', () => {
	it('rejects requests without the key', async () => {
		const res = await app.request('/api/places')

		expect(res.status).toBe(401)

		expect(listPlaces).not.toHaveBeenCalled()
	})

	it('leaves health open', async () => {
		vi.mocked(db.ping).mockResolvedValue(true)

		const res = await app.request('/api/health')

		expect(res.status).toBe(200)
	})
})

describe('forwarded user', () => {
	it('returns 401 without a user', async () => {
		const res = await app.request('/api/places', { headers: headers(null) })

		expect(res.status).toBe(401)
	})

	it('returns 401 for a user that does not parse', async () => {
		const res = await app.request('/api/places', {
			headers: { ...headers(null), 'x-mimir-user': '{not json' },
		})

		expect(res.status).toBe(401)
	})

	it("reads the user's own places, and never caches them", async () => {
		vi.mocked(listPlaces).mockResolvedValue([])

		const res = await send('GET', '/api/places')

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual([])

		expect(listPlaces).toHaveBeenCalledWith(USER_ID)

		expect(res.headers.get('cache-control')).toBe('private, no-store')
	})

	it('lets a user without roles read', async () => {
		vi.mocked(listPlaces).mockResolvedValue([])

		const res = await app.request('/api/places', {
			headers: headers({ ...member, roles: [] }),
		})

		expect(res.status).toBe(200)
	})

	it('marks errors as one user’s data too', async () => {
		const res = await app.request('/api/places', { headers: headers(null) })

		expect(res.headers.get('cache-control')).toBe('private, no-store')
	})
})

describe('account', () => {
	it("returns all of the user's data", async () => {
		vi.mocked(listPlaces).mockResolvedValue([])

		vi.mocked(listTrips).mockResolvedValue([])

		vi.mocked(listAllPicks).mockResolvedValue({ 2026: { 1: { g1: { team: 't1', line: null } } } })

		vi.mocked(listNumbers).mockResolvedValue(numbers)

		vi.mocked(listFolders).mockResolvedValue([])

		vi.mocked(exportRecords).mockResolvedValue([])

		const res = await send('GET', '/api/account')

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({
			places: { places: [], trips: [] },
			picks: { 2026: { 1: { g1: { team: 't1', line: null } } } },
			numbers,
			vinyl: { folders: [], records: [] },
		})

		expect(res.headers.get('cache-control')).toBe('private, no-store')
	})

	it("deletes all of the user's data in one transaction, whatever their roles", async () => {
		const tx = {} as Queryable

		vi.mocked(db.tx).mockImplementation((run) => run(tx))

		const user = { ...member, roles: [], is_verified: false }

		const res = await send('DELETE', '/api/account', undefined, user)

		expect(res.status).toBe(204)

		expect(deleteDocuments).toHaveBeenCalledWith(USER_ID, tx)

		expect(deleteVinyl).toHaveBeenCalledWith(USER_ID, tx)

		expect(deleteUserPhotos).toHaveBeenCalledWith(USER_ID)
	})

	it('keeps the photos when the data stays', async () => {
		vi.mocked(db.tx).mockRejectedValue(new Error('no connection'))

		expect((await send('DELETE', '/api/account')).status).toBe(500)

		expect(deleteUserPhotos).not.toHaveBeenCalled()
	})

	it('needs a user', async () => {
		const res = await send('DELETE', '/api/account', undefined, null)

		expect(res.status).toBe(401)

		expect(db.tx).not.toHaveBeenCalled()
	})
})

describe('writes', () => {
	// From the spec, so a new route joins by itself. Bifrost alone calls the account's.
	const writes = Object.entries(spec.paths).flatMap(([path, methods]) =>
		Object.keys(methods)
			.filter((method) => method !== 'get' && path !== '/api/account')
			.map((method) => [method.toUpperCase(), path.replaceAll(/\{\w+\}/g, '1')] as const),
	)

	it.each(writes)('%s %s needs the user role', async (method, path) => {
		const res = await send(method, path, {}, { ...member, roles: [] })

		expect(res.status).toBe(403)

		expect(await res.json()).toMatchObject({ code: 'role_required' })
	})

	it.each(writes)('%s %s needs a verified email', async (method, path) => {
		const res = await send(method, path, {}, { ...member, is_verified: false })

		expect(res.status).toBe(403)

		expect(await res.json()).toMatchObject({ code: 'email_unverified' })
	})
})

describe('rate limit', () => {
	// The bucket refills with the clock, so a slow run would earn back tokens mid-burst.
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] })
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it('counts each user apart', async () => {
		vi.mocked(listPlaces).mockResolvedValue([])

		const other = { ...member, id: '00000000-0000-4000-8000-000000000009' }

		const statuses: number[] = []

		for (let i = 0; i < 61; i++) {
			statuses.push((await app.request('/api/places', { headers: headers(other) })).status)
		}

		expect(statuses.slice(0, 60).every((status) => status === 200)).toBe(true)

		expect(statuses[60]).toBe(429)

		expect((await app.request('/api/places', { headers: headers() })).status).toBe(200)
	})
})

describe('OpenAPI', () => {
	// Midgard generates its client types from this file. Run `pnpm openapi` after an API change.
	it('matches the committed openapi.json', async () => {
		const res = await app.request('/api/openapi.json')

		expect(res.status).toBe(200)

		const spec = await res.json()

		await expect(`${JSON.stringify(spec, null, '\t')}\n`).toMatchFileSnapshot('../../openapi.json')
	})
})

describe('photo uploads', () => {
	function start(body: unknown) {
		return send('POST', '/api/photos/uploads', body)
	}

	it("answers with an upload key under the user's id and its upload URL", async () => {
		vi.mocked(uploadUrl).mockResolvedValue('https://bucket.test/upload')

		const res = await start({ contentType: 'image/webp', size: 1000 })

		expect(res.status).toBe(200)

		const body = (await res.json()) as { key: string; uploadUrl: string }

		expect(body.key).toMatch(new RegExp(`^uploads/${USER_ID}/[0-9a-f-]{36}\\.webp$`))

		expect(body.uploadUrl).toBe('https://bucket.test/upload')

		expect(uploadUrl).toHaveBeenCalledWith(body.key, 'image/webp', 1000)
	})

	it.each([
		[{ contentType: 'image/gif', size: 1000 }],
		[{ contentType: 'image/jpeg', size: 15 * 1024 * 1024 + 1 }],
		[{ contentType: 'image/jpeg', size: 0 }],
	])('refuses %j', async (body) => {
		const res = await start(body)

		expect(res.status).toBe(400)

		expect(uploadUrl).not.toHaveBeenCalled()
	})

	describe('a day of uploads', () => {
		beforeEach(() => {
			vi.useFakeTimers({ toFake: ['Date'] })
		})

		afterEach(() => {
			vi.useRealTimers()
		})

		it('gives each user 300 upload URLs, apart from their other requests', async () => {
			vi.mocked(uploadUrl).mockResolvedValue('https://bucket.test/upload')

			vi.mocked(listPlaces).mockResolvedValue([])

			const uploader = { ...member, id: '00000000-0000-4000-8000-000000000042' }

			const statuses: number[] = []

			for (let i = 0; i < 301; i++) {
				// Half a second apart, so the limit on all requests never runs dry.
				vi.setSystemTime(Date.now() + 500)

				const res = await app.request('/api/photos/uploads', {
					method: 'POST',
					headers: headers(uploader),
					body: JSON.stringify({ contentType: 'image/webp', size: 1000 }),
				})

				statuses.push(res.status)
			}

			expect(statuses.slice(0, 300).every((status) => status === 200)).toBe(true)

			expect(statuses[300]).toBe(429)

			const other = await app.request('/api/places', { headers: headers(uploader) })

			expect(other.status).toBe(200)
		})
	})
})
