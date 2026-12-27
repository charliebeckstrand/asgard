vi.mock('../../handlers/documents.js', () => import('./documents-mock.js'))

import { addPlace } from '../../handlers/places.js'
import { listVisits, MAX_REGIONS, setVisit } from '../../handlers/visits.js'
import { documents } from './documents-mock.js'

const USER = 'user-1'

beforeEach(() => {
	documents.clear()
})

describe('visits', () => {
	it('starts empty', async () => {
		expect(await listVisits(USER)).toEqual({ states: [], countries: [] })
	})

	it('counts the regions of places as visited until the first change', async () => {
		await addPlace(USER, {
			name: 'Cafe',
			category: 'food',
			address: '1 Main St',
			state: 'Ohio',
			country: 'United States',
			latitude: 40,
			longitude: -80,
			visits: [{ visitedAt: '2026-09-27', rating: 0, photos: [] }],
		})

		expect(await listVisits(USER)).toEqual({ states: ['Ohio'], countries: ['United States'] })

		expect(await setVisit(USER, 'states', 'Maine', true)).toEqual({
			states: ['Maine', 'Ohio'],
			countries: ['United States'],
		})
	})

	it('reads a stored document as trimmed, unique, sorted names', async () => {
		documents.set(`${USER}:visits`, {
			states: [' Ohio ', 'Maine', 'Ohio', '', 7, null],
			countries: 'Georgia',
		})

		expect(await listVisits(USER)).toEqual({ states: ['Maine', 'Ohio'], countries: [] })
	})

	it('reads a stored document that is not an object as no visits', async () => {
		documents.set(`${USER}:visits`, 'broken')

		expect(await listVisits(USER)).toEqual({ states: [], countries: [] })
	})

	it('marks and unmarks a region, the same when sent twice', async () => {
		await setVisit(USER, 'countries', 'Georgia', true)

		expect(await setVisit(USER, 'countries', 'Georgia', true)).toEqual({
			states: [],
			countries: ['Georgia'],
		})

		expect(await setVisit(USER, 'countries', 'Georgia', false)).toEqual({
			states: [],
			countries: [],
		})
	})

	it(`stops at ${MAX_REGIONS} regions in a scope`, async () => {
		const states = Array.from({ length: MAX_REGIONS }, (_, i) => `State ${i}`)

		documents.set(`${USER}:visits`, { states, countries: [] })

		await expect(setVisit(USER, 'states', 'One more', true)).rejects.toMatchObject({
			status: 409,
			code: 'too-many-regions',
		})

		expect(await setVisit(USER, 'countries', 'France', true)).toMatchObject({
			countries: ['France'],
		})
	})
})
