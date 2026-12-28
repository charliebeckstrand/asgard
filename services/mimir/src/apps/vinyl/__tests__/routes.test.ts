vi.mock('../vinyl.ts')

vi.mock('../public.ts')

import { send, USER_ID } from '../../../__tests__/client.ts'
import {
	listPublicFolders,
	listPublicRecords,
	listPublicTracks,
	readPublicRecord,
} from '../public.ts'
import type { VinylDraft, VinylRecord } from '../schemas.ts'
import {
	addFolder,
	addRecord,
	addRecords,
	listFolders,
	listRecords,
	listSnapshots,
	listTracks,
	moveRecords,
	orderFolders,
	readCollection,
	readRecord,
	removeFolder,
	removeRecords,
	removeSnapshot,
	renameFolder,
	restoreSnapshot,
	takeSnapshot,
	updateCollection,
	updateRecord,
	updateTracks,
} from '../vinyl.ts'

const RECORD_ID = '00000000-0000-4000-8000-0000000000a1'

const COLLECTION_ID = '00000000-0000-4000-8000-0000000000c1'

const FOLDER_ID = '00000000-0000-4000-8000-0000000000f1'

const folder = { id: FOLDER_ID, name: 'Rock' }

const snapshot = {
	id: '00000000-0000-4000-8000-0000000000e1',
	createdAt: '2026-12-27T12:00:00.000Z',
	recordCount: 12,
}

const recordTracks = {
	id: RECORD_ID,
	tracks: [{ position: 'A1', title: 'Second Hand News', seconds: 163 }],
}

const recordDraft: VinylDraft = {
	title: 'Rumours',
	artist: 'Fleetwood Mac',
	genres: [],
	tracks: [],
	rating: 0,
	photos: [],
}

const record: VinylRecord = {
	...recordDraft,
	id: RECORD_ID,
	createdAt: '2026-12-27T12:00:00.000Z',
	cover: undefined,
	photos: [],
}

beforeEach(() => {
	vi.resetAllMocks()
})

describe('vinyl', () => {
	it('lists your records, and reads one', async () => {
		const { tracks: _tracks, ...summary } = record

		vi.mocked(listRecords).mockResolvedValue([summary])

		vi.mocked(readRecord).mockResolvedValue(record)

		const list = await send('GET', '/api/vinyl')

		expect(await list.json()).toEqual([summary])

		expect(listRecords).toHaveBeenCalledWith(USER_ID)

		const res = await send('GET', `/api/vinyl/${RECORD_ID}`)

		expect(await res.json()).toEqual(record)

		expect(readRecord).toHaveBeenCalledWith(USER_ID, RECORD_ID)
	})

	it('shows a public collection with no user', async () => {
		const { photos: _photos, tracks, ...shown } = record

		vi.mocked(listPublicRecords).mockResolvedValue([shown])

		vi.mocked(listPublicFolders).mockResolvedValue([folder])

		vi.mocked(listPublicTracks).mockResolvedValue([recordTracks])

		vi.mocked(readPublicRecord).mockResolvedValue({ ...shown, tracks })

		const read = async (path: string) =>
			(await send('GET', `/api/vinyl/collections/${COLLECTION_ID}${path}`, undefined, null)).json()

		expect(await read('/records')).toEqual([shown])

		expect(await read('/folders')).toEqual([folder])

		expect(await read('/tracks')).toEqual([recordTracks])

		expect(await read(`/records/${RECORD_ID}`)).toEqual({ ...shown, tracks })

		expect(listPublicRecords).toHaveBeenCalledWith(COLLECTION_ID)

		expect(listPublicFolders).toHaveBeenCalledWith(COLLECTION_ID)

		expect(listPublicTracks).toHaveBeenCalledWith(COLLECTION_ID)

		expect(readPublicRecord).toHaveBeenCalledWith(COLLECTION_ID, RECORD_ID)

		expect(listRecords).not.toHaveBeenCalled()
	})

	it('gives your collection its id, and makes it private', async () => {
		const collection = { id: COLLECTION_ID, isPublic: true }

		vi.mocked(readCollection).mockResolvedValue(collection)

		vi.mocked(updateCollection).mockResolvedValue({ ...collection, isPublic: false })

		expect(await (await send('GET', '/api/vinyl/collection')).json()).toEqual(collection)

		expect(readCollection).toHaveBeenCalledWith(USER_ID)

		const res = await send('PUT', '/api/vinyl/collection', { isPublic: false })

		expect(await res.json()).toEqual({ ...collection, isPublic: false })

		expect(updateCollection).toHaveBeenCalledWith(USER_ID, { isPublic: false })
	})

	it('adds a record with every field', async () => {
		vi.mocked(addRecord).mockResolvedValue(record)

		const full = {
			...recordDraft,
			artistSort: 'Fleetwood Mac',
			artists: [{ id: 'bd13909f-1c29-4c27-a874-d4aaf27c5b1a', name: 'Fleetwood Mac' }],
			year: 1977,
			releasedOn: '1977-02',
			country: 'US',
			label: 'Warner Bros.',
			catalogNumber: 'BSK 3010',
			barcode: '075992731317',
			format: '12-inch',
			discs: 1,
			color: 'Transparent red',
			pressing: 'Record Store Day 2019',
			genres: ['rock'],
			tracks: [{ position: 'A1', title: 'Second Hand News', seconds: 163 }],
			releaseId: '0a8e8d55-4b83-4f8a-9732-fbb5ded9f344',
			releaseGroupId: '416bb5e5-c7d1-3977-8fd7-7c9daf6c2be6',
			discogsId: 249504,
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

		expect(addRecord).toHaveBeenCalledWith(USER_ID, full)
	})

	it.each([
		['no artist', { artist: ' ' }, '`artist` is required.'],
		[
			'an artist id that is no id',
			{ artists: [{ id: 'x', name: 'Can' }] },
			'`artists.id` must be an id.',
		],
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

		expect(addRecord).not.toHaveBeenCalled()
	})

	it('imports records, and answers their ids', async () => {
		vi.mocked(addRecords).mockResolvedValue([RECORD_ID])

		const records = [{ ...recordDraft, folderId: FOLDER_ID, createdAt: '2019-03-12T08:21:33Z' }]

		const res = await send('POST', '/api/vinyl/import', { records })

		expect(res.status).toBe(201)

		expect(await res.json()).toEqual({ ids: [RECORD_ID] })

		expect(addRecords).toHaveBeenCalledWith(USER_ID, records)
	})

	it.each([
		['with no zone', '2019-03-12T08:21:33'],
		['of a day alone', '2019-03-12'],
		['that Postgres refuses', '0000-01-01T00:00:00Z'],
	])('refuses to import a record added at a time %s', async (_, createdAt) => {
		const res = await send('POST', '/api/vinyl/import', {
			records: [{ ...recordDraft, createdAt }],
		})

		expect(res.status).toBe(400)

		expect(((await res.json()) as { message: string }).message).toContain('`createdAt` must be')

		expect(addRecords).not.toHaveBeenCalled()
	})

	it('replaces a record', async () => {
		vi.mocked(updateRecord).mockResolvedValue(record)

		const res = await send('PUT', `/api/vinyl/${RECORD_ID}`, recordDraft)

		expect(res.status).toBe(200)

		expect(updateRecord).toHaveBeenCalledWith(USER_ID, RECORD_ID, recordDraft)
	})

	it('lists the tracks of your records, and replaces those of one', async () => {
		vi.mocked(listTracks).mockResolvedValue([recordTracks])

		expect(await (await send('GET', '/api/vinyl/tracks')).json()).toEqual([recordTracks])

		expect(listTracks).toHaveBeenCalledWith(USER_ID)

		const { tracks } = recordTracks

		const res = await send('PUT', `/api/vinyl/${RECORD_ID}/tracks`, { tracks })

		expect(res.status).toBe(204)

		expect(updateTracks).toHaveBeenCalledWith(USER_ID, RECORD_ID, tracks)

		const refused = await send('PUT', `/api/vinyl/${RECORD_ID}/tracks`, {})

		expect(refused.status).toBe(400)
	})

	it('moves records to a folder, or out of any', async () => {
		for (const folderId of [FOLDER_ID, null]) {
			const res = await send('POST', '/api/vinyl/move', { ids: [RECORD_ID], folderId })

			expect(res.status).toBe(204)

			expect(moveRecords).toHaveBeenLastCalledWith(USER_ID, [RECORD_ID], folderId)
		}
	})

	it('removes records', async () => {
		const res = await send('POST', '/api/vinyl/remove', { ids: [RECORD_ID] })

		expect(res.status).toBe(204)

		expect(removeRecords).toHaveBeenCalledWith(USER_ID, [RECORD_ID])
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
		vi.mocked(listFolders).mockResolvedValue([folder])

		vi.mocked(addFolder).mockResolvedValue(folder)

		vi.mocked(renameFolder).mockResolvedValue(folder)

		vi.mocked(orderFolders).mockResolvedValue([folder])

		expect(await (await send('GET', '/api/vinyl/folders')).json()).toEqual([folder])

		const added = { name: 'Rock', recordIds: [RECORD_ID] }

		expect((await send('POST', '/api/vinyl/folders', added)).status).toBe(201)

		expect(addFolder).toHaveBeenCalledWith(USER_ID, added)

		const path = `/api/vinyl/folders/${FOLDER_ID}`

		expect((await send('PUT', path, { name: ' Rock ' })).status).toBe(200)

		expect(renameFolder).toHaveBeenCalledWith(USER_ID, FOLDER_ID, 'Rock')

		expect((await send('PUT', '/api/vinyl/folders/order', { ids: [FOLDER_ID] })).status).toBe(200)

		expect(orderFolders).toHaveBeenCalledWith(USER_ID, [FOLDER_ID])

		expect((await send('DELETE', path)).status).toBe(204)

		expect(removeFolder).toHaveBeenCalledWith(USER_ID, FOLDER_ID)
	})

	it('lists, takes, restores and removes snapshots', async () => {
		vi.mocked(listSnapshots).mockResolvedValue([snapshot])

		vi.mocked(takeSnapshot).mockResolvedValue(snapshot)

		vi.mocked(restoreSnapshot).mockResolvedValue(snapshot)

		expect(await (await send('GET', '/api/vinyl/snapshots')).json()).toEqual([snapshot])

		const taken = await send('POST', '/api/vinyl/snapshots')

		expect(taken.status).toBe(201)

		expect(await taken.json()).toEqual(snapshot)

		expect(takeSnapshot).toHaveBeenCalledWith(USER_ID)

		const restored = await send('POST', `/api/vinyl/snapshots/${snapshot.id}/restore`)

		expect(await restored.json()).toEqual(snapshot)

		expect(restoreSnapshot).toHaveBeenCalledWith(USER_ID, snapshot.id)

		const removed = await send('DELETE', `/api/vinyl/snapshots/${snapshot.id}`)

		expect(removed.status).toBe(204)

		expect(removeSnapshot).toHaveBeenCalledWith(USER_ID, snapshot.id)
	})
})
