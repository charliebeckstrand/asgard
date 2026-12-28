import { randomUUID } from 'node:crypto'
import { type Queryable, sql } from 'saga'
import { db } from '../../lib/db.ts'
import { DataError, tooMuchData } from '../../lib/errors.ts'
import {
	checkPhotos,
	deleteUnused,
	keepUploads,
	presentPhoto,
	presentPhotos,
} from '../../lib/photos.ts'
import { savedKey } from '../../lib/storage.ts'
import {
	type CollectionDraft,
	type ImportedVinylRecord,
	MAX_FOLDERS,
	MAX_RECORDS,
	MAX_SNAPSHOTS,
	type NewFolder,
	type NewVinylRecord,
	type RecordTracks,
	StoredTracksSchema,
	type StoredVinylRecord,
	StoredVinylRecordSchema,
	StoredVinylSummarySchema,
	type VinylCollection,
	type VinylDraft,
	type VinylFolder,
	type VinylRecord,
	type VinylSnapshot,
	type VinylSummary,
	type VinylTrack,
} from './schemas.ts'

/**
 * The vinyl collection of each user: a row for each record and each folder. A
 * record is in one folder or in none. A snapshot is a copy of the collection to
 * go back to.
 */

/**
 * The most bytes of JSON the records of one user may take. A list or an export
 * holds them all in memory. A full collection of ordinary records is about 7.5 MB.
 */
export const MAX_VINYL_BYTES = 10_000_000

type RecordRow = { id: string; folder_id: string | null; value: unknown; created_at: string }

function noRecord(): DataError {
	return new DataError(404, 'record-not-found', 'No record with that id')
}

function noFolder(): DataError {
	return new DataError(404, 'folder-not-found', 'No folder with that id')
}

function noSnapshot(): DataError {
	return new DataError(404, 'snapshot-not-found', 'No snapshot with that id')
}

/**
 * The saved keys of every photo that the user's records hold, as covers and as
 * photos, one that two records hold twice.
 */
async function heldPhotos(userId: string, q: Queryable = db): Promise<string[]> {
	const rows = await q.many<{ key: string }>(sql`
		SELECT value -> 'cover' ->> 'key' AS key FROM vinyl.records
		WHERE user_id = ${userId} AND value -> 'cover' ? 'key'
		UNION ALL
		SELECT jsonb_array_elements_text(value -> 'photos') FROM vinyl.records
		WHERE user_id = ${userId}
	`)

	return rows.map((row) => row.key)
}

/** The saved keys of every photo that the user's snapshots hold. */
async function snapshotPhotos(userId: string, tx: Queryable): Promise<string[]> {
	const rows = await tx.many<{ key: string }>(
		sql`SELECT DISTINCT unnest(photos) AS key FROM vinyl.snapshots WHERE user_id = ${userId}`,
	)

	return rows.map((row) => row.key)
}

/**
 * Holds the user's whole collection until the transaction ends, so a count under
 * the lock can't pass a limit, and a folder it found stays.
 */
async function lockVinyl(userId: string, tx: Queryable): Promise<void> {
	await tx.exec(sql`SELECT pg_advisory_xact_lock(hashtextextended(${userId}::text || ':vinyl', 0))`)
}

/** Runs one write of the user's collection in a transaction, under its lock. */
function changeVinyl<T>(userId: string, change: (tx: Queryable) => Promise<T>): Promise<T> {
	return db.tx(async (tx) => {
		await lockVinyl(userId, tx)

		return change(tx)
	})
}

/** Refuses a write that leaves the collection past {@link MAX_VINYL_BYTES}. */
async function checkSize(userId: string, tx: Queryable): Promise<void> {
	const size = await tx.val<number>(sql`
		SELECT coalesce(sum(octet_length(value::text)), 0)::int FROM vinyl.records
		WHERE user_id = ${userId}
	`)

	if (size > MAX_VINYL_BYTES) throw tooMuchData()
}

/**
 * Like {@link changeVinyl}, for a write that changes what the records hold.
 * `photos` are those of the draft, which the write stores by their saved keys.
 * Two records can hold one photo, such as after a save that was sent twice, and a
 * snapshot holds those of its records, so only a photo that none of them holds
 * anymore is deleted.
 */
async function changeRecords<T>(
	userId: string,
	photos: string[],
	change: (tx: Queryable) => Promise<T>,
): Promise<T> {
	const kept = await keepUploads(userId, photos, () => heldPhotos(userId))

	const { result, before, after } = await changeVinyl(userId, async (tx) => {
		const before = await heldPhotos(userId, tx)

		const copiedBefore = await snapshotPhotos(userId, tx)

		const result = await change(tx)

		const after = await heldPhotos(userId, tx)

		checkPhotos(before, after, new Set([...kept, ...copiedBefore]))

		return {
			result,
			before: [...before, ...copiedBefore],
			after: [...after, ...(await snapshotPhotos(userId, tx))],
		}
	})

	await deleteUnused(userId, before, after)

	return result
}

/** Refuses a folder that isn't one of the user's. */
async function checkFolders(userId: string, ids: string[], tx: Queryable): Promise<void> {
	const missing = await tx.first(sql`
		SELECT wanted.id FROM unnest(${ids}::uuid[]) AS wanted (id)
		LEFT JOIN vinyl.folders ON folders.user_id = ${userId} AND folders.id = wanted.id
		WHERE folders.id IS NULL LIMIT 1
	`)

	if (missing !== null) throw noFolder()
}

/** The photos of a draft, its cover included. */
function draftPhotos({ cover, photos }: VinylDraft): string[] {
	return cover?.kind === 'photo' ? [cover.key, ...photos] : photos
}

/** A draft as its row keeps it: each photo by its saved key. */
function storedValue(draft: VinylDraft): StoredVinylRecord {
	const { cover } = draft

	return {
		...draft,
		cover: cover?.kind === 'photo' ? { ...cover, key: savedKey(cover.key) } : cover,
		photos: draft.photos.map(savedKey),
	}
}

/** The fields of a stored record as the API answers with them: each photo with its URLs. */
async function present<T extends Pick<StoredVinylRecord, 'cover' | 'photos'>>(
	row: RecordRow,
	{ cover, photos, ...fields }: T,
) {
	return {
		...fields,
		id: row.id,
		createdAt: row.created_at,
		folderId: row.folder_id ?? undefined,
		cover:
			cover?.kind === 'photo' ? { kind: cover.kind, ...(await presentPhoto(cover.key)) } : cover,
		photos: await presentPhotos(photos),
	}
}

/** Every record without its tracks, newest added first, leaving out any that no longer reads as one. */
export async function listRecords(userId: string): Promise<VinylSummary[]> {
	const rows = await db.many<RecordRow>(sql`
		SELECT id, folder_id, value - 'tracks' AS value, created_at FROM vinyl.records
		WHERE user_id = ${userId} ORDER BY created_at DESC, id
	`)

	return Promise.all(
		rows.flatMap((row) => {
			const { data } = StoredVinylSummarySchema.safeParse(row.value)

			return data === undefined ? [] : present(row, data)
		}),
	)
}

/** The tracks of every record that keeps any, so an app can show a record whole at once. */
export async function listTracks(userId: string): Promise<RecordTracks[]> {
	const rows = await db.many<{ id: string; tracks: unknown }>(sql`
		SELECT id, value -> 'tracks' AS tracks FROM vinyl.records
		WHERE user_id = ${userId} AND value -> 'tracks' <> '[]' ORDER BY created_at DESC, id
	`)

	return rows.flatMap(({ id, tracks }) => {
		const { data } = StoredTracksSchema.safeParse(tracks)

		return data === undefined ? [] : [{ id, tracks: data }]
	})
}

/** Every record with its tracks, for the user's export. */
export async function exportRecords(userId: string): Promise<VinylRecord[]> {
	const rows = await db.many<RecordRow>(sql`
		SELECT id, folder_id, value, created_at FROM vinyl.records
		WHERE user_id = ${userId} ORDER BY created_at DESC, id
	`)

	return Promise.all(
		rows.flatMap((row) => {
			const { data } = StoredVinylRecordSchema.safeParse(row.value)

			return data === undefined ? [] : present(row, data)
		}),
	)
}

/** One record with its tracks. A 404 where there is none, or it doesn't read as one. */
export async function readRecord(userId: string, id: string): Promise<VinylRecord> {
	const row = await db.first<RecordRow>(sql`
		SELECT id, folder_id, value, created_at FROM vinyl.records
		WHERE user_id = ${userId} AND id = ${id}
	`)

	const { data } = StoredVinylRecordSchema.safeParse(row?.value)

	if (row === null || data === undefined) throw noRecord()

	return present(row, data)
}

/**
 * Adds records in one change, and answers their ids in the same order. Refused
 * whole where they leave the user more than {@link MAX_RECORDS}.
 */
export async function addRecords(
	userId: string,
	records: ImportedVinylRecord[],
): Promise<string[]> {
	const rows = records.map(({ folderId, createdAt, ...draft }) => ({
		id: randomUUID(),
		folder_id: folderId,
		created_at: createdAt,
		value: storedValue(draft),
	}))

	await changeRecords(userId, records.flatMap(draftPhotos), async (tx) => {
		await checkFolders(
			userId,
			records.flatMap(({ folderId }) => folderId ?? []),
			tx,
		)

		const held = await tx.val<number>(
			sql`SELECT count(*)::int FROM vinyl.records WHERE user_id = ${userId}`,
		)

		if (held + rows.length > MAX_RECORDS) {
			throw new DataError(
				409,
				'too-many-records',
				`You can keep up to ${MAX_RECORDS.toLocaleString('en-US')} records`,
			)
		}

		// `least` passes over a null, so a record with no time was added now.
		await tx.exec(sql`
			INSERT INTO vinyl.records (user_id, id, folder_id, value, created_at)
			SELECT ${userId}, id, folder_id, value, least(created_at, now())
			FROM jsonb_to_recordset(${sql.json(rows)}::jsonb)
				AS added (id uuid, folder_id uuid, value jsonb, created_at timestamptz)
		`)

		await checkSize(userId, tx)
	})

	return rows.map(({ id }) => id)
}

/** Adds one record, as {@link addRecords} does. */
export async function addRecord(userId: string, draft: NewVinylRecord): Promise<VinylRecord> {
	const [id] = await addRecords(userId, [draft])

	return readRecord(userId, id)
}

/** Replaces one record, keeping its id, its folder and when it was added. A 404 where there is none. */
export async function updateRecord(
	userId: string,
	id: string,
	draft: VinylDraft,
): Promise<VinylRecord> {
	const value = storedValue(draft)

	const row = await changeRecords(userId, draftPhotos(draft), async (tx) => {
		const updated = await tx.first<RecordRow>(sql`
			UPDATE vinyl.records SET value = ${sql.json(value)}::jsonb, updated_at = now()
			WHERE user_id = ${userId} AND id = ${id}
			RETURNING id, folder_id, value, created_at
		`)

		if (updated === null) throw noRecord()

		await checkSize(userId, tx)

		return updated
	})

	return present(row, value)
}

/**
 * Replaces the tracks of one record, and nothing else. An app that looks them up
 * later can't undo an edit that the user made in between. A 404 where there is none.
 */
export function updateTracks(userId: string, id: string, tracks: VinylTrack[]): Promise<void> {
	return changeVinyl(userId, async (tx) => {
		const updated = await tx.exec(sql`
			UPDATE vinyl.records
			SET value = jsonb_set(value, '{tracks}', ${sql.json(tracks)}::jsonb), updated_at = now()
			WHERE user_id = ${userId} AND id = ${id}
		`)

		if (updated === 0) throw noRecord()

		await checkSize(userId, tx)
	})
}

/** Removes records and their photos. An id that names none is left out. */
export async function removeRecords(userId: string, ids: string[]): Promise<void> {
	await changeRecords(userId, [], (tx) =>
		tx.exec(sql`DELETE FROM vinyl.records WHERE user_id = ${userId} AND id = ANY(${ids}::uuid[])`),
	)
}

/** Puts records in a folder. */
async function setFolder(
	userId: string,
	ids: string[],
	folderId: string | null,
	tx: Queryable,
): Promise<void> {
	await tx.exec(sql`
		UPDATE vinyl.records SET folder_id = ${folderId}, updated_at = now()
		WHERE user_id = ${userId} AND id = ANY(${ids}::uuid[])
	`)
}

/** Moves records to a folder, or out of any with `null`. An id that names none is left out. */
export function moveRecords(userId: string, ids: string[], folderId: string | null): Promise<void> {
	return changeVinyl(userId, async (tx) => {
		if (folderId !== null) await checkFolders(userId, [folderId], tx)

		await setFolder(userId, ids, folderId, tx)
	})
}

/** Every folder, in the order the user put them. */
export function listFolders(userId: string, q: Queryable = db): Promise<VinylFolder[]> {
	return q.many<VinylFolder>(sql`
		SELECT id, name FROM vinyl.folders WHERE user_id = ${userId} ORDER BY position, id
	`)
}

/**
 * Adds a folder after the others, and moves `recordIds` into it. Refused where
 * the user already keeps {@link MAX_FOLDERS}.
 */
export function addFolder(
	userId: string,
	{ name, recordIds = [] }: NewFolder,
): Promise<VinylFolder> {
	return changeVinyl(userId, async (tx) => {
		const { held, last } = await tx.one<{ held: number; last: number }>(sql`
			SELECT count(*)::int AS held, coalesce(max(position), 0) AS last FROM vinyl.folders
			WHERE user_id = ${userId}
		`)

		if (held >= MAX_FOLDERS) {
			throw new DataError(409, 'too-many-folders', `You can keep up to ${MAX_FOLDERS} folders`)
		}

		const folder = await tx.one<VinylFolder>(sql`
			INSERT INTO vinyl.folders (user_id, name, position)
			VALUES (${userId}, ${name}, ${last + 1})
			RETURNING id, name
		`)

		if (recordIds.length > 0) await setFolder(userId, recordIds, folder.id, tx)

		return folder
	})
}

/** Renames a folder. A 404 where there is none. */
export async function renameFolder(userId: string, id: string, name: string): Promise<VinylFolder> {
	const folder = await db.first<VinylFolder>(sql`
		UPDATE vinyl.folders SET name = ${name} WHERE user_id = ${userId} AND id = ${id}
		RETURNING id, name
	`)

	if (folder === null) throw noFolder()

	return folder
}

/**
 * Puts the folders in an order, and answers them in it. A folder that the order
 * leaves out, such as one added since the caller read them, comes last.
 */
export function orderFolders(userId: string, ids: string[]): Promise<VinylFolder[]> {
	return changeVinyl(userId, async (tx) => {
		const left = (await listFolders(userId, tx)).map((folder) => folder.id)

		const order = [...new Set([...ids, ...left])]

		await tx.exec(sql`
			UPDATE vinyl.folders SET position = ordered.position
			FROM unnest(${order}::uuid[]) WITH ORDINALITY AS ordered (id, position)
			WHERE folders.user_id = ${userId} AND folders.id = ordered.id
		`)

		return listFolders(userId, tx)
	})
}

/** Removes a folder. Its records stay, in no folder. A 404 where there is none. */
export function removeFolder(userId: string, id: string): Promise<void> {
	return changeVinyl(userId, async (tx) => {
		const removed = await tx.exec(
			sql`DELETE FROM vinyl.folders WHERE user_id = ${userId} AND id = ${id}`,
		)

		if (removed === 0) throw noFolder()
	})
}

type SnapshotRow = { id: string; record_count: number; created_at: string }

function presentSnapshot(row: SnapshotRow): VinylSnapshot {
	return { id: row.id, createdAt: row.created_at, recordCount: row.record_count }
}

/** Every snapshot, newest first. */
export async function listSnapshots(userId: string): Promise<VinylSnapshot[]> {
	const rows = await db.many<SnapshotRow>(sql`
		SELECT id, record_count, created_at FROM vinyl.snapshots
		WHERE user_id = ${userId} ORDER BY created_at DESC, id
	`)

	return rows.map(presentSnapshot)
}

/** Copies the collection as it is. Postgres copies it, so no copy passes through memory here. */
function insertSnapshot(userId: string, photos: string[], tx: Queryable): Promise<SnapshotRow> {
	return tx.one<SnapshotRow>(sql`
		INSERT INTO vinyl.snapshots (user_id, folders, records, photos)
		VALUES (
			${userId},
			(SELECT coalesce(jsonb_agg(f), '[]') FROM vinyl.folders AS f WHERE user_id = ${userId}),
			(SELECT coalesce(jsonb_agg(r), '[]') FROM vinyl.records AS r WHERE user_id = ${userId}),
			${photos}
		)
		RETURNING id, record_count, created_at
	`)
}

/** Deletes the oldest snapshots past {@link MAX_SNAPSHOTS}. */
async function dropOldSnapshots(userId: string, tx: Queryable): Promise<void> {
	await tx.exec(sql`
		DELETE FROM vinyl.snapshots WHERE user_id = ${userId} AND id IN (
			SELECT id FROM vinyl.snapshots WHERE user_id = ${userId}
			ORDER BY created_at DESC, id OFFSET ${MAX_SNAPSHOTS}
		)
	`)
}

/** Takes a snapshot of the collection. The oldest one goes where the user already keeps {@link MAX_SNAPSHOTS}. */
export async function takeSnapshot(userId: string): Promise<VinylSnapshot> {
	const row = await changeRecords(userId, [], async (tx) => {
		const taken = await insertSnapshot(userId, await heldPhotos(userId, tx), tx)

		await dropOldSnapshots(userId, tx)

		return taken
	})

	return presentSnapshot(row)
}

/**
 * Puts the collection back as a snapshot has it: every record and folder, with
 * its id. Answers a snapshot of the collection from before, so the user can go
 * back from this too. A 404 where there is none.
 */
export async function restoreSnapshot(userId: string, id: string): Promise<VinylSnapshot> {
	const row = await changeRecords(userId, [], async (tx) => {
		const found = await tx.first(
			sql`SELECT id FROM vinyl.snapshots WHERE user_id = ${userId} AND id = ${id}`,
		)

		if (found === null) throw noSnapshot()

		const replaced = await insertSnapshot(userId, await heldPhotos(userId, tx), tx)

		await deleteCollection(userId, tx)

		await tx.exec(sql`
			INSERT INTO vinyl.folders (user_id, id, name, position)
			SELECT ${userId}, folder.id, folder.name, folder.position
			FROM vinyl.snapshots, jsonb_to_recordset(folders)
				AS folder (id uuid, name text, position integer)
			WHERE snapshots.user_id = ${userId} AND snapshots.id = ${id}
		`)

		await tx.exec(sql`
			INSERT INTO vinyl.records (user_id, id, folder_id, value, created_at, updated_at)
			SELECT ${userId}, record.id, record.folder_id, record.value, record.created_at, record.updated_at
			FROM vinyl.snapshots, jsonb_to_recordset(records)
				AS record (id uuid, folder_id uuid, value jsonb, created_at timestamptz, updated_at timestamptz)
			WHERE snapshots.user_id = ${userId} AND snapshots.id = ${id}
		`)

		await dropOldSnapshots(userId, tx)

		return replaced
	})

	return presentSnapshot(row)
}

/** Removes a snapshot, and the photos that only it held. A 404 where there is none. */
export function removeSnapshot(userId: string, id: string): Promise<void> {
	return changeRecords(userId, [], async (tx) => {
		const removed = await tx.exec(
			sql`DELETE FROM vinyl.snapshots WHERE user_id = ${userId} AND id = ${id}`,
		)

		if (removed === 0) throw noSnapshot()
	})
}

/** The collection of the user as others reach it. The first read gives it its id. */
export function readCollection(userId: string): Promise<VinylCollection> {
	return db.tx(async (tx) => {
		await tx.exec(sql`
			INSERT INTO vinyl.collections (user_id) VALUES (${userId}) ON CONFLICT (user_id) DO NOTHING
		`)

		return tx.one<VinylCollection>(sql`
			SELECT id, is_public AS "isPublic" FROM vinyl.collections WHERE user_id = ${userId}
		`)
	})
}

/** Shows the collection to anyone who has its id, or to its owner alone. The id stays. */
export function updateCollection(
	userId: string,
	{ isPublic }: CollectionDraft,
): Promise<VinylCollection> {
	return db.one<VinylCollection>(sql`
		INSERT INTO vinyl.collections (user_id, is_public) VALUES (${userId}, ${isPublic})
		ON CONFLICT (user_id) DO UPDATE SET is_public = EXCLUDED.is_public
		RETURNING id, is_public AS "isPublic"
	`)
}

/** The user whose public collection has this id, or `null` where none has. */
export async function findOwner(collectionId: string): Promise<string | null> {
	const row = await db.first<{ user_id: string }>(
		sql`SELECT user_id FROM vinyl.collections WHERE id = ${collectionId} AND is_public`,
	)

	return row?.user_id ?? null
}

async function deleteCollection(userId: string, tx: Queryable): Promise<void> {
	await tx.exec(sql`DELETE FROM vinyl.records WHERE user_id = ${userId}`)

	await tx.exec(sql`DELETE FROM vinyl.folders WHERE user_id = ${userId}`)
}

/** Deletes every record, folder and snapshot of the user, and the id of the collection, for when their account is deleted. */
export async function deleteVinyl(userId: string, tx: Queryable): Promise<void> {
	await lockVinyl(userId, tx)

	await deleteCollection(userId, tx)

	await tx.exec(sql`DELETE FROM vinyl.snapshots WHERE user_id = ${userId}`)

	await tx.exec(sql`DELETE FROM vinyl.collections WHERE user_id = ${userId}`)
}
