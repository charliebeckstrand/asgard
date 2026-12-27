import { stubServiceEnv } from 'vali/env'

stubServiceEnv({ MIMIR_API_KEY: 'test-mimir-api-key-that-is-at-least-32-chars' })

const { mockDeletePhotos, mockKeepPhoto } = vi.hoisted(() => ({
	mockDeletePhotos: vi.fn(),
	mockKeepPhoto: vi.fn(),
}))

vi.mock('../../handlers/documents.js', () => import('./documents-mock.js'))

vi.mock('../../lib/storage.js', async (original) => ({
	...(await original<typeof import('../../lib/storage.js')>()),
	photoUrl: async (key: string) => `https://bucket.test/${key}?signed`,
	deletePhotos: mockDeletePhotos,
	keepPhoto: mockKeepPhoto,
}))

import { addPlace, listPlaces } from '../../handlers/places.js'
import {
	createTrip,
	listTrips,
	MAX_TRIPS,
	orderTrip,
	removeTrip,
	updateTrip,
} from '../../handlers/trips.js'
import { MAX_PLACE_VISITS, type PlaceDraft, type TripDraft } from '../../lib/schemas.js'
import { documents } from './documents-mock.js'
import { photo, read, saved, USER } from './photo-keys.js'

const draft: TripDraft = {
	name: 'Pittsburgh',
	address: 'Pittsburgh, PA',
	latitude: 40,
	longitude: -80,
	startsOn: '2026-09-25',
	endsOn: '2026-09-28',
	photos: [],
}

const place: PlaceDraft = {
	name: 'Cafe',
	category: 'food',
	address: '1 Main St',
	latitude: 40,
	longitude: -80,
	visits: [{ visitedAt: '2026-01-01', rating: 4, photos: [] }],
}

const visitOn = (visitedAt: string) => ({ visitedAt, rating: 5, photos: [] })

beforeEach(() => {
	documents.clear()

	mockDeletePhotos.mockReset().mockResolvedValue(undefined)

	mockKeepPhoto.mockReset().mockResolvedValue(true)
})

describe('trips', () => {
	it('adds a trip with an id and when it was added', async () => {
		const { trip, places } = await createTrip(USER, draft)

		expect(trip).toEqual({
			...draft,
			id: expect.any(String),
			createdAt: expect.any(String),
			visitOrder: [],
		})

		expect(places).toEqual([])

		expect(await listTrips(USER)).toEqual([trip])

		expect(documents.has(`${USER}:places`)).toBe(false)
	})

	it('lists a trip with no location beside one that has it', async () => {
		const { address: _address, latitude: _latitude, longitude: _longitude, ...placeless } = draft

		const { trip: located } = await createTrip(USER, draft)

		const { trip } = await createTrip(USER, { ...placeless, startsOn: '2026-09-26' })

		expect(trip).not.toHaveProperty('address')

		expect(await listTrips(USER)).toEqual([trip, located])
	})

	it('lists the newest trip first', async () => {
		await createTrip(USER, { ...draft, startsOn: '2026-01-01', endsOn: '2026-01-02' })

		await createTrip(USER, { ...draft, startsOn: '2026-06-01', endsOn: '2026-06-02' })

		const days = (await listTrips(USER)).map((trip) => trip.startsOn)

		expect(days).toEqual(['2026-06-01', '2026-01-01'])
	})

	it('answers with a URL for each photo', async () => {
		const { trip } = await createTrip(USER, { ...draft, photos: [photo('a')] })

		expect(trip.photos).toEqual([read('a')])
	})

	it(`stops at ${MAX_TRIPS} trips`, async () => {
		documents.set(
			`${USER}:trips`,
			Array.from({ length: MAX_TRIPS }, () => ({})),
		)

		await expect(createTrip(USER, draft)).rejects.toMatchObject({ code: 'too-many-trips' })
	})

	it('keeps the uploads of a trip ten at once', async () => {
		let inFlight = 0

		let most = 0

		mockKeepPhoto.mockImplementation(async () => {
			inFlight++

			most = Math.max(most, inFlight)

			await Promise.resolve()

			inFlight--

			return true
		})

		await createTrip(USER, {
			...draft,
			photos: Array.from({ length: 30 }, (_, index) => photo(`${index}`)),
		})

		expect(mockKeepPhoto).toHaveBeenCalledTimes(30)

		expect(most).toBe(10)
	})

	it("refuses another user's photo", async () => {
		const other = 'users/00000000-0000-4000-8000-000000000002/a.jpg'

		await expect(createTrip(USER, { ...draft, photos: [other] })).rejects.toMatchObject({
			status: 400,
			code: 'photo-not-yours',
		})
	})

	describe('stops', () => {
		it('adds a visit to a stored place and a new place, both on the trip', async () => {
			const stored = await addPlace(USER, place)

			const { trip, places } = await createTrip(USER, {
				...draft,
				stops: [
					{ placeId: stored?.id ?? '', visit: visitOn('2026-09-26') },
					{ place: { ...place, name: 'Diner', visits: [visitOn('2026-09-27')] } },
				],
			})

			expect(places.map((changed) => changed.name)).toEqual(['Diner', 'Cafe'])

			expect(places[1]?.visits.map((visit) => [visit.visitedAt, visit.tripId])).toEqual([
				['2026-09-26', trip.id],
				['2026-01-01', undefined],
			])

			expect(places[0]?.visits[0]?.tripId).toBe(trip.id)

			expect(await listPlaces(USER)).toHaveLength(2)
		})

		it('puts an earlier visit on the trip by its id', async () => {
			const stored = await addPlace(USER, { ...place, visits: [visitOn('2026-09-26')] })

			const visit = stored?.visits[0]

			const { trip, places } = await createTrip(USER, {
				...draft,
				stops: [{ placeId: stored?.id ?? '', visit: { ...visitOn('2026-09-26'), id: visit?.id } }],
			})

			expect(places[0]?.visits).toEqual([{ ...visit, rating: 5, tripId: trip.id }])
		})

		it('keeps the visits in the order of the stops', async () => {
			const cafe = await addPlace(USER, { ...place, visits: [visitOn('2026-09-26')] })

			const cafeVisit = cafe.visits[0]?.id ?? ''

			const { trip, places } = await createTrip(USER, {
				...draft,
				stops: [
					{ place: { ...place, name: 'Museum', visits: [visitOn('2026-09-26')] } },
					{ placeId: cafe.id, visit: { ...visitOn('2026-09-26'), id: cafeVisit } },
					{ place: { ...place, name: 'Diner', visits: [visitOn('2026-09-26')] } },
				],
			})

			const visitAt = (name: string) => places.find((added) => added.name === name)?.visits[0]?.id

			expect(trip.visitOrder).toEqual([visitAt('Museum'), cafeVisit, visitAt('Diner')])

			expect(await listTrips(USER)).toEqual([trip])
		})

		it('refuses a stop outside the trip, and writes nothing', async () => {
			await expect(
				createTrip(USER, {
					...draft,
					stops: [{ place: { ...place, visits: [visitOn('2026-09-29')] } }],
				}),
			).rejects.toMatchObject({ status: 400, code: 'visit-outside-trip' })

			expect(documents.size).toBe(0)
		})

		it(`refuses a stop that would give a place more than ${MAX_PLACE_VISITS} visits`, async () => {
			const stored = await addPlace(USER, {
				...place,
				visits: Array.from({ length: MAX_PLACE_VISITS }, () => visitOn('2026-01-01')),
			})

			await expect(
				createTrip(USER, {
					...draft,
					stops: [{ placeId: stored?.id ?? '', visit: visitOn('2026-09-26') }],
				}),
			).rejects.toMatchObject({ code: 'too-many-visits' })

			expect(await listTrips(USER)).toEqual([])
		})

		it('refuses a stop at a place that is not there', async () => {
			await expect(
				createTrip(USER, { ...draft, stops: [{ placeId: 'nope', visit: visitOn('2026-09-26') }] }),
			).rejects.toMatchObject({ code: 'stop-place-not-found' })
		})
	})

	describe('replacing', () => {
		it('keeps its id and when it was added', async () => {
			const { trip } = await createTrip(USER, draft)

			const updated = await updateTrip(USER, trip.id, { ...draft, name: 'Steel City' })

			expect(updated).toEqual({ ...trip, name: 'Steel City' })
		})

		it('refuses to replace a trip that is not there', async () => {
			await expect(updateTrip(USER, 'nope', draft)).rejects.toMatchObject({
				code: 'trip-not-found',
			})
		})

		it('refuses days that leave out one of its visits', async () => {
			const { trip } = await createTrip(USER, {
				...draft,
				stops: [{ place: { ...place, visits: [visitOn('2026-09-25')] } }],
			})

			await expect(
				updateTrip(USER, trip.id, { ...draft, startsOn: '2026-09-26' }),
			).rejects.toMatchObject({ status: 409, code: 'trip-days-exclude-visits' })

			expect(await updateTrip(USER, trip.id, { ...draft, endsOn: '2026-09-25' })).toMatchObject({
				endsOn: '2026-09-25',
			})
		})

		it('deletes the photos it drops', async () => {
			const { trip } = await createTrip(USER, { ...draft, photos: [photo('a'), photo('b')] })

			await updateTrip(USER, trip.id, { ...draft, photos: [photo('b')] })

			expect(mockDeletePhotos).toHaveBeenCalledExactlyOnceWith([saved('a')])
		})
	})

	describe('ordering', () => {
		async function tripWithTwoVisits() {
			const { trip, places } = await createTrip(USER, {
				...draft,
				stops: ['Cafe', 'Museum'].map((name) => ({
					place: { ...place, name, visits: [visitOn('2026-09-26')] },
				})),
			})

			const [cafe = '', museum = ''] = places.map((added) => added.visits[0]?.id)

			return { trip, cafe, museum }
		}

		it('keeps the visits in the order given', async () => {
			const { trip, cafe, museum } = await tripWithTwoVisits()

			const ordered = await orderTrip(USER, trip.id, [museum, cafe])

			expect(ordered).toEqual({ ...trip, visitOrder: [museum, cafe] })

			expect(await listTrips(USER)).toEqual([ordered])
		})

		it('leaves out a repeated id and an id of no visit on the trip', async () => {
			const { trip, cafe, museum } = await tripWithTwoVisits()

			const home = await addPlace(USER, place)

			const ordered = await orderTrip(USER, trip.id, [
				museum,
				home.visits[0]?.id ?? '',
				'gone',
				museum,
				cafe,
			])

			expect(ordered.visitOrder).toEqual([museum, cafe])
		})

		it('keeps the order when the trip is replaced', async () => {
			const { trip, cafe, museum } = await tripWithTwoVisits()

			await orderTrip(USER, trip.id, [museum, cafe])

			const updated = await updateTrip(USER, trip.id, { ...draft, name: 'Steel City' })

			expect(updated).toMatchObject({ name: 'Steel City', visitOrder: [museum, cafe] })
		})

		it('refuses a trip that is not there', async () => {
			await expect(orderTrip(USER, 'nope', [])).rejects.toMatchObject({ code: 'trip-not-found' })
		})
	})

	describe('removing', () => {
		it('keeps its visits without the trip, and deletes its photos', async () => {
			const { trip } = await createTrip(USER, {
				...draft,
				photos: [photo('a')],
				stops: [{ place: { ...place, visits: [visitOn('2026-09-26')] } }],
			})

			await removeTrip(USER, trip.id)

			expect(await listTrips(USER)).toEqual([])

			const [kept] = await listPlaces(USER)

			expect(kept?.visits).toHaveLength(1)

			expect(kept?.visits[0]).not.toHaveProperty('tripId')

			expect(mockDeletePhotos).toHaveBeenCalledExactlyOnceWith([saved('a')])
		})

		it('refuses a trip that is not there', async () => {
			await expect(removeTrip(USER, 'nope')).rejects.toMatchObject({ code: 'trip-not-found' })
		})
	})
})
