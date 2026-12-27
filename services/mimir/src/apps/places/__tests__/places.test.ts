import { stubServiceEnv } from 'vali/env'

stubServiceEnv({ MIMIR_API_KEY: 'test-mimir-api-key-that-is-at-least-32-chars' })

vi.mock('../../../lib/documents.ts', () => import('../../../__tests__/documents-mock.ts'))

vi.mock('../../../lib/storage.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../../lib/storage.ts')>()),
	...(await import('../../../__tests__/storage-mock.ts')),
}))

import { documents } from '../../../__tests__/documents-mock.ts'
import { photo, read, saved, USER } from '../../../__tests__/photo-keys.ts'
import { deletePhotos, keepPhoto } from '../../../__tests__/storage-mock.ts'
import { MAX_KEPT_PHOTOS } from '../../../lib/photos.ts'
import { addPlace, listPlaces, MAX_PLACES, removePlace, updatePlace } from '../places.ts'
import type { Place, PlaceDraft } from '../schemas.ts'

const draft: PlaceDraft = {
	name: 'Cafe',
	category: 'food',
	address: '1 Main St',
	latitude: 40,
	longitude: -80,
	visits: [{ visitedAt: '2026-09-27', rating: 4, photos: [] }],
}

/** The draft with one visit on `visitedAt`. */
function visitedOn(visitedAt: string): PlaceDraft {
	return { ...draft, visits: [{ visitedAt, rating: 4, photos: [] }] }
}

/** The draft with `photos` on its one visit. */
function withPhotos(...photos: string[]): PlaceDraft {
	return { ...draft, visits: [{ visitedAt: '2026-09-27', rating: 4, photos }] }
}

/** A place as a draft sends it back: each photo by its key. */
function asDraft(place: Place | null): PlaceDraft {
	return {
		...draft,
		visits: (place?.visits ?? []).map((visit) => ({
			...visit,
			photos: visit.photos.map((stored) => stored.key),
		})),
	}
}

beforeEach(() => {
	vi.resetAllMocks()

	documents.clear()
})

describe('places', () => {
	it('adds a place with an id and when it was added', async () => {
		const place = await addPlace(USER, draft)

		expect(place).toMatchObject({
			...draft,
			id: expect.any(String),
			visits: [{ ...draft.visits[0], id: expect.any(String) }],
		})

		expect(Date.parse(place?.createdAt ?? '')).not.toBeNaN()

		expect(await listPlaces(USER)).toEqual([place])
	})

	it('lists the newest visit first', async () => {
		await addPlace(USER, visitedOn('2026-01-01'))

		await addPlace(USER, visitedOn('2026-06-01'))

		const days = (await listPlaces(USER)).map((place) => place.visits[0]?.visitedAt)

		expect(days).toEqual(['2026-06-01', '2026-01-01'])
	})

	it('stores the visits newest first, and keeps the id of each stored visit', async () => {
		const place = await addPlace(USER, visitedOn('2026-01-01'))

		const first = place?.visits[0]

		const updated = await updatePlace(USER, place?.id ?? '', {
			...draft,
			visits: [...asDraft(place).visits, { visitedAt: '2026-06-01', rating: 5, photos: [] }],
		})

		expect(updated?.visits.map((visit) => visit.visitedAt)).toEqual(['2026-06-01', '2026-01-01'])

		expect(updated?.visits[1]).toEqual(first)

		expect(updated?.visits[0]?.id).not.toBe(first?.id)
	})

	it('keeps each user apart', async () => {
		await addPlace(USER, draft)

		expect(await listPlaces('user-2')).toEqual([])
	})

	it(`stops at ${MAX_PLACES} places`, async () => {
		documents.set(
			`${USER}:places`,
			Array.from({ length: MAX_PLACES }, () => ({})),
		)

		await expect(addPlace(USER, draft)).rejects.toMatchObject({ code: 'too-many-places' })
	})

	it('replaces a place, keeping its id and when it was added', async () => {
		const place = await addPlace(USER, draft)

		const updated = await updatePlace(USER, place?.id ?? '', {
			...draft,
			name: 'Diner',
			visits: asDraft(place).visits,
		})

		expect(updated).toEqual({ ...place, name: 'Diner' })
	})

	it('refuses to replace a place that is not there', async () => {
		await expect(updatePlace(USER, 'nope', draft)).rejects.toMatchObject({
			code: 'place-not-found',
		})

		expect(documents.has(`${USER}:places`)).toBe(false)
	})

	it('removes a place, and refuses one that is not there', async () => {
		const place = await addPlace(USER, draft)

		await removePlace(USER, place.id)

		expect(await listPlaces(USER)).toEqual([])

		await expect(removePlace(USER, place.id)).rejects.toMatchObject({ code: 'place-not-found' })
	})

	it('leaves out records it cannot read, but keeps them through writes', async () => {
		const unreadable = { id: 'old', name: 'No position' }

		documents.set(`${USER}:places`, [unreadable])

		const place = await addPlace(USER, draft)

		expect(await listPlaces(USER)).toEqual([place])

		await updatePlace(USER, place?.id ?? '', { ...draft, name: 'Diner' })

		await removePlace(USER, place?.id ?? '')

		expect(documents.get(`${USER}:places`)).toEqual([unreadable])
	})

	it('keeps each upload under its saved key, and answers with a URL for it', async () => {
		const place = await addPlace(USER, withPhotos(photo('a')))

		expect(keepPhoto).toHaveBeenCalledExactlyOnceWith(photo('a'))

		expect(place?.visits[0]?.photos).toEqual([read('a')])

		expect(documents.get(`${USER}:places`)).toEqual([
			expect.objectContaining({ visits: [expect.objectContaining({ photos: [saved('a')] })] }),
		])
	})

	it('copies nothing for photos the places already hold, by either key', async () => {
		const place = await addPlace(USER, withPhotos(photo('a'), photo('b')))

		keepPhoto.mockClear()

		const updated = await updatePlace(USER, place?.id ?? '', withPhotos(saved('a'), photo('b')))

		expect(keepPhoto).not.toHaveBeenCalled()

		expect(updated?.visits[0]?.photos.map((stored) => stored.key)).toEqual([saved('a'), saved('b')])
	})

	it('refuses an upload that is gone, and a saved photo the places no longer hold', async () => {
		keepPhoto.mockResolvedValue(false)

		const gone = withPhotos(photo('a'))

		await expect(addPlace(USER, gone)).rejects.toMatchObject({ status: 409, code: 'photo-missing' })

		const deleted = withPhotos(saved('a'))

		await expect(addPlace(USER, deleted)).rejects.toMatchObject({
			status: 409,
			code: 'photo-missing',
		})

		expect(documents.has(`${USER}:places`)).toBe(false)
	})

	it('deletes no photo when it refuses a write, since another save can hold it', async () => {
		// The corrected draft, without the missing photo, is saved while the first save still runs.
		keepPhoto.mockImplementation(async (key: string) => {
			if (key === photo('a')) return true

			await addPlace(USER, withPhotos(photo('a')))

			return false
		})

		await expect(addPlace(USER, withPhotos(photo('a'), photo('b')))).rejects.toMatchObject({
			code: 'photo-missing',
		})

		expect((await listPlaces(USER))[0]?.visits[0]?.photos).toEqual([read('a')])

		expect(deletePhotos).not.toHaveBeenCalled()
	})

	it('stops at the most photos a user keeps, each counted as often as it is held', async () => {
		const place = await addPlace(USER, withPhotos(photo('a')))

		const [stored] = documents.get(`${USER}:places`) as [{ visits: { photos: string[] }[] }]

		for (const visit of stored.visits) visit.photos = Array(MAX_KEPT_PHOTOS).fill(saved('a'))

		await expect(addPlace(USER, withPhotos(saved('a')))).rejects.toMatchObject({
			status: 409,
			code: 'too-many-photos',
		})

		await expect(addPlace(USER, draft)).resolves.toMatchObject(draft)

		expect(await updatePlace(USER, place.id, withPhotos(saved('a')))).toMatchObject({
			visits: [{ photos: [read('a')] }],
		})
	})

	it("refuses another user's photo", async () => {
		const other = 'users/00000000-0000-4000-8000-000000000002/a.jpg'

		await expect(addPlace(USER, withPhotos(other))).rejects.toMatchObject({
			status: 400,
			code: 'photo-not-yours',
		})

		expect(documents.has(`${USER}:places`)).toBe(false)
	})

	it('deletes the photos a write drops, and keeps those still in use', async () => {
		const place = await addPlace(USER, withPhotos(photo('a'), photo('b')))

		await addPlace(USER, withPhotos(photo('b')))

		await updatePlace(USER, place?.id ?? '', withPhotos())

		expect(deletePhotos).toHaveBeenCalledExactlyOnceWith([saved('a')])
	})

	it("deletes a removed place's photos", async () => {
		const place = await addPlace(USER, withPhotos(photo('a')))

		await removePlace(USER, place?.id ?? '')

		expect(deletePhotos).toHaveBeenCalledWith([saved('a')])
	})

	it('keeps the write when deleting a photo fails', async () => {
		deletePhotos.mockRejectedValue(new Error('down'))

		const place = await addPlace(USER, withPhotos(photo('a')))

		await removePlace(USER, place.id)

		expect(await listPlaces(USER)).toEqual([])
	})

	describe('trips', () => {
		const trip = {
			id: 'trip-1',
			createdAt: '2026-09-01T00:00:00.000Z',
			name: 'Pittsburgh',
			address: 'Pittsburgh, PA',
			latitude: 40,
			longitude: -80,
			startsOn: '2026-09-25',
			endsOn: '2026-09-28',
			photos: [],
		}

		const onDay = (visitedAt: string, tripId = 'trip-1'): PlaceDraft => ({
			...draft,
			visits: [{ visitedAt, rating: 4, photos: [], tripId }],
		})

		beforeEach(() => {
			documents.set(`${USER}:trips`, [trip])
		})

		it.each(['2026-09-25', '2026-09-28'])('keeps a visit on %s on the trip', async (day) => {
			const place = await addPlace(USER, onDay(day))

			expect(place?.visits[0]?.tripId).toBe('trip-1')
		})

		it.each([
			['before the trip', onDay('2026-09-24')],
			['after the trip', onDay('2026-09-29')],
			['on a trip that is not there', onDay('2026-09-26', 'trip-2')],
		])('refuses a visit %s', async (_, place) => {
			await expect(addPlace(USER, place)).rejects.toMatchObject({
				status: 400,
				code: 'visit-outside-trip',
			})
		})

		it('leaves the uploads it kept for a write it refuses', async () => {
			const outside = {
				...onDay('2026-09-24'),
				visits: [{ visitedAt: '2026-09-24', rating: 4, photos: [photo('a')], tripId: 'trip-1' }],
			}

			await expect(addPlace(USER, outside)).rejects.toMatchObject({ code: 'visit-outside-trip' })

			expect(deletePhotos).not.toHaveBeenCalled()

			expect(documents.has(`${USER}:places`)).toBe(false)
		})

		it('refuses a replaced place with a visit outside its trip', async () => {
			const place = await addPlace(USER, draft)

			await expect(updatePlace(USER, place?.id ?? '', onDay('2026-10-01'))).rejects.toMatchObject({
				code: 'visit-outside-trip',
			})
		})

		it("refuses another user's trip", async () => {
			documents.delete(`${USER}:trips`)

			documents.set('00000000-0000-4000-8000-000000000002:trips', [trip])

			await expect(addPlace(USER, onDay('2026-09-26'))).rejects.toMatchObject({
				code: 'visit-outside-trip',
			})
		})
	})
})
