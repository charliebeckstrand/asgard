import { DataError } from '../../lib/errors.ts'
import { hasResizedView } from '../../lib/storage.ts'
import {
	type PublicVinylRecord,
	PublicVinylRecordSchema,
	type PublicVinylSummary,
	PublicVinylSummarySchema,
	type RecordTracks,
	type VinylFolder,
	type VinylSummary,
} from './schemas.ts'
import { findOwner, listFolders, listRecords, listTracks, readRecord } from './vinyl.ts'

/** A collection as anyone who has its id may see it, without signing in. */

/** The user whose collection this is. One that is private has the 404 of one that isn't there. */
async function publicOwner(collectionId: string): Promise<string> {
	const owner = await findOwner(collectionId)

	if (owner === null) {
		throw new DataError(404, 'collection-not-found', 'No public collection with that id')
	}

	return owner
}

/**
 * A cover as anyone may see it. One that is a photo reads its resized view, and
 * never the original. Until that view is there, the record has a plain sleeve.
 */
async function publicCover(cover: VinylSummary['cover']): Promise<VinylSummary['cover']> {
	if (cover?.kind !== 'photo') return cover

	return (await hasResizedView(cover.key)) ? { ...cover, originalUrl: cover.url } : undefined
}

/** Every record of a public collection without its tracks, newest added first. */
export async function listPublicRecords(collectionId: string): Promise<PublicVinylSummary[]> {
	const records = await listRecords(await publicOwner(collectionId))

	return Promise.all(
		records.map(async (record) =>
			PublicVinylSummarySchema.parse({ ...record, cover: await publicCover(record.cover) }),
		),
	)
}

/** One record of a public collection with its tracks. A 404 where there is none. */
export async function readPublicRecord(
	collectionId: string,
	id: string,
): Promise<PublicVinylRecord> {
	const record = await readRecord(await publicOwner(collectionId), id)

	return PublicVinylRecordSchema.parse({ ...record, cover: await publicCover(record.cover) })
}

/** The tracks of every record of a public collection that keeps any. */
export async function listPublicTracks(collectionId: string): Promise<RecordTracks[]> {
	return listTracks(await publicOwner(collectionId))
}

/** Every folder of a public collection, in the order its owner put them. */
export async function listPublicFolders(collectionId: string): Promise<VinylFolder[]> {
	return listFolders(await publicOwner(collectionId))
}
