import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path/posix'
import {
	CopyObjectCommand,
	DeleteObjectCommand,
	GetObjectCommand,
	HeadObjectCommand,
	ListObjectsV2Command,
	NoSuchKey,
	NotFound,
	PutObjectCommand,
	S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl, S3RequestPresigner } from '@aws-sdk/s3-request-presigner'
import { HTTPException } from 'grid'
import sharp from 'sharp'
import { eachAtOnce } from './each-at-once.ts'
import { environment } from './env.ts'
import { logger } from './log.ts'
import type { PhotoType } from './schemas.ts'

/**
 * Photos live in a DigitalOcean Spaces bucket, which speaks the S3 API. The
 * bucket is private: browsers upload and read through presigned URLs, and
 * documents keep each photo's object key, never a URL.
 *
 * A browser uploads under `uploads/`, where a lifecycle rule on the bucket
 * deletes whatever is left after a day. The save that keeps a photo copies it
 * to `users/{userId}/{photoId}/original.{ext}`, so an upload no save keeps
 * cleans itself up. Beside the original sits `view.webp`: the photo at most
 * {@link VIEW_SIZE} px on its long side, which the apps show. A browser that
 * paints a large original again on each frame drops frames. The save makes the
 * view a copy of the original, and resizes it after it has answered.
 */

/** How long an upload URL lasts. */
const UPLOAD_SECONDS = 5 * 60

/** How long a photo URL lasts. */
const READ_SECONDS = 60 * 60

/**
 * Photo URLs are signed as of the start of the current quarter hour, so the
 * same photo keeps the same URL for that time and the browser's cache can
 * serve it. Each URL still lasts at least 45 minutes.
 */
const SIGNING_WINDOW_MS = 15 * 60 * 1000

/** The longest side of a view, in px. */
const VIEW_SIZE = 2048

/** The quality of a view, from 1 to 100. */
const VIEW_QUALITY = 80

/**
 * The most pixels a photo may have for its view, just above the 50 megapixels
 * of a phone's full-resolution photo, which can be 8160 by 6144. A file that
 * decodes to more, such as a small image made to unpack into gigabytes, gets no
 * view of its own.
 */
const MAX_INPUT_PIXELS = 51_000_000

/**
 * The photos resized at once across the process. Each holds its original and
 * its decoded pixels in memory, so this, not the rate limit, bounds the memory
 * that saves use.
 */
const RESIZES_AT_ONCE = 2

/**
 * The metadata of a view that a resize wrote. The original that stands in for a
 * view has none.
 */
const RESIZED = { resized: 'true' }

/** The deletes in flight at once, so removing a place with many photos isn't thousands of requests together. */
const DELETES_AT_ONCE = 10

/**
 * How long a request to the bucket may wait to connect, and then with nothing
 * sent or received. The client has no limit of its own, so a stalled request
 * would hold its place among the {@link RESIZES_AT_ONCE} until Mimir restarts.
 */
const TIMEOUTS = { connectionTimeout: 3_000, socketTimeout: 10_000 }

type Bucket = { client: S3Client; name: string; url: URL; presigner: S3RequestPresigner }

let cached: Bucket | null = null

/** The bucket, or `null` where it isn't set, as in development without Spaces. */
function configuredBucket(): Bucket | null {
	if (cached) return cached

	const { SPACES_KEY, SPACES_SECRET, SPACES_REGION, SPACES_BUCKET, SPACES_ENDPOINT } = environment()

	if (!SPACES_KEY || !SPACES_SECRET || !SPACES_REGION || !SPACES_BUCKET || !SPACES_ENDPOINT) {
		return null
	}

	// The dashboard shows the bucket's own endpoint too, with the bucket name in
	// front. The client adds the name itself, so it takes the region's endpoint.
	const endpoint = new URL(SPACES_ENDPOINT)

	const bucketHost = `${SPACES_BUCKET}.`

	if (endpoint.hostname.startsWith(bucketHost)) {
		endpoint.hostname = endpoint.hostname.slice(bucketHost.length)
	}

	const client = new S3Client({
		region: SPACES_REGION,
		endpoint: endpoint.origin,
		credentials: { accessKeyId: SPACES_KEY, secretAccessKey: SPACES_SECRET },
		// Checksums only where S3 requires them. The default adds one to every
		// upload URL, which a browser's plain PUT can't satisfy.
		requestChecksumCalculation: 'WHEN_REQUIRED',
		responseChecksumValidation: 'WHEN_REQUIRED',
		requestHandler: TIMEOUTS,
	})

	const url = new URL(endpoint)

	url.hostname = `${bucketHost}${endpoint.hostname}`

	cached = { client, name: SPACES_BUCKET, url, presigner: new S3RequestPresigner(client.config) }

	return cached
}

/** The bucket, or a 503 where it isn't set. */
function bucket(): Bucket {
	const configured = configuredBucket()

	if (!configured) throw new HTTPException(503, { message: 'Photos are unavailable' })

	return configured
}

const SAVED = 'users/'

const UPLOADS = 'uploads/'

/** An upload's key: `uploads/{userId}/{photoId}.{ext}`. */
const UPLOAD_KEY = /^uploads\/([^/]+)\/([^/]+)\.([a-z0-9]+)$/

/** Where a user's saved photos live in the bucket. */
function userPrefix(userId: string): string {
	return `${SAVED}${userId}/`
}

/** A new key for a photo the user uploads, which a save then keeps. */
export function newUploadKey(userId: string, extension: string): string {
	return `${UPLOADS}${userId}/${randomUUID()}.${extension}`
}

/** Whether a key is an upload's, which a save has to keep. */
export function isUpload(key: string): boolean {
	return key.startsWith(UPLOADS)
}

/**
 * The key a photo has once saved, with its view beside it. An upload's is the
 * folder of the same name under `users/`. A saved key is its own.
 */
export function savedKey(key: string): string {
	const upload = UPLOAD_KEY.exec(key)

	return upload ? `${SAVED}${upload[1]}/${upload[2]}/original.${upload[3]}` : key
}

/** The key of the view beside a saved photo, whose key ends in `original.{ext}`. */
export function viewKey(saved: string): string {
	return `${dirname(saved)}/view.webp`
}

/** Whether a key is one of the user's own, saved or uploaded. */
export function isOwnPhoto(userId: string, key: string): boolean {
	return savedKey(key).startsWith(userPrefix(userId))
}

/**
 * A URL the browser PUTs the photo to, for five minutes. It is signed with the
 * type and size, so the upload must send that `content-type` and exactly
 * `size` bytes.
 */
export function uploadUrl(key: string, contentType: PhotoType, size: number): Promise<string> {
	const { client, name } = bucket()

	return getSignedUrl(
		client,
		new PutObjectCommand({ Bucket: name, Key: key, ContentType: contentType, ContentLength: size }),
		{ expiresIn: UPLOAD_SECONDS, signableHeaders: new Set(['content-type']) },
	)
}

/**
 * A URL that reads the photo for an hour from the start of the current quarter hour.
 *
 * A list signs two for each photo it holds, so this signs the request itself.
 * `getSignedUrl` builds a whole client request and a new signer for each URL,
 * which takes over ten times as long and holds up every other request.
 */
export async function photoUrl(key: string): Promise<string> {
	const { url, presigner } = bucket()

	const signingDate = new Date(Math.floor(Date.now() / SIGNING_WINDOW_MS) * SIGNING_WINDOW_MS)

	const { query } = await presigner.presign(
		{
			method: 'GET',
			protocol: url.protocol,
			hostname: url.hostname,
			path: `/${key}`,
			headers: {},
			// Spaces ignores it. With it, the URL is the one `getSignedUrl` gives.
			query: { 'x-id': 'GetObject' },
		},
		{ expiresIn: READ_SECONDS, signingDate },
	)

	return `${url.origin}/${key}?${new URLSearchParams(query as Record<string, string>)}`
}

/**
 * Copies an upload to its saved key and to its view, then queues the view to be
 * resized. `false` where the photo isn't there: an upload that never finished,
 * or that the lifecycle rule deleted.
 */
export async function keepPhoto(key: string): Promise<boolean> {
	const { client, name } = bucket()

	const saved = savedKey(key)

	const copy = (to: string) =>
		client.send(
			new CopyObjectCommand({ Bucket: name, CopySource: `${name}/${encodeURI(key)}`, Key: to }),
		)

	try {
		await Promise.all([copy(saved), copy(viewKey(saved))])
	} catch (err) {
		if (err instanceof NoSuchKey) return false

		throw err
	}

	queueResize(saved)

	return true
}

/** Lets `limit` callers in at once, and the rest wait their turn. */
function createSemaphore(limit: number) {
	let active = 0

	const waiting: Array<() => void> = []

	return {
		async acquire() {
			if (active < limit) {
				active++

				return
			}

			// The releasing caller hands its place straight over.
			await new Promise<void>((resolve) => waiting.push(resolve))
		},

		release() {
			const next = waiting.shift()

			if (next) next()
			else active--
		},
	}
}

const resizing = createSemaphore(RESIZES_AT_ONCE)

/** The resizes queued or running. */
const resizes = new Set<Promise<void>>()

/**
 * Resizes the view of a saved photo in the background. A resize that fails, or
 * that a restart cuts off, leaves the original as the view.
 */
function queueResize(saved: string): void {
	const resize = resizeView(saved)
		.catch((err: unknown) => {
			logger().warn({ err, key: saved }, 'photo resize failed, the original stands in')
		})
		.finally(() => resizes.delete(resize))

	resizes.add(resize)
}

/** Waits for the queued resizes, so a shutdown can let them finish. */
export async function resizesDone(): Promise<void> {
	await Promise.all(resizes)
}

/**
 * Writes the view of a saved photo: at most {@link VIEW_SIZE} px on its long
 * side, as WebP, turned as its EXIF orientation says and in its own color profile.
 */
async function resizeView(saved: string): Promise<void> {
	const { client, name } = bucket()

	const view = viewKey(saved)

	await resizing.acquire()

	try {
		const object = await client.send(new GetObjectCommand({ Bucket: name, Key: saved }))

		const original = await (object.Body as NonNullable<typeof object.Body>).transformToByteArray()

		const resized = await sharp(original, { limitInputPixels: MAX_INPUT_PIXELS })
			.rotate()
			.resize({ width: VIEW_SIZE, height: VIEW_SIZE, fit: 'inside', withoutEnlargement: true })
			.keepIccProfile()
			.webp({ quality: VIEW_QUALITY })
			.toBuffer()

		await client.send(
			new PutObjectCommand({
				Bucket: name,
				Key: view,
				Body: resized,
				ContentType: 'image/webp',
				Metadata: RESIZED,
			}),
		)

		// A photo deleted during the resize would leave this view behind, even past
		// the deletion of its owner's account.
		await client.send(new HeadObjectCommand({ Bucket: name, Key: saved }))
	} catch (err) {
		// Deleted since the save, with nothing left to show.
		if (err instanceof NoSuchKey) return

		if (!(err instanceof NotFound)) throw err

		await client.send(new DeleteObjectCommand({ Bucket: name, Key: view }))
	} finally {
		resizing.release()
	}
}

/** The photos known to have a resized view. It stays resized, so each is looked up once. */
const resizedPhotos = new Set<string>()

/**
 * Whether the view of a saved photo is a resized copy, and not the original
 * that stands in for one. An original can say where it was taken, and a resized
 * copy keeps nothing but the picture. Also `false` where the bucket can't tell.
 */
export async function hasResizedView(saved: string): Promise<boolean> {
	if (resizedPhotos.has(saved)) return true

	const { client, name } = bucket()

	try {
		const { Metadata } = await client.send(
			new HeadObjectCommand({ Bucket: name, Key: viewKey(saved) }),
		)

		if (Metadata?.resized !== RESIZED.resized) return false
	} catch (err) {
		logger().warn({ err, key: saved }, 'photo view lookup failed')

		return false
	}

	resizedPhotos.add(saved)

	return true
}

/**
 * Deletes photos, each with its view. Deleting one that isn't there succeeds,
 * as does deleting with no bucket.
 */
export function deletePhotos(keys: Iterable<string>): Promise<void> {
	return deleteObjects([...keys].flatMap((key) => [key, viewKey(key)]))
}

/** Deletes objects of the bucket. Deleting one that isn't there succeeds, as does deleting with no bucket. */
async function deleteObjects(keys: string[]): Promise<void> {
	const configured = configuredBucket()

	if (!configured) return

	const { client, name } = configured

	await eachAtOnce(DELETES_AT_ONCE, keys, (key) =>
		client.send(new DeleteObjectCommand({ Bucket: name, Key: key })),
	)
}

/**
 * Deletes every photo of the user, saved or uploaded, for when their account
 * is deleted. Uploads go too, rather than waiting on the lifecycle rule.
 */
export async function deleteUserPhotos(userId: string): Promise<void> {
	const configured = configuredBucket()

	// With no bucket there are no photos, so deleting an account still works.
	if (!configured) return

	const { client, name } = configured

	for (const prefix of [userPrefix(userId), `${UPLOADS}${userId}/`]) {
		let token: string | undefined

		do {
			const page = await client.send(
				new ListObjectsV2Command({ Bucket: name, Prefix: prefix, ContinuationToken: token }),
			)

			await deleteObjects((page.Contents ?? []).flatMap((object) => object.Key ?? []))

			token = page.IsTruncated ? page.NextContinuationToken : undefined
		} while (token)
	}
}
