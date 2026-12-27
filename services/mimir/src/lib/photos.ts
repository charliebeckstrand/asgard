import { eachAtOnce } from './each-at-once.ts'
import { DataError } from './errors.ts'
import { logger } from './log.ts'
import type { Photo } from './schemas.ts'
import {
	deletePhotos,
	isOwnPhoto,
	isUpload,
	keepPhoto,
	photoUrl,
	savedKey,
	viewKey,
} from './storage.ts'

/**
 * What every write that holds photos does with them. Before its lock, the write
 * refuses a photo of another user and keeps the new uploads ({@link keepUploads}).
 * Under the lock, it refuses a photo that is gone, and more photos than a user
 * may keep ({@link checkPhotos}). Once it commits, it deletes the photos that
 * nothing holds anymore ({@link deleteUnused}).
 */

/**
 * The most photos one user keeps in an app, each counted as often as a record
 * holds it. A list answers with about 1 kB of URLs for each, whatever the size
 * of the records.
 */
export const MAX_KEPT_PHOTOS = 5_000

/** The uploads one save copies at once. */
const KEEPS_AT_ONCE = 10

function photoMissing(): DataError {
	return new DataError(
		409,
		'photo-missing',
		'A photo is no longer available. Remove it and save again.',
	)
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
	readHeld: () => Promise<string[]>,
): Promise<Set<string>> {
	if (photos.some((photo) => !isOwnPhoto(userId, photo))) {
		throw new DataError(400, 'photo-not-yours', 'A photo is not one you uploaded')
	}

	const uploads = new Set(photos.filter(isUpload))

	if (uploads.size === 0) return uploads

	const held = new Set(await readHeld())

	const added = [...uploads].filter((key) => !held.has(savedKey(key)))

	await eachAtOnce(KEEPS_AT_ONCE, added, async (key) => {
		if (!(await keepPhoto(key))) throw photoMissing()
	})

	return new Set(added.map(savedKey))
}

/**
 * Checks the saved keys that the user's data would hold after a write against
 * those from before it. Refuses a photo that is neither held already nor kept
 * for the write: it is gone since the draft was opened. Refuses a write that
 * adds photos past {@link MAX_KEPT_PHOTOS}.
 */
export function checkPhotos(before: string[], after: string[], kept: Set<string>): void {
	const held = new Set(before)

	if (after.some((photo) => !held.has(photo) && !kept.has(photo))) throw photoMissing()

	if (after.length > MAX_KEPT_PHOTOS && after.length > before.length) {
		throw new DataError(
			409,
			'too-many-photos',
			`You can keep up to ${MAX_KEPT_PHOTOS.toLocaleString('en-US')} photos`,
		)
	}
}

/**
 * Deletes the photos of `before` that `after` no longer holds. It runs after
 * the write, which stands either way: a photo left behind is only storage.
 */
export async function deleteUnused(
	userId: string,
	before: string[],
	after: string[],
): Promise<void> {
	const held = new Set(after)

	const unused = [...new Set(before)].filter((key) => !held.has(key))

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
		url: await photoUrl(viewKey(photo)),
		originalUrl: await photoUrl(photo),
	}
}

/** Stored photos with URLs that read them, in their order. */
export function presentPhotos(photos: string[]): Promise<Photo[]> {
	return Promise.all(photos.map(presentPhoto))
}
