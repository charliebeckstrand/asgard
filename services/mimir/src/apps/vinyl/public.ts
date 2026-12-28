import { environment } from '../../lib/env.ts'
import { DataError } from '../../lib/errors.ts'
import { hasResizedView } from '../../lib/storage.ts'
import {
	type PublicVinylRecord,
	PublicVinylRecordSchema,
	type PublicVinylSummary,
	PublicVinylSummarySchema,
	type VinylFolder,
	type VinylSummary,
} from './schemas.ts'
import { listFolders, listRecords, readRecord } from './vinyl.ts'

/**
 * The one collection that anyone may see without signing in: that of the user
 * that `VINYL_PUBLIC_USER_ID` names.
 */

/** The user whose collection is public. A 404 where none is. */
function publicUser(): string {
	const { VINYL_PUBLIC_USER_ID } = environment()

	if (!VINYL_PUBLIC_USER_ID) {
		throw new DataError(404, 'no-public-collection', 'No collection is public')
	}

	return VINYL_PUBLIC_USER_ID
}

/**
 * A cover as anyone may see it. One that is a photo reads its resized view, and
 * never the original. Until that view is there, the record has a plain sleeve.
 */
async function publicCover(cover: VinylSummary['cover']): Promise<VinylSummary['cover']> {
	if (cover?.kind !== 'photo') return cover

	return (await hasResizedView(cover.key)) ? { ...cover, originalUrl: cover.url } : undefined
}

/** Every record of the public collection without its tracks, newest added first. */
export async function listPublicRecords(): Promise<PublicVinylSummary[]> {
	const records = await listRecords(publicUser())

	return Promise.all(
		records.map(async (record) =>
			PublicVinylSummarySchema.parse({ ...record, cover: await publicCover(record.cover) }),
		),
	)
}

/** One record of the public collection with its tracks. A 404 where there is none. */
export async function readPublicRecord(id: string): Promise<PublicVinylRecord> {
	const record = await readRecord(publicUser(), id)

	return PublicVinylRecordSchema.parse({ ...record, cover: await publicCover(record.cover) })
}

/** Every folder of the public collection, in the order its owner put them. */
export async function listPublicFolders(): Promise<VinylFolder[]> {
	return listFolders(publicUser())
}
