vi.mock('../../../lib/storage.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../../lib/storage.ts')>()),
	...(await import('../../../__tests__/storage-mock.ts')),
}))

import { sql } from 'saga'
import { dockerAvailable } from 'vali/containers'
import { photo, read, saved, USER } from '../../../__tests__/photo-keys.ts'
import { deletePhotos, keepPhoto } from '../../../__tests__/storage-mock.ts'
import { setupTestDb } from '../../../__tests__/test-db.ts'
import { db } from '../../../lib/db.ts'
import { MAX_FOLDERS, MAX_RECORDS, MAX_SNAPSHOTS, type VinylDraft } from '../schemas.ts'
import {
	addFolder,
	addRecord,
	addRecords,
	deleteVinyl,
	exportRecords,
	findOwner,
	listFolders,
	listRecords,
	listSnapshots,
	listTracks,
	MAX_VINYL_BYTES,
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

const OTHER_USER = '00000000-0000-4000-8000-000000000002'

const NOWHERE = '00000000-0000-4000-8000-00000000dead'

const draft: VinylDraft = {
	title: 'Rumours',
	artist: 'Fleetwood Mac',
	year: 1977,
	genres: ['rock'],
	tracks: [{ position: 'A1', title: 'Second Hand News', seconds: 163 }],
	rating: 0,
	photos: [],
}

const { tracks: _tracks, ...summary } = draft

setupTestDb()

/** The title and the folder of each record, newest added first. */
async function shelves() {
	return (await listRecords(USER)).map(({ title, folderId }) => ({ title, folderId }))
}

describe.skipIf(!dockerAvailable)('vinyl', () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	describe('records', () => {
		it('adds a record, and lists it without its tracks', async () => {
			const record = await addRecord(USER, draft)

			expect(record).toEqual({
				...draft,
				id: expect.any(String),
				createdAt: expect.any(String),
			})

			expect(await listRecords(USER)).toEqual([
				{ ...summary, id: record.id, createdAt: record.createdAt },
			])

			expect(await readRecord(USER, record.id)).toEqual(record)

			expect(await exportRecords(USER)).toEqual([record])
		})

		it('lists the newest added first', async () => {
			await addRecord(USER, draft)

			await addRecord(USER, { ...draft, title: 'Tusk' })

			expect((await listRecords(USER)).map((record) => record.title)).toEqual(['Tusk', 'Rumours'])
		})

		it('keeps each user apart', async () => {
			const { id } = await addRecord(USER, draft)

			expect(await listRecords(OTHER_USER)).toEqual([])

			await expect(readRecord(OTHER_USER, id)).rejects.toMatchObject({ code: 'record-not-found' })

			await expect(updateRecord(OTHER_USER, id, draft)).rejects.toMatchObject({
				code: 'record-not-found',
			})

			await removeRecords(OTHER_USER, [id])

			expect(await listRecords(USER)).toHaveLength(1)
		})

		it('replaces a record, keeping its id, its folder and when it was added', async () => {
			const folder = await addFolder(USER, { name: 'Seventies' })

			const record = await addRecord(USER, { ...draft, folderId: folder.id })

			const updated = await updateRecord(USER, record.id, { ...draft, rating: 4.5 })

			expect(updated).toEqual({ ...record, rating: 4.5 })

			expect(await readRecord(USER, record.id)).toEqual(updated)
		})

		it('lists the tracks of each record that keeps any', async () => {
			const rumours = await addRecord(USER, draft)

			await addRecord(USER, { ...draft, title: 'Tusk', tracks: [] })

			const tracks = [{ position: 'A1', title: 'Never Forget' }]

			const mirage = await addRecord(USER, { ...draft, title: 'Mirage', tracks })

			await addRecord(OTHER_USER, draft)

			expect(await listTracks(USER)).toEqual([
				{ id: mirage.id, tracks },
				{ id: rumours.id, tracks: draft.tracks },
			])
		})

		it('replaces the tracks of a record, and nothing else', async () => {
			const record = await addRecord(USER, { ...draft, tracks: [], notes: 'Plays clean' })

			await updateTracks(USER, record.id, draft.tracks)

			expect(await readRecord(USER, record.id)).toEqual({ ...record, tracks: draft.tracks })

			for (const [user, id] of [
				[OTHER_USER, record.id],
				[USER, NOWHERE],
			] as const) {
				await expect(updateTracks(user, id, [])).rejects.toMatchObject({
					code: 'record-not-found',
				})
			}

			expect(await listTracks(USER)).toEqual([{ id: record.id, tracks: draft.tracks }])
		})

		it('removes records together, and leaves out an id that names none', async () => {
			const ids: string[] = []

			for (const title of ['Rumours', 'Tusk', 'Mirage']) {
				ids.push((await addRecord(USER, { ...draft, title })).id)
			}

			await removeRecords(USER, [...ids.slice(0, 2), NOWHERE])

			expect((await listRecords(USER)).map((record) => record.title)).toEqual(['Mirage'])
		})

		it('adds many together, each with its folder and when it was added', async () => {
			const folder = await addFolder(USER, { name: 'Seventies' })

			const ids = await addRecords(USER, [
				{ ...draft, title: 'Mirage', createdAt: '2019-03-12T08:21:33Z' },
				{ ...draft, title: 'Tusk', createdAt: '2021-06-01T00:00:00Z', folderId: folder.id },
				{ ...draft, title: 'Rumours' },
			])

			expect((await listRecords(USER)).map(({ id }) => id)).toEqual(ids.toReversed())

			expect(await shelves()).toEqual([
				{ title: 'Rumours', folderId: undefined },
				{ title: 'Tusk', folderId: folder.id },
				{ title: 'Mirage', folderId: undefined },
			])

			const { id: _id, createdAt, ...mirage } = await readRecord(USER, ids[0])

			expect(mirage).toEqual({ ...draft, title: 'Mirage' })

			expect(new Date(createdAt).toISOString()).toBe('2019-03-12T08:21:33.000Z')
		})

		it('takes a time still to come as now', async () => {
			await addRecords(USER, [{ ...draft, createdAt: '2999-01-01T00:00:00Z' }])

			await addRecord(USER, { ...draft, title: 'Tusk' })

			expect((await listRecords(USER)).map((record) => record.title)).toEqual(['Tusk', 'Rumours'])
		})

		it('refuses records together, and adds none of them', async () => {
			const theirs = await addFolder(OTHER_USER, { name: 'Rock' })

			await expect(
				addRecords(USER, [draft, { ...draft, folderId: theirs.id }]),
			).rejects.toMatchObject({ code: 'folder-not-found' })

			await db.exec(sql`
				INSERT INTO vinyl.records (user_id, value)
				SELECT ${USER}, '{}'::jsonb FROM generate_series(1, ${MAX_RECORDS - 1}::int)
			`)

			await expect(addRecords(USER, [draft, draft])).rejects.toMatchObject({
				code: 'too-many-records',
			})

			expect(await listRecords(USER)).toEqual([])
		})

		it(`stops at ${MAX_RECORDS} records`, async () => {
			await db.exec(sql`
				INSERT INTO vinyl.records (user_id, value)
				SELECT ${USER}, '{}'::jsonb FROM generate_series(1, ${MAX_RECORDS - 1}::int)
			`)

			const adds = await Promise.allSettled([addRecord(USER, draft), addRecord(USER, draft)])

			expect(adds.map((add) => add.status).sort()).toEqual(['fulfilled', 'rejected'])

			expect(adds.find((add) => add.status === 'rejected')?.reason).toMatchObject({
				code: 'too-many-records',
			})
		})

		it('refuses a write that leaves the collection past its size', async () => {
			const { id } = await addRecord(USER, draft)

			await db.exec(sql`
				INSERT INTO vinyl.records (user_id, value)
				VALUES (${USER}, jsonb_build_object('notes', repeat('x', ${MAX_VINYL_BYTES - 500}::int)))
			`)

			await expect(addRecord(USER, { ...draft, notes: 'n'.repeat(500) })).rejects.toMatchObject({
				status: 409,
				code: 'too-much-data',
			})

			await expect(
				updateRecord(USER, id, { ...draft, notes: 'n'.repeat(500) }),
			).rejects.toMatchObject({ code: 'too-much-data' })

			await expect(
				updateTracks(USER, id, [{ position: 'A1', title: 't'.repeat(500) }]),
			).rejects.toMatchObject({ code: 'too-much-data' })

			expect(await listTracks(USER)).toEqual([{ id, tracks: draft.tracks }])

			expect(await listRecords(USER)).toEqual([
				expect.not.objectContaining({ notes: expect.anything() }),
			])
		})

		it('leaves out a row it cannot read, and keeps it', async () => {
			await db.exec(sql`
				INSERT INTO vinyl.records (user_id, value)
				VALUES (${USER}, '{"title": "No artist", "tracks": [{"title": "No position"}]}'::jsonb)
			`)

			const record = await addRecord(USER, draft)

			expect((await listRecords(USER)).map(({ id }) => id)).toEqual([record.id])

			expect((await listTracks(USER)).map(({ id }) => id)).toEqual([record.id])

			expect(await db.val(sql`SELECT count(*)::int FROM vinyl.records`)).toBe(2)
		})
	})

	describe('photos', () => {
		it('keeps a cover and photos apart, each under its saved key', async () => {
			const record = await addRecord(USER, {
				...draft,
				cover: { kind: 'photo', key: photo('cover') },
				photos: [photo('a'), photo('b')],
			})

			expect(keepPhoto.mock.calls.flat()).toEqual([photo('cover'), photo('a'), photo('b')])

			expect(record).toMatchObject({
				cover: { kind: 'photo', ...read('cover') },
				photos: [read('a'), read('b')],
			})

			expect(await readRecord(USER, record.id)).toEqual(record)
		})

		it('keeps a cover of the Cover Art Archive as its id, with no photo to keep', async () => {
			const cover = { kind: 'release', id: '0a8e8d55-4b83-4f8a-9732-fbb5ded9f344' } as const

			const record = await addRecord(USER, { ...draft, cover })

			expect(record.cover).toEqual(cover)

			expect(keepPhoto).not.toHaveBeenCalled()
		})

		it('deletes the photos an edit drops, and keeps the others without a copy', async () => {
			const { id } = await addRecord(USER, {
				...draft,
				cover: { kind: 'photo', key: photo('cover') },
				photos: [photo('a'), photo('b')],
			})

			keepPhoto.mockClear()

			await updateRecord(USER, id, { ...draft, photos: [saved('b')] })

			expect(keepPhoto).not.toHaveBeenCalled()

			expect(deletePhotos).toHaveBeenCalledExactlyOnceWith([saved('cover'), saved('a')])
		})

		it('deletes a photo only once no record holds it', async () => {
			// A save that was sent twice.
			const first = await addRecord(USER, { ...draft, photos: [photo('a')] })

			const second = await addRecord(USER, { ...draft, photos: [photo('a')] })

			await removeRecords(USER, [first.id])

			expect(deletePhotos).not.toHaveBeenCalled()

			await removeRecords(USER, [second.id])

			expect(deletePhotos).toHaveBeenCalledExactlyOnceWith([saved('a')])
		})

		it('refuses a photo that is gone, and one of another user', async () => {
			const { id } = await addRecord(USER, draft)

			await expect(
				updateRecord(USER, id, { ...draft, photos: [saved('a')] }),
			).rejects.toMatchObject({ code: 'photo-missing' })

			await expect(
				addRecord(OTHER_USER, { ...draft, cover: { kind: 'photo', key: photo('a') } }),
			).rejects.toMatchObject({ code: 'photo-not-yours' })

			expect(await listRecords(OTHER_USER)).toEqual([])
		})
	})

	describe('folders', () => {
		it('adds each folder after the others, and moves records into it', async () => {
			const { id } = await addRecord(USER, draft)

			await addRecord(USER, { ...draft, title: 'Tusk' })

			const jazz = await addFolder(USER, { name: 'Jazz' })

			const rock = await addFolder(USER, { name: 'Rock', recordIds: [id, NOWHERE] })

			expect(await listFolders(USER)).toEqual([jazz, rock])

			expect(await shelves()).toEqual([
				{ title: 'Tusk', folderId: undefined },
				{ title: 'Rumours', folderId: rock.id },
			])
		})

		it('moves records to a folder, and out of it', async () => {
			const { id } = await addRecord(USER, draft)

			const folder = await addFolder(USER, { name: 'Rock' })

			await moveRecords(USER, [id], folder.id)

			expect(await shelves()).toEqual([{ title: 'Rumours', folderId: folder.id }])

			await moveRecords(USER, [id], null)

			expect(await shelves()).toEqual([{ title: 'Rumours', folderId: undefined }])
		})

		it("refuses another user's folder", async () => {
			const { id } = await addRecord(USER, draft)

			const folder = await addFolder(OTHER_USER, { name: 'Rock' })

			const refusal = { code: 'folder-not-found' }

			await expect(moveRecords(USER, [id], folder.id)).rejects.toMatchObject(refusal)

			await expect(addRecord(USER, { ...draft, folderId: folder.id })).rejects.toMatchObject(
				refusal,
			)

			await expect(renameFolder(USER, folder.id, 'Mine')).rejects.toMatchObject(refusal)

			await expect(removeFolder(USER, folder.id)).rejects.toMatchObject(refusal)

			expect(await listFolders(OTHER_USER)).toEqual([folder])
		})

		it('renames a folder, and keeps its place', async () => {
			const jazz = await addFolder(USER, { name: 'Jazz' })

			const rock = await addFolder(USER, { name: 'Rock' })

			expect(await renameFolder(USER, jazz.id, 'Bebop')).toEqual({ ...jazz, name: 'Bebop' })

			expect(await listFolders(USER)).toEqual([{ ...jazz, name: 'Bebop' }, rock])
		})

		it('orders the folders, with one the order leaves out last', async () => {
			const jazz = await addFolder(USER, { name: 'Jazz' })

			const rock = await addFolder(USER, { name: 'Rock' })

			const soul = await addFolder(USER, { name: 'Soul' })

			expect(await orderFolders(USER, [soul.id, NOWHERE, rock.id])).toEqual([soul, rock, jazz])

			expect(await listFolders(USER)).toEqual([soul, rock, jazz])
		})

		it('keeps the records of a folder it removes', async () => {
			const folder = await addFolder(USER, { name: 'Rock' })

			await addRecord(USER, { ...draft, folderId: folder.id })

			await removeFolder(USER, folder.id)

			expect(await listFolders(USER)).toEqual([])

			expect(await shelves()).toEqual([{ title: 'Rumours', folderId: undefined }])
		})

		it(`stops at ${MAX_FOLDERS} folders`, async () => {
			await db.exec(sql`
				INSERT INTO vinyl.folders (user_id, name, position)
				SELECT ${USER}, 'Folder', n FROM generate_series(1, ${MAX_FOLDERS}::int) AS n
			`)

			await expect(addFolder(USER, { name: 'Rock' })).rejects.toMatchObject({
				code: 'too-many-folders',
			})
		})
	})

	describe('collection', () => {
		it('is public from its first read, with an id that stays', async () => {
			const collection = await readCollection(USER)

			expect(collection).toEqual({ id: expect.any(String), isPublic: true })

			expect(collection.id).not.toBe(USER)

			expect(await readCollection(USER)).toEqual(collection)

			expect((await readCollection(OTHER_USER)).id).not.toBe(collection.id)

			expect(await findOwner(collection.id)).toBe(USER)

			expect(await findOwner(NOWHERE)).toBeNull()
		})

		it('has no owner to others while it is private, and the same id after', async () => {
			const { id } = await readCollection(USER)

			expect(await updateCollection(USER, { isPublic: false })).toEqual({ id, isPublic: false })

			expect(await readCollection(USER)).toEqual({ id, isPublic: false })

			expect(await findOwner(id)).toBeNull()

			await updateCollection(USER, { isPublic: true })

			expect(await findOwner(id)).toBe(USER)
		})

		it('can be made private before its first read', async () => {
			const collection = await updateCollection(USER, { isPublic: false })

			expect(await readCollection(USER)).toEqual(collection)
		})
	})

	describe('snapshots', () => {
		/** The whole collection, as the API answers it. */
		const collection = async () => ({
			folders: await listFolders(USER),
			records: await exportRecords(USER),
		})

		it('restores every record and folder as they were', async () => {
			const rock = await addFolder(USER, { name: 'Rock' })

			const jazz = await addFolder(USER, { name: 'Jazz' })

			await orderFolders(USER, [jazz.id, rock.id])

			const edited = await addRecord(USER, { ...draft, folderId: rock.id })

			const removed = await addRecord(USER, { ...draft, title: 'Tusk' })

			const before = await collection()

			const snapshot = await takeSnapshot(USER)

			expect(snapshot).toEqual({
				id: expect.any(String),
				createdAt: expect.any(String),
				recordCount: 2,
			})

			await updateRecord(USER, edited.id, { ...draft, title: 'Mirage' })

			await removeRecords(USER, [removed.id])

			await removeFolder(USER, rock.id)

			await addRecords(USER, [{ ...draft, title: 'Imported' }])

			await restoreSnapshot(USER, snapshot.id)

			expect(await collection()).toEqual(before)
		})

		it('answers a snapshot of what a restore replaced, to go back to', async () => {
			const empty = await takeSnapshot(USER)

			await addRecord(USER, { ...draft, folderId: (await addFolder(USER, { name: 'Rock' })).id })

			const before = await collection()

			const replaced = await restoreSnapshot(USER, empty.id)

			expect(await collection()).toEqual({ folders: [], records: [] })

			expect(replaced.recordCount).toBe(1)

			expect(await listSnapshots(USER)).toEqual([replaced, empty])

			await restoreSnapshot(USER, replaced.id)

			expect(await collection()).toEqual(before)
		})

		it(`keeps the newest ${MAX_SNAPSHOTS}, and restores the oldest of them`, async () => {
			const taken: string[] = []

			for (let n = 0; n <= MAX_SNAPSHOTS; n++) {
				taken.unshift((await takeSnapshot(USER)).id)

				await addRecord(USER, draft)
			}

			const kept = (await listSnapshots(USER)).map(({ id }) => id)

			expect(kept).toEqual(taken.slice(0, MAX_SNAPSHOTS))

			await restoreSnapshot(USER, kept[MAX_SNAPSHOTS - 1])

			expect(await listRecords(USER)).toHaveLength(1)

			expect(await listSnapshots(USER)).toHaveLength(MAX_SNAPSHOTS)
		})

		it('keeps the photos of a snapshot until it goes', async () => {
			const { id } = await addRecord(USER, {
				...draft,
				cover: { kind: 'photo', key: photo('cover') },
				photos: [photo('a')],
			})

			const { id: snapshot } = await takeSnapshot(USER)

			await removeRecords(USER, [id])

			expect(deletePhotos).not.toHaveBeenCalled()

			await restoreSnapshot(USER, snapshot)

			expect(await readRecord(USER, id)).toMatchObject({
				cover: { kind: 'photo', ...read('cover') },
				photos: [read('a')],
			})

			await removeRecords(USER, [id])

			// The restore took a snapshot too, so one fewer pushes the first one out.
			for (let n = 1; n < MAX_SNAPSHOTS; n++) {
				expect(deletePhotos).not.toHaveBeenCalled()

				await takeSnapshot(USER)
			}

			expect(deletePhotos).toHaveBeenCalledOnce()

			expect(new Set(deletePhotos.mock.calls[0][0])).toEqual(new Set([saved('cover'), saved('a')]))
		})

		it('removes one snapshot, and the photos that only it held', async () => {
			const kept = await addRecord(USER, { ...draft, photos: [photo('a')] })

			const gone = await addRecord(USER, { ...draft, photos: [photo('b')] })

			const older = await takeSnapshot(USER)

			await removeRecords(USER, [gone.id])

			const newer = await takeSnapshot(USER)

			await removeSnapshot(USER, older.id)

			expect(await listSnapshots(USER)).toEqual([newer])

			expect(deletePhotos).toHaveBeenCalledExactlyOnceWith([saved('b')])

			expect((await listRecords(USER)).map(({ id }) => id)).toEqual([kept.id])

			await expect(removeSnapshot(USER, older.id)).rejects.toMatchObject({
				status: 404,
				code: 'snapshot-not-found',
			})
		})

		it('keeps each user apart', async () => {
			await addRecord(USER, draft)

			const { id } = await takeSnapshot(USER)

			expect(await listSnapshots(OTHER_USER)).toEqual([])

			await expect(restoreSnapshot(OTHER_USER, id)).rejects.toMatchObject({
				status: 404,
				code: 'snapshot-not-found',
			})

			await expect(removeSnapshot(OTHER_USER, id)).rejects.toMatchObject({
				status: 404,
				code: 'snapshot-not-found',
			})

			expect(await listSnapshots(USER)).toHaveLength(1)

			expect(await listRecords(OTHER_USER)).toEqual([])
		})
	})

	it('deletes everything of one user', async () => {
		for (const user of [USER, OTHER_USER]) {
			const folder = await addFolder(user, { name: 'Rock' })

			await addRecord(user, { ...draft, folderId: folder.id })

			await takeSnapshot(user)
		}

		const { id } = await readCollection(USER)

		await db.tx((tx) => deleteVinyl(USER, tx))

		expect(await findOwner(id)).toBeNull()

		expect(await listRecords(USER)).toEqual([])

		expect(await listFolders(USER)).toEqual([])

		expect(await listSnapshots(USER)).toEqual([])

		expect(await listRecords(OTHER_USER)).toHaveLength(1)

		expect(await listFolders(OTHER_USER)).toHaveLength(1)

		expect(await listSnapshots(OTHER_USER)).toHaveLength(1)
	})
})
