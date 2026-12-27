import { stubServiceEnv } from 'vali/env'

const API_KEY = 'test-mimir-api-key-that-is-at-least-32-chars'

stubServiceEnv({ MIMIR_API_KEY: API_KEY })

const {
	mockPing,
	mockListPlaces,
	mockAddPlace,
	mockUpdatePlace,
	mockRemovePlace,
	mockListVisits,
	mockSetVisit,
	mockDeleteDocuments,
	mockListPicks,
	mockListAllPicks,
	mockSavePicks,
	mockDeletePicks,
	mockListNumbers,
	mockReadNumbersStats,
	mockRecordNumbersResult,
	mockListTrips,
	mockCreateTrip,
	mockUpdateTrip,
	mockOrderTrip,
	mockRemoveTrip,
	mockUploadUrl,
	mockDeleteUserPhotos,
	mockVinyl,
} = vi.hoisted(() => ({
	mockPing: vi.fn(),
	mockListPlaces: vi.fn(),
	mockAddPlace: vi.fn(),
	mockUpdatePlace: vi.fn(),
	mockRemovePlace: vi.fn(),
	mockListVisits: vi.fn(),
	mockSetVisit: vi.fn(),
	mockDeleteDocuments: vi.fn(),
	mockListPicks: vi.fn(),
	mockListAllPicks: vi.fn(),
	mockSavePicks: vi.fn(),
	mockDeletePicks: vi.fn(),
	mockListNumbers: vi.fn(),
	mockReadNumbersStats: vi.fn(),
	mockRecordNumbersResult: vi.fn(),
	mockListTrips: vi.fn(),
	mockCreateTrip: vi.fn(),
	mockUpdateTrip: vi.fn(),
	mockOrderTrip: vi.fn(),
	mockRemoveTrip: vi.fn(),
	mockUploadUrl: vi.fn(),
	mockDeleteUserPhotos: vi.fn(),
	mockVinyl: {
		listRecords: vi.fn(),
		exportRecords: vi.fn(),
		readRecord: vi.fn(),
		addRecord: vi.fn(),
		updateRecord: vi.fn(),
		moveRecords: vi.fn(),
		removeRecords: vi.fn(),
		listFolders: vi.fn(),
		addFolder: vi.fn(),
		orderFolders: vi.fn(),
		renameFolder: vi.fn(),
		removeFolder: vi.fn(),
		deleteVinyl: vi.fn(),
	},
}))

vi.mock('../lib/db.js', () => ({
	db: { ping: mockPing },
}))

vi.mock('../handlers/places.js', () => ({
	MAX_PLACES: 1000,
	listPlaces: (...args: unknown[]) => mockListPlaces(...args),
	addPlace: (...args: unknown[]) => mockAddPlace(...args),
	updatePlace: (...args: unknown[]) => mockUpdatePlace(...args),
	removePlace: (...args: unknown[]) => mockRemovePlace(...args),
}))

vi.mock('../handlers/visits.js', () => ({
	MAX_REGIONS: 1000,
	listVisits: (...args: unknown[]) => mockListVisits(...args),
	setVisit: (...args: unknown[]) => mockSetVisit(...args),
}))

vi.mock('../handlers/predictions.js', () => ({
	listPicks: (...args: unknown[]) => mockListPicks(...args),
	listAllPicks: (...args: unknown[]) => mockListAllPicks(...args),
	savePicks: (...args: unknown[]) => mockSavePicks(...args),
	deletePicks: (...args: unknown[]) => mockDeletePicks(...args),
}))

vi.mock('../handlers/numbers.js', () => ({
	listNumbers: (...args: unknown[]) => mockListNumbers(...args),
	readNumbersStats: (...args: unknown[]) => mockReadNumbersStats(...args),
	recordNumbersResult: (...args: unknown[]) => mockRecordNumbersResult(...args),
}))

vi.mock('../handlers/trips.js', () => ({
	MAX_TRIPS: 1000,
	listTrips: (...args: unknown[]) => mockListTrips(...args),
	createTrip: (...args: unknown[]) => mockCreateTrip(...args),
	updateTrip: (...args: unknown[]) => mockUpdateTrip(...args),
	orderTrip: (...args: unknown[]) => mockOrderTrip(...args),
	removeTrip: (...args: unknown[]) => mockRemoveTrip(...args),
}))

vi.mock('../handlers/vinyl.js', () => mockVinyl)

vi.mock('../lib/storage.js', async (original) => ({
	...(await original<typeof import('../lib/storage.js')>()),
	uploadUrl: (...args: unknown[]) => mockUploadUrl(...args),
	deleteUserPhotos: (...args: unknown[]) => mockDeleteUserPhotos(...args),
}))

vi.mock('../handlers/documents.js', () => ({
	deleteDocuments: (...args: unknown[]) => mockDeleteDocuments(...args),
}))

import { createMimirApp } from '../app.js'
import { DataError } from '../lib/errors.js'

// Each test gets a new app, so the rate limit of one user starts full in each.
let app = createMimirApp()

const USER_ID = '00000000-0000-4000-8000-000000000001'

const member = { id: USER_ID, roles: ['user'], is_verified: true }

function headers(user: object | null = member) {
	return {
		Authorization: `Bearer ${API_KEY}`,
		'Content-Type': 'application/json',
		...(user ? { 'x-mimir-user': JSON.stringify(user) } : {}),
	}
}

const draft = {
	name: 'Cafe',
	category: 'food',
	address: '1 Main St',
	latitude: 40,
	longitude: -80,
	visits: [{ visitedAt: '2026-09-27', rating: 4, photos: [] }],
}

const noRuns = { scores: Array.from({ length: 21 }, () => 0) }

const numbers = {
	solo: { scores: noRuns.scores.map((count, score) => (score === 12 ? 1 : count)) },
	vsCpu: noRuns,
}

const place = {
	...draft,
	id: 'place-1',
	createdAt: '2026-09-27T12:00:00.000Z',
	visits: [{ ...draft.visits[0], id: 'visit-1' }],
}

const RECORD_ID = '00000000-0000-4000-8000-0000000000a1'

const FOLDER_ID = '00000000-0000-4000-8000-0000000000f1'

const folder = { id: FOLDER_ID, name: 'Rock' }

const recordDraft = {
	title: 'Rumours',
	artist: 'Fleetwood Mac',
	genres: [],
	tracks: [],
	rating: 0,
	photos: [],
}

const record = { ...recordDraft, id: RECORD_ID, createdAt: '2026-12-27T12:00:00.000Z' }

function post(body: unknown, user: object | null = member) {
	return app.request('/api/places', {
		method: 'POST',
		headers: headers(user),
		body: JSON.stringify(body),
	})
}

beforeEach(() => {
	vi.resetAllMocks()

	app = createMimirApp()
})

describe('api key', () => {
	it('rejects requests without the key', async () => {
		const res = await app.request('/api/places')

		expect(res.status).toBe(401)

		expect(mockListPlaces).not.toHaveBeenCalled()
	})

	it('leaves health open', async () => {
		mockPing.mockResolvedValue(true)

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
		mockListPlaces.mockResolvedValue([place])

		const res = await app.request('/api/places', { headers: headers() })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual([place])

		expect(mockListPlaces).toHaveBeenCalledWith(USER_ID)

		expect(res.headers.get('cache-control')).toBe('private, no-store')
	})

	it('lets a user without roles read', async () => {
		mockListPlaces.mockResolvedValue([])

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
		mockListPlaces.mockResolvedValue([place])

		mockListVisits.mockResolvedValue({ states: ['Ohio'], countries: [] })

		mockListAllPicks.mockResolvedValue({ 2026: { 1: { g1: { team: 't1', line: null } } } })

		mockListTrips.mockResolvedValue([])

		mockListNumbers.mockResolvedValue(numbers)

		mockVinyl.listFolders.mockResolvedValue([folder])

		mockVinyl.exportRecords.mockResolvedValue([record])

		const res = await app.request('/api/account', { headers: headers() })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({
			places: [place],
			visits: { states: ['Ohio'], countries: [] },
			trips: [],
			predictions: { 2026: { 1: { g1: { team: 't1', line: null } } } },
			numbers,
			vinyl: { folders: [folder], records: [record] },
		})

		expect(res.headers.get('cache-control')).toBe('private, no-store')
	})

	it("deletes all of the user's data, whatever their roles", async () => {
		const res = await app.request('/api/account', {
			method: 'DELETE',
			headers: headers({ ...member, roles: [], is_verified: false }),
		})

		expect(res.status).toBe(204)

		expect(mockDeleteDocuments).toHaveBeenCalledWith(USER_ID)

		expect(mockVinyl.deleteVinyl).toHaveBeenCalledWith(USER_ID)

		expect(mockDeleteUserPhotos).toHaveBeenCalledWith(USER_ID)
	})

	it('needs a user', async () => {
		const res = await app.request('/api/account', { method: 'DELETE', headers: headers(null) })

		expect(res.status).toBe(401)

		expect(mockDeleteDocuments).not.toHaveBeenCalled()
	})
})

describe('writes', () => {
	it.each([
		['POST', '/api/places'],
		['PUT', '/api/places/place-1'],
		['DELETE', '/api/places/place-1'],
		['PUT', '/api/visits/states/Ohio'],
		['POST', '/api/trips'],
		['PUT', '/api/trips/trip-1'],
		['PUT', '/api/trips/trip-1/order'],
		['DELETE', '/api/trips/trip-1'],
		['POST', '/api/photos/uploads'],
		['PUT', '/api/predictions/2026/5'],
		['DELETE', '/api/predictions/2026/5'],
		['POST', '/api/games/numbers/results'],
		['POST', '/api/vinyl'],
		['PUT', `/api/vinyl/${RECORD_ID}`],
		['POST', '/api/vinyl/move'],
		['POST', '/api/vinyl/remove'],
		['POST', '/api/vinyl/folders'],
		['PUT', '/api/vinyl/folders/order'],
		['PUT', `/api/vinyl/folders/${FOLDER_ID}`],
		['DELETE', `/api/vinyl/folders/${FOLDER_ID}`],
	])('%s %s needs the user role', async (method, path) => {
		const res = await app.request(path, {
			method,
			headers: headers({ ...member, roles: [] }),
			body: method === 'DELETE' ? undefined : '{}',
		})

		expect(res.status).toBe(403)

		expect(await res.json()).toMatchObject({ code: 'role_required' })
	})

	it('needs a verified email', async () => {
		const res = await post(draft, { ...member, is_verified: false })

		expect(res.status).toBe(403)

		expect(await res.json()).toMatchObject({ code: 'email_unverified' })

		expect(mockAddPlace).not.toHaveBeenCalled()
	})

	it('adds a place', async () => {
		mockAddPlace.mockResolvedValue(place)

		const res = await post({ ...draft, name: '  Cafe  ' })

		expect(res.status).toBe(201)

		expect(mockAddPlace).toHaveBeenCalledWith(USER_ID, draft)
	})

	it('names every field that is wrong', async () => {
		const res = await post({
			...draft,
			name: ' ',
			latitude: 91,
			visits: [{ visitedAt: '2026-02-31', rating: 4, photos: [] }],
		})

		expect(res.status).toBe(400)

		const { message } = (await res.json()) as { message: string }

		expect(message).toContain('`name` is required.')

		expect(message).toContain('`latitude` must be a number between -90 and 90.')

		expect(message).toContain('`visitedAt` must be a YYYY-MM-DD day.')
	})

	it.each([
		['a NUL', { ...draft, name: 'Cafe\0' }, '`name`'],
		['half an emoji', { ...draft, city: '\ud83c' }, '`city`'],
		['half an emoji in a website', { ...draft, url: 'https://katzs.com/\ud83c' }, '`url`'],
	])('refuses text with %s, which Postgres can’t store', async (_, body, field) => {
		const res = await post(body)

		expect(res.status).toBe(400)

		expect(((await res.json()) as { message: string }).message).toContain(field)

		expect(mockAddPlace).not.toHaveBeenCalled()
	})

	it('takes a half-step rating and refuses any other fraction', async () => {
		const visit = (rating: number) => ({
			...draft,
			visits: [{ visitedAt: '2026-09-27', rating, photos: [] }],
		})

		mockAddPlace.mockResolvedValue(place)

		expect((await post(visit(3.5))).status).toBe(201)

		const res = await post(visit(3.3))

		expect(res.status).toBe(400)

		expect(await res.json()).toMatchObject({
			message: '`rating` must be a half step from 0 to 5.',
		})
	})

	it.each([
		'katzs.com',
		'www.katzs.com:8080/menu?day=1',
		'münchen.de',
		'https://katzs.com',
		'http://localhost:3000',
	])('keeps the website %s as the user typed it', async (url) => {
		mockAddPlace.mockResolvedValue(place)

		expect((await post({ ...draft, url })).status).toBe(201)

		expect(mockAddPlace).toHaveBeenCalledWith(USER_ID, expect.objectContaining({ url }))
	})

	it.each([
		'javascript:alert(1)',
		'data:text/html,katzs.com',
		'ftp://katzs.com',
		'mailto:me@katzs.com',
		'me@katzs.com',
		'katzs',
		'https://',
	])('refuses %s as a website', async (url) => {
		const res = await post({ ...draft, url })

		expect(res.status).toBe(400)

		expect(await res.json()).toMatchObject({ message: '`url` must be a web address.' })
	})

	it('removes a place', async () => {
		const res = await app.request('/api/places/place-1', {
			method: 'DELETE',
			headers: headers(),
		})

		expect(res.status).toBe(204)

		expect(mockRemovePlace).toHaveBeenCalledWith(USER_ID, 'place-1')
	})

	it("lists the user's visited regions", async () => {
		mockListVisits.mockResolvedValue({ states: ['Ohio'], countries: ['Canada'] })

		const res = await app.request('/api/visits', { headers: headers() })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ states: ['Ohio'], countries: ['Canada'] })

		expect(mockListVisits).toHaveBeenCalledWith(USER_ID)
	})

	it('marks a region visited', async () => {
		mockSetVisit.mockResolvedValue({ states: ['New York'], countries: [] })

		const res = await app.request('/api/visits/states/New%20York', {
			method: 'PUT',
			headers: headers(),
			body: JSON.stringify({ visited: true }),
		})

		expect(res.status).toBe(200)

		expect(mockSetVisit).toHaveBeenCalledWith(USER_ID, 'states', 'New York', true)
	})

	it('refuses an unknown scope', async () => {
		const res = await app.request('/api/visits/cities/Paris', {
			method: 'PUT',
			headers: headers(),
			body: JSON.stringify({ visited: true }),
		})

		expect(res.status).toBe(400)

		expect(mockSetVisit).not.toHaveBeenCalled()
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
		mockListPlaces.mockResolvedValue([])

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

describe('predictions', () => {
	it('lists the picks of a season', async () => {
		mockListPicks.mockResolvedValue({ 5: { g1: { team: 't1', line: null } } })

		const res = await app.request('/api/predictions/2026', { headers: headers() })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ 5: { g1: { team: 't1', line: null } } })

		expect(mockListPicks).toHaveBeenCalledWith(USER_ID, 2026)
	})

	it('saves the picks of a week', async () => {
		mockSavePicks.mockImplementation(async (_user, _season, _week, picks) => picks)

		const res = await app.request('/api/predictions/2026/5', {
			method: 'PUT',
			headers: headers(),
			body: JSON.stringify({ picks: { g1: { team: 't1', line: -3.5 } } }),
		})

		expect(res.status).toBe(200)

		expect(mockSavePicks).toHaveBeenCalledWith(USER_ID, 2026, 5, {
			g1: { team: 't1', line: -3.5 },
		})
	})

	it('deletes the picks of a week', async () => {
		const res = await app.request('/api/predictions/2026/5', {
			method: 'DELETE',
			headers: headers(),
		})

		expect(res.status).toBe(204)

		expect(mockDeletePicks).toHaveBeenCalledWith(USER_ID, 2026, 5)
	})

	it.each([
		['/api/predictions/1999/5', { g1: { team: 't1', line: null } }],
		['/api/predictions/2026/0', { g1: { team: 't1', line: null } }],
		['/api/predictions/2026/5', { g1: { team: '<script>', line: null } }],
		['/api/predictions/2026/5', { g1: 't1' }],
		['/api/predictions/2026/5', { g1: { team: 't1', line: 99 } }],
		['/api/predictions/2026/5', { g1: { team: 't1' } }],
	])('refuses PUT %s with %j', async (path, picks) => {
		const res = await app.request(path, {
			method: 'PUT',
			headers: headers(),
			body: JSON.stringify({ picks }),
		})

		expect(res.status).toBe(400)

		expect(mockSavePicks).not.toHaveBeenCalled()
	})
})

describe('numbers', () => {
	const noStats = {
		played: 0,
		wins: 0,
		best: null,
		average: null,
		scores: noRuns.scores,
		winRate: null,
	}

	const stats = { solo: { ...noStats, played: 1, best: 12, average: 12 }, vsCpu: noStats }

	const result = { seed: 'k3x9q2', score: 12, mode: 'solo' }

	// An app from before the stats dropped the daily streaks sends `today`.
	it.each(['', '?today=20261116'])('reads your stats with %j', async (query) => {
		mockReadNumbersStats.mockResolvedValue(stats)

		const res = await app.request(`/api/games/numbers/stats${query}`, { headers: headers() })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual(stats)

		expect(mockReadNumbersStats).toHaveBeenCalledWith(USER_ID)
	})

	it('counts a run and answers the new stats', async () => {
		mockRecordNumbersResult.mockResolvedValue(stats)

		const res = await app.request('/api/games/numbers/results', {
			method: 'POST',
			headers: headers(),
			body: JSON.stringify(result),
		})

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual(stats)

		expect(mockRecordNumbersResult).toHaveBeenCalledWith(USER_ID, result)
	})

	// An app from before the leaderboards went sends the reader's date, which Mimir drops.
	it('counts a run that comes with `today`, and leaves it out', async () => {
		mockRecordNumbersResult.mockResolvedValue(stats)

		const res = await app.request('/api/games/numbers/results', {
			method: 'POST',
			headers: headers(),
			body: JSON.stringify({ ...result, today: '20261116' }),
		})

		expect(res.status).toBe(200)

		expect(mockRecordNumbersResult).toHaveBeenCalledWith(USER_ID, result)
	})

	it.each([
		{ score: 21 },
		{ score: 4.5 },
		{ mode: 'group' },
		{ seed: 'K3X9Q2' },
		{ beatCpu: 'yes' },
	])('refuses a result with %j', async (change) => {
		const res = await app.request('/api/games/numbers/results', {
			method: 'POST',
			headers: headers(),
			body: JSON.stringify({ ...result, ...change }),
		})

		expect(res.status).toBe(400)

		expect(mockRecordNumbersResult).not.toHaveBeenCalled()
	})
})

describe('trips', () => {
	const trip = {
		name: 'Pittsburgh',
		address: 'Pittsburgh, PA',
		latitude: 40,
		longitude: -80,
		startsOn: '2026-09-25',
		endsOn: '2026-09-28',
		photos: [`users/${USER_ID}/00000000-0000-4000-8000-00000000000a/original.jpg`],
	}

	const stored = { ...trip, id: 'trip-1', createdAt: '2026-09-27T12:00:00.000Z', photos: [] }

	function send(method: string, path: string, body: unknown) {
		return app.request(path, { method, headers: headers(), body: JSON.stringify(body) })
	}

	it('lists your trips', async () => {
		mockListTrips.mockResolvedValue([stored])

		const res = await app.request('/api/trips', { headers: headers() })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual([stored])

		expect(mockListTrips).toHaveBeenCalledWith(USER_ID)
	})

	it('adds a trip with its stops', async () => {
		mockCreateTrip.mockResolvedValue({ trip: stored, places: [] })

		const stops = [{ place: draft }, { placeId: 'place-1', visit: draft.visits[0] }]

		const res = await send('POST', '/api/trips', { ...trip, stops })

		expect(res.status).toBe(201)

		expect(mockCreateTrip).toHaveBeenCalledWith(USER_ID, { ...trip, stops })
	})

	it('adds a trip with no location', async () => {
		const { address: _address, latitude: _latitude, longitude: _longitude, ...placeless } = trip

		const { address: _a, latitude: _b, longitude: _c, ...answer } = stored

		mockCreateTrip.mockResolvedValue({ trip: answer, places: [] })

		const res = await send('POST', '/api/trips', placeless)

		expect(res.status).toBe(201)

		expect(await res.json()).toEqual({ trip: answer, places: [] })

		expect(mockCreateTrip).toHaveBeenCalledWith(USER_ID, placeless)
	})

	it('takes the key an upload gave, beside the key of a kept photo', async () => {
		mockUploadUrl.mockResolvedValue('https://bucket.test/upload')

		mockCreateTrip.mockResolvedValue({ trip: stored, places: [] })

		mockUpdatePlace.mockResolvedValue(place)

		const upload = await app.request('/api/photos/uploads', {
			method: 'POST',
			headers: headers(),
			body: JSON.stringify({ contentType: 'image/jpeg', size: 1000 }),
		})

		const { key } = (await upload.json()) as { key: string }

		const photos = [key, ...trip.photos]

		expect((await send('POST', '/api/trips', { ...trip, photos })).status).toBe(201)

		expect(mockCreateTrip).toHaveBeenCalledWith(USER_ID, { ...trip, photos })

		const visits = [{ ...draft.visits[0], photos }]

		expect((await send('PUT', '/api/places/place-1', { ...draft, visits })).status).toBe(200)

		expect(mockUpdatePlace).toHaveBeenCalledWith(USER_ID, 'place-1', { ...draft, visits })
	})

	it.each([
		['ends before it starts', { ...trip, endsOn: '2026-09-24' }, '`endsOn` must be on or after'],
		['has an address and no position', { ...trip, latitude: undefined }, 'go together'],
		['has a photo address', { ...trip, photos: ['https://example.com/a.jpg'] }, 'A photo must be'],
		[
			'has a new place with two visits',
			{ ...trip, stops: [{ place: { ...draft, visits: [...draft.visits, ...draft.visits] } }] },
			'A new place on a trip has one visit.',
		],
	])('refuses a trip that %s', async (_, body, message) => {
		const res = await send('POST', '/api/trips', body)

		expect(res.status).toBe(400)

		expect(((await res.json()) as { message: string }).message).toContain(message)

		expect(mockCreateTrip).not.toHaveBeenCalled()
	})

	it('names the rule a write breaks', async () => {
		mockUpdateTrip.mockRejectedValue(
			new DataError('trip-days-exclude-visits', 'The new days would leave out a visit'),
		)

		const res = await send('PUT', '/api/trips/trip-1', trip)

		expect(res.status).toBe(409)

		expect(await res.json()).toMatchObject({ code: 'trip-days-exclude-visits' })
	})

	it('orders the visits of a trip', async () => {
		const visitIds = ['visit-2', 'visit-1']

		mockOrderTrip.mockResolvedValue({ ...stored, visitOrder: visitIds })

		const res = await send('PUT', '/api/trips/trip-1/order', { visitIds })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ ...stored, visitOrder: visitIds })

		expect(mockOrderTrip).toHaveBeenCalledWith(USER_ID, 'trip-1', visitIds)
	})

	it('refuses an order of more than 1000 visits', async () => {
		const visitIds = Array.from({ length: 1001 }, (_, index) => `visit-${index}`)

		const res = await send('PUT', '/api/trips/trip-1/order', { visitIds })

		expect(res.status).toBe(400)

		expect(mockOrderTrip).not.toHaveBeenCalled()
	})

	it('removes a trip', async () => {
		const res = await app.request('/api/trips/trip-1', { method: 'DELETE', headers: headers() })

		expect(res.status).toBe(204)

		expect(mockRemoveTrip).toHaveBeenCalledWith(USER_ID, 'trip-1')
	})
})

describe('vinyl', () => {
	function send(method: string, path: string, body?: unknown) {
		return app.request(path, {
			method,
			headers: headers(),
			body: body === undefined ? undefined : JSON.stringify(body),
		})
	}

	it('lists your records, and reads one', async () => {
		const { tracks: _tracks, ...summary } = record

		mockVinyl.listRecords.mockResolvedValue([summary])

		mockVinyl.readRecord.mockResolvedValue(record)

		const list = await send('GET', '/api/vinyl')

		expect(await list.json()).toEqual([summary])

		expect(mockVinyl.listRecords).toHaveBeenCalledWith(USER_ID)

		const res = await send('GET', `/api/vinyl/${RECORD_ID}`)

		expect(await res.json()).toEqual(record)

		expect(mockVinyl.readRecord).toHaveBeenCalledWith(USER_ID, RECORD_ID)
	})

	it('adds a record with every field', async () => {
		mockVinyl.addRecord.mockResolvedValue(record)

		const full = {
			...recordDraft,
			artistSort: 'Fleetwood Mac',
			year: 1977,
			releasedOn: '1977-02',
			country: 'US',
			label: 'Warner Bros.',
			catalogNumber: 'BSK 3010',
			barcode: '075992731317',
			format: '12-inch',
			discs: 1,
			genres: ['rock'],
			tracks: [{ position: 'A1', title: 'Second Hand News', seconds: 163 }],
			releaseId: '0a8e8d55-4b83-4f8a-9732-fbb5ded9f344',
			releaseGroupId: '416bb5e5-c7d1-3977-8fd7-7c9daf6c2be6',
			mediaCondition: 'VG+',
			sleeveCondition: 'VG',
			purchasedOn: '2025-06-14',
			price: { amount: 18.5, currency: 'USD' },
			store: 'Jerry’s Records',
			rating: 4.5,
			notes: 'Plays clean',
			cover: { kind: 'release-group', id: '416bb5e5-c7d1-3977-8fd7-7c9daf6c2be6' },
			photos: [`uploads/${USER_ID}/00000000-0000-4000-8000-00000000000a.jpg`],
			folderId: FOLDER_ID,
		}

		const res = await send('POST', '/api/vinyl', full)

		expect(res.status).toBe(201)

		expect(mockVinyl.addRecord).toHaveBeenCalledWith(USER_ID, full)
	})

	it.each([
		['no artist', { artist: ' ' }, '`artist` is required.'],
		['a year as text', { year: '1977' }, '`year` must be a whole number'],
		['a date with a time', { releasedOn: '1977-02-04T00:00' }, '`releasedOn` must be a year'],
		['a grade off the scale', { mediaCondition: 'A' }, 'A condition must be'],
		['a price with no currency', { price: { amount: 18 } }, '`currency` must be an ISO 4217 code.'],
		['a cover by its address', { cover: { kind: 'url', url: 'https://a.co/b.jpg' } }, '`cover`'],
		['a cover key that is no photo', { cover: { kind: 'photo', key: '../b' } }, 'A photo must be'],
		['a folder that is no id', { folderId: 'rock' }, '`folderId` must be an id.'],
	])('refuses a record with %s', async (_, change, message) => {
		const res = await send('POST', '/api/vinyl', { ...recordDraft, ...change })

		expect(res.status).toBe(400)

		expect(((await res.json()) as { message: string }).message).toContain(message)

		expect(mockVinyl.addRecord).not.toHaveBeenCalled()
	})

	it('replaces a record', async () => {
		mockVinyl.updateRecord.mockResolvedValue(record)

		const res = await send('PUT', `/api/vinyl/${RECORD_ID}`, recordDraft)

		expect(res.status).toBe(200)

		expect(mockVinyl.updateRecord).toHaveBeenCalledWith(USER_ID, RECORD_ID, recordDraft)
	})

	it('moves records to a folder, or out of any', async () => {
		for (const folderId of [FOLDER_ID, null]) {
			const res = await send('POST', '/api/vinyl/move', { ids: [RECORD_ID], folderId })

			expect(res.status).toBe(204)

			expect(mockVinyl.moveRecords).toHaveBeenLastCalledWith(USER_ID, [RECORD_ID], folderId)
		}
	})

	it('removes records', async () => {
		const res = await send('POST', '/api/vinyl/remove', { ids: [RECORD_ID] })

		expect(res.status).toBe(204)

		expect(mockVinyl.removeRecords).toHaveBeenCalledWith(USER_ID, [RECORD_ID])
	})

	it('takes a whole collection in one change', async () => {
		const ids = Array.from(
			{ length: 5000 },
			(_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
		)

		expect((await send('POST', '/api/vinyl/move', { ids, folderId: FOLDER_ID })).status).toBe(204)

		expect((await send('POST', '/api/vinyl/remove', { ids: [...ids, RECORD_ID] })).status).toBe(400)
	})

	it('lists, adds, renames, orders and removes folders', async () => {
		mockVinyl.listFolders.mockResolvedValue([folder])

		mockVinyl.addFolder.mockResolvedValue(folder)

		mockVinyl.renameFolder.mockResolvedValue(folder)

		mockVinyl.orderFolders.mockResolvedValue([folder])

		expect(await (await send('GET', '/api/vinyl/folders')).json()).toEqual([folder])

		const added = { name: 'Rock', recordIds: [RECORD_ID] }

		expect((await send('POST', '/api/vinyl/folders', added)).status).toBe(201)

		expect(mockVinyl.addFolder).toHaveBeenCalledWith(USER_ID, added)

		const path = `/api/vinyl/folders/${FOLDER_ID}`

		expect((await send('PUT', path, { name: ' Rock ' })).status).toBe(200)

		expect(mockVinyl.renameFolder).toHaveBeenCalledWith(USER_ID, FOLDER_ID, 'Rock')

		expect((await send('PUT', '/api/vinyl/folders/order', { ids: [FOLDER_ID] })).status).toBe(200)

		expect(mockVinyl.orderFolders).toHaveBeenCalledWith(USER_ID, [FOLDER_ID])

		expect((await send('DELETE', path)).status).toBe(204)

		expect(mockVinyl.removeFolder).toHaveBeenCalledWith(USER_ID, FOLDER_ID)
	})
})

describe('photo uploads', () => {
	function start(body: unknown) {
		return app.request('/api/photos/uploads', {
			method: 'POST',
			headers: headers(),
			body: JSON.stringify(body),
		})
	}

	it("answers with an upload key under the user's id and its upload URL", async () => {
		mockUploadUrl.mockResolvedValue('https://bucket.test/upload')

		const res = await start({ contentType: 'image/webp', size: 1000 })

		expect(res.status).toBe(200)

		const { key, uploadUrl } = (await res.json()) as { key: string; uploadUrl: string }

		expect(key).toMatch(new RegExp(`^uploads/${USER_ID}/[0-9a-f-]{36}\\.webp$`))

		expect(uploadUrl).toBe('https://bucket.test/upload')

		expect(mockUploadUrl).toHaveBeenCalledWith(key, 'image/webp', 1000)
	})

	it.each([
		[{ contentType: 'image/gif', size: 1000 }],
		[{ contentType: 'image/jpeg', size: 15 * 1024 * 1024 + 1 }],
		[{ contentType: 'image/jpeg', size: 0 }],
	])('refuses %j', async (body) => {
		const res = await start(body)

		expect(res.status).toBe(400)

		expect(mockUploadUrl).not.toHaveBeenCalled()
	})

	describe('a day of uploads', () => {
		beforeEach(() => {
			vi.useFakeTimers({ toFake: ['Date'] })
		})

		afterEach(() => {
			vi.useRealTimers()
		})

		it('gives each user 300 upload URLs, apart from their other requests', async () => {
			mockUploadUrl.mockResolvedValue('https://bucket.test/upload')
			mockListPlaces.mockResolvedValue([])

			mockListPlaces.mockResolvedValue([])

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
