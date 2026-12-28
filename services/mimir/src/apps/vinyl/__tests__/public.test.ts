vi.mock('../vinyl.ts')

vi.mock('../../../lib/storage.ts')

import { read, saved, USER } from '../../../__tests__/photo-keys.ts'
import { hasResizedView } from '../../../lib/storage.ts'
import {
	listPublicFolders,
	listPublicRecords,
	listPublicTracks,
	readPublicRecord,
} from '../public.ts'
import type { VinylRecord } from '../schemas.ts'
import { findOwner, listFolders, listRecords, listTracks, readRecord } from '../vinyl.ts'

const COLLECTION_ID = '00000000-0000-4000-8000-0000000000c1'

const RECORD_ID = '00000000-0000-4000-8000-0000000000a1'

const FOLDER_ID = '00000000-0000-4000-8000-0000000000f1'

const ALBUM_ID = '416bb5e5-c7d1-3977-8fd7-7c9daf6c2be6'

/** What anyone may see of `record`. */
const shown = {
	id: RECORD_ID,
	createdAt: '2026-12-27T12:00:00.000Z',
	folderId: FOLDER_ID,
	title: 'Rumours',
	artist: 'Fleetwood Mac',
	artistSort: 'Fleetwood Mac',
	artists: [{ id: 'bd13909f-1c29-4c27-a874-d4aaf27c5b1a', name: 'Fleetwood Mac' }],
	year: 1977,
	releasedOn: '1977-02',
	country: 'US',
	label: 'Warner Bros.',
	catalogNumber: 'BSK 3010',
	barcode: '075992731317',
	format: '12-inch' as const,
	discs: 1,
	color: 'Transparent red',
	pressing: 'Record Store Day 2019',
	genres: ['rock'],
	releaseId: '0a8e8d55-4b83-4f8a-9732-fbb5ded9f344',
	releaseGroupId: ALBUM_ID,
	mediaCondition: 'VG+' as const,
	sleeveCondition: 'VG' as const,
	rating: 4.5,
	cover: { kind: 'release-group' as const, id: ALBUM_ID },
}

const tracks = [{ position: 'A1', title: 'Second Hand News', seconds: 163 }]

/** A record with every field, as its owner reads it. */
const record: VinylRecord = {
	...shown,
	tracks,
	discogsId: 249504,
	purchasedOn: '2025-06-14',
	price: { amount: 18.5, currency: 'USD' },
	store: 'Jerry’s Records',
	notes: 'Plays clean',
	photos: [read('sleeve')],
}

/** What anyone gets of `record` with `cover`, from the list and by itself. */
async function covers(cover: VinylRecord['cover']) {
	vi.mocked(listRecords).mockResolvedValue([{ ...record, cover }])

	vi.mocked(readRecord).mockResolvedValue({ ...record, cover })

	return [
		(await listPublicRecords(COLLECTION_ID))[0]?.cover,
		(await readPublicRecord(COLLECTION_ID, RECORD_ID)).cover,
	]
}

beforeEach(() => {
	vi.resetAllMocks()

	vi.mocked(findOwner).mockResolvedValue(USER)
})

it('leaves out what the owner paid, where and when, their notes and their photos', async () => {
	vi.mocked(listRecords).mockResolvedValue([record])

	vi.mocked(readRecord).mockResolvedValue(record)

	expect(await listPublicRecords(COLLECTION_ID)).toEqual([shown])

	expect(await readPublicRecord(COLLECTION_ID, RECORD_ID)).toEqual({ ...shown, tracks })

	expect(findOwner).toHaveBeenCalledWith(COLLECTION_ID)

	expect(listRecords).toHaveBeenCalledWith(USER)

	expect(readRecord).toHaveBeenCalledWith(USER, RECORD_ID)
})

it('lists the folders of the owner', async () => {
	const folders = [{ id: FOLDER_ID, name: 'Rock' }]

	vi.mocked(listFolders).mockResolvedValue(folders)

	expect(await listPublicFolders(COLLECTION_ID)).toEqual(folders)

	expect(listFolders).toHaveBeenCalledWith(USER)
})

it('lists the tracks of the owner', async () => {
	const list = [{ id: RECORD_ID, tracks }]

	vi.mocked(listTracks).mockResolvedValue(list)

	expect(await listPublicTracks(COLLECTION_ID)).toEqual(list)

	expect(listTracks).toHaveBeenCalledWith(USER)
})

it('shows a cover that is a photo by its resized view, and never by the original', async () => {
	vi.mocked(hasResizedView).mockResolvedValue(true)

	const { key, url, originalUrl } = read('cover')

	const cover = { kind: 'photo' as const, key, url, originalUrl: url }

	expect(await covers({ kind: 'photo', key, url, originalUrl })).toEqual([cover, cover])

	expect(hasResizedView).toHaveBeenCalledWith(saved('cover'))
})

it('shows no cover while the original stands in for the view of its photo', async () => {
	vi.mocked(hasResizedView).mockResolvedValue(false)

	expect(await covers({ kind: 'photo', ...read('cover') })).toEqual([undefined, undefined])
})

it('answers 404 for a collection that is private or not there', async () => {
	vi.mocked(findOwner).mockResolvedValue(null)

	const refusal = { status: 404, code: 'collection-not-found' }

	await expect(listPublicRecords(COLLECTION_ID)).rejects.toMatchObject(refusal)

	await expect(listPublicFolders(COLLECTION_ID)).rejects.toMatchObject(refusal)

	await expect(listPublicTracks(COLLECTION_ID)).rejects.toMatchObject(refusal)

	await expect(readPublicRecord(COLLECTION_ID, RECORD_ID)).rejects.toMatchObject(refusal)

	expect(listRecords).not.toHaveBeenCalled()
})
