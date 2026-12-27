vi.mock('../places.ts')

vi.mock('../trips.ts')

vi.mock('../../../lib/storage.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../../lib/storage.ts')>()),
	uploadUrl: vi.fn(),
}))

import { send, USER_ID } from '../../../__tests__/client.ts'
import { DataError } from '../../../lib/errors.ts'
import { uploadUrl } from '../../../lib/storage.ts'
import { addPlace, listPlaces, removePlace, updatePlace } from '../places.ts'
import type { Place, PlaceDraft } from '../schemas.ts'
import { createTrip, listTrips, orderTrip, removeTrip, updateTrip } from '../trips.ts'

const draft: PlaceDraft = {
	name: 'Cafe',
	category: 'food',
	address: '1 Main St',
	latitude: 40,
	longitude: -80,
	visits: [{ visitedAt: '2026-09-27', rating: 4, photos: [] }],
}

const place: Place = {
	...draft,
	id: 'place-1',
	createdAt: '2026-09-27T12:00:00.000Z',
	visits: [{ id: 'visit-1', visitedAt: '2026-09-27', rating: 4, photos: [] }],
}

beforeEach(() => {
	vi.resetAllMocks()
})

describe('places', () => {
	it('lists your places', async () => {
		vi.mocked(listPlaces).mockResolvedValue([place])

		const res = await send('GET', '/api/places')

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual([place])

		expect(listPlaces).toHaveBeenCalledWith(USER_ID)
	})

	it('adds a place', async () => {
		vi.mocked(addPlace).mockResolvedValue(place)

		const res = await send('POST', '/api/places', { ...draft, name: '  Cafe  ' })

		expect(res.status).toBe(201)

		expect(addPlace).toHaveBeenCalledWith(USER_ID, draft)
	})

	it('names every field that is wrong', async () => {
		const res = await send('POST', '/api/places', {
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
		const res = await send('POST', '/api/places', body)

		expect(res.status).toBe(400)

		expect(((await res.json()) as { message: string }).message).toContain(field)

		expect(addPlace).not.toHaveBeenCalled()
	})

	it('takes a half-step rating and refuses any other fraction', async () => {
		const visit = (rating: number) => ({
			...draft,
			visits: [{ visitedAt: '2026-09-27', rating, photos: [] }],
		})

		vi.mocked(addPlace).mockResolvedValue(place)

		expect((await send('POST', '/api/places', visit(3.5))).status).toBe(201)

		const res = await send('POST', '/api/places', visit(3.3))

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
		vi.mocked(addPlace).mockResolvedValue(place)

		expect((await send('POST', '/api/places', { ...draft, url })).status).toBe(201)

		expect(addPlace).toHaveBeenCalledWith(USER_ID, expect.objectContaining({ url }))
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
		const res = await send('POST', '/api/places', { ...draft, url })

		expect(res.status).toBe(400)

		expect(await res.json()).toMatchObject({ message: '`url` must be a web address.' })
	})

	it('removes a place', async () => {
		const res = await send('DELETE', '/api/places/place-1')

		expect(res.status).toBe(204)

		expect(removePlace).toHaveBeenCalledWith(USER_ID, 'place-1')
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

	it('lists your trips', async () => {
		vi.mocked(listTrips).mockResolvedValue([stored])

		const res = await send('GET', '/api/places/trips')

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual([stored])

		expect(listTrips).toHaveBeenCalledWith(USER_ID)
	})

	it('adds a trip with its stops', async () => {
		vi.mocked(createTrip).mockResolvedValue({ trip: stored, places: [] })

		const stops = [{ place: draft }, { placeId: 'place-1', visit: draft.visits[0] }]

		const res = await send('POST', '/api/places/trips', { ...trip, stops })

		expect(res.status).toBe(201)

		expect(createTrip).toHaveBeenCalledWith(USER_ID, { ...trip, stops })
	})

	it('adds a trip with no location', async () => {
		const { address: _address, latitude: _latitude, longitude: _longitude, ...placeless } = trip

		const { address: _a, latitude: _b, longitude: _c, ...answer } = stored

		vi.mocked(createTrip).mockResolvedValue({ trip: answer, places: [] })

		const res = await send('POST', '/api/places/trips', placeless)

		expect(res.status).toBe(201)

		expect(await res.json()).toEqual({ trip: answer, places: [] })

		expect(createTrip).toHaveBeenCalledWith(USER_ID, placeless)
	})

	it('takes the key an upload gave, beside the key of a kept photo', async () => {
		vi.mocked(uploadUrl).mockResolvedValue('https://bucket.test/upload')

		vi.mocked(createTrip).mockResolvedValue({ trip: stored, places: [] })

		vi.mocked(updatePlace).mockResolvedValue(place)

		const upload = await send('POST', '/api/photos/uploads', {
			contentType: 'image/jpeg',
			size: 1000,
		})

		const { key } = (await upload.json()) as { key: string }

		const photos = [key, ...trip.photos]

		expect((await send('POST', '/api/places/trips', { ...trip, photos })).status).toBe(201)

		expect(createTrip).toHaveBeenCalledWith(USER_ID, { ...trip, photos })

		const visits = [{ ...draft.visits[0], photos }]

		expect((await send('PUT', '/api/places/place-1', { ...draft, visits })).status).toBe(200)

		expect(updatePlace).toHaveBeenCalledWith(USER_ID, 'place-1', { ...draft, visits })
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
		const res = await send('POST', '/api/places/trips', body)

		expect(res.status).toBe(400)

		expect(((await res.json()) as { message: string }).message).toContain(message)

		expect(createTrip).not.toHaveBeenCalled()
	})

	it('names the rule a write breaks', async () => {
		vi.mocked(updateTrip).mockRejectedValue(
			new DataError(409, 'trip-days-exclude-visits', 'The new days would leave out a visit'),
		)

		const res = await send('PUT', '/api/places/trips/trip-1', trip)

		expect(res.status).toBe(409)

		expect(await res.json()).toMatchObject({ code: 'trip-days-exclude-visits' })
	})

	it('orders the visits of a trip', async () => {
		const visitIds = ['visit-2', 'visit-1']

		vi.mocked(orderTrip).mockResolvedValue({ ...stored, visitOrder: visitIds })

		const res = await send('PUT', '/api/places/trips/trip-1/order', { visitIds })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ ...stored, visitOrder: visitIds })

		expect(orderTrip).toHaveBeenCalledWith(USER_ID, 'trip-1', visitIds)
	})

	it('refuses an order of more than 1000 visits', async () => {
		const visitIds = Array.from({ length: 1001 }, (_, index) => `visit-${index}`)

		const res = await send('PUT', '/api/places/trips/trip-1/order', { visitIds })

		expect(res.status).toBe(400)

		expect(orderTrip).not.toHaveBeenCalled()
	})

	it('removes a trip', async () => {
		const res = await send('DELETE', '/api/places/trips/trip-1')

		expect(res.status).toBe(204)

		expect(removeTrip).toHaveBeenCalledWith(USER_ID, 'trip-1')
	})
})
