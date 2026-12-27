import { eachAtOnce } from '../lib/each-at-once.js'
import { DataError } from '../lib/errors.js'
import { logger } from '../lib/log.js'
import type { Photo } from '../lib/schemas.js'
import {
	deletePhotos,
	isOwnPhoto,
	isUpload,
	keepPhoto,
	photoUrl,
	savedKey,
	viewKey,
} from '../lib/storage.js'

/**
 * What every write that holds photos does with them. Before its lock, the write
 * refuses a photo of another user and keeps the new uploads ({@link keepUploads}).
 * Under the lock, it refuses a photo that is gone ({@link checkKept}). Once it
 * commits, it deletes the photos that nothing holds anymore ({@link deleteUnused}).
 */

/** The uploads one save copies at once. */
const KEEPS_AT_ONCE = 10

function photoMissing(): DataError {
	return new DataError('photo-missing', 'A photo is no longer available. Remove it and save again.')
}

/**
 * Keeps each upload of a draft's `photos` that the user's data doesn't hold yet
 * under its saved key, with its view, and answers those saved keys. `readHeld`
 * reads the saved keys that the data holds, and runs only for a draft with
 * uploads. A photo outside the user's own prefix is refused first.
 *
 * It waits on the bucket, so it runs before the write takes its lock and a
 * connection. Keeping an upload twice writes the same objects, so two saves of
 * one upload agree.
 *
 * A save refused after this leaves what it kept. Deleting it could delete the
 * photo of another save of the same upload, such as the corrected draft, and a
 * photo left behind is only storage, which goes with the account.
 */
export async function keepUploads(
	userId: string,
	photos: string[],
	readHeld: () => Promise<Set<string>>,
): Promise<Set<string>> {
	if (photos.some((photo) => !isOwnPhoto(userId, photo))) {
		throw new DataError('photo-not-yours', 'A photo is not one you uploaded')
	}

	const uploads = new Set(photos.filter(isUpload))

	if (uploads.size === 0) return uploads

	const held = await readHeld()

	const added = [...uploads].filter((key) => !held.has(savedKey(key)))

	await eachAtOnce(KEEPS_AT_ONCE, added, async (key) => {
		if (!(await keepPhoto(key))) throw photoMissing()
	})

	return new Set(added.map(savedKey))
}

/**
 * Refuses a write whose photos, by their saved keys, are neither held already
 * nor kept for it: one is gone since the draft was opened.
 */
export function checkKept(photos: Iterable<string>, held: Set<string>, kept: Set<string>): void {
	for (const photo of photos) if (!held.has(photo) && !kept.has(photo)) throw photoMissing()
}

/**
 * Deletes the photos of `before` that `after` no longer holds. It runs after
 * the write, which stands either way: a photo left behind is only storage.
 */
export async function deleteUnused(
	userId: string,
	before: Set<string>,
	after: Set<string>,
): Promise<void> {
	const unused = [...before].filter((key) => !after.has(key))

	if (unused.length === 0) return

	await deletePhotos(unused).catch((err: unknown) => {
		logger().error({ err, userId, keys: unused }, 'photo delete failed')
	})
}

/**
 * A stored photo with URLs that read it: `url` its view, and `originalUrl` the
 * photo as it was uploaded.
 */
export async function presentPhoto(photo: string): Promise<Photo> {
	return {
		key: photo,
		url: await photoUrl(viewKey(photo) ?? photo),
		originalUrl: await photoUrl(photo),
	}
}

/** Stored photos with URLs that read them, in their order. */
export function presentPhotos(photos: string[]): Promise<Photo[]> {
	return Promise.all(photos.map(presentPhoto))
}
