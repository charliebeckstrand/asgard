import { randomUUID } from 'node:crypto'
import {
	CopyObjectCommand,
	DeleteObjectCommand,
	GetObjectCommand,
	ListObjectsV2Command,
	NoSuchKey,
	PutObjectCommand,
	S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { HTTPException } from 'grid'
import sharp from 'sharp'
import { environment } from './env.js'
import { logger } from './log.js'
import type { PhotoType } from './schemas.js'

/**
 * Photos live in a DigitalOcean Spaces bucket, which speaks the S3 API. The
 * bucket is private: browsers upload and read through presigned URLs, and
 * documents keep each photo's object key, never a URL.
 *
 * A browser uploads under `uploads/`, where a lifecycle rule on the bucket
 * deletes whatever is left after a day. The save that keeps a photo copies it
 * to `users/{userId}/{photoId}/original.{ext}`, so an upload no save keeps
 * cleans itself up. Beside the original, the save writes `view.webp`: the
 * photo at most {@link VIEW_SIZE} px on its long side, which the apps show. A
 * browser that paints a large original again on each frame drops frames.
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
 * The photos kept at once across the process. Each holds its original and its
 * decoded pixels in memory, so this, not the rate limit, bounds the memory
 * that saves use.
 */
const KEEPS_AT_ONCE = 2

/** The deletes in flight at once, so removing a place with many photos isn't thousands of requests together. */
const DELETES_AT_ONCE = 10

/**
 * How long a request to the bucket may wait to connect, and then with nothing
 * sent or received. The client has no limit of its own, so a stalled request
 * would hold its place among the {@link KEEPS_AT_ONCE} until Mimir restarts.
 */
const TIMEOUTS = { connectionTimeout: 3_000, socketTimeout: 10_000 }

type Bucket = { client: S3Client; name: string }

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

	cached = {
		client: new S3Client({
			region: SPACES_REGION,
			endpoint: endpoint.origin,
			credentials: { accessKeyId: SPACES_KEY, secretAccessKey: SPACES_SECRET },
			// Checksums only where S3 requires them. The default adds one to every
			// upload URL, which a browser's plain PUT can't satisfy.
			requestChecksumCalculation: 'WHEN_REQUIRED',
			responseChecksumValidation: 'WHEN_REQUIRED',
			requestHandler: TIMEOUTS,
		}),
		name: SPACES_BUCKET,
	}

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

/** A saved photo's key: `users/{userId}/{photoId}/original.{ext}`. */
const SAVED_KEY = /^(users\/[^/]+\/[^/]+\/)original\.[a-z0-9]+$/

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

/** The key of a saved photo's view, or `undefined` for a key with none. */
export function viewKey(key: string): string | undefined {
	const saved = SAVED_KEY.exec(key)

	return saved ? `${saved[1]}view.webp` : undefined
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

/** A URL that reads the photo for an hour from the start of the current quarter hour. */
export function photoUrl(key: string): Promise<string> {
	const { client, name } = bucket()

	const signingDate = new Date(Math.floor(Date.now() / SIGNING_WINDOW_MS) * SIGNING_WINDOW_MS)

	return getSignedUrl(client, new GetObjectCommand({ Bucket: name, Key: key }), {
		expiresIn: READ_SECONDS,
		signingDate,
	})
}

/**
 * The photo at most {@link VIEW_SIZE} px on its long side, as WebP, turned as
 * its EXIF orientation says and in its own color profile. A photo the
 * resizer can't read is its own view, so each saved photo has one.
 */
async function view(body: Uint8Array, contentType: string | undefined, key: string) {
	try {
		const data = await sharp(body, { limitInputPixels: MAX_INPUT_PIXELS })
			.rotate()
			.resize({ width: VIEW_SIZE, height: VIEW_SIZE, fit: 'inside', withoutEnlargement: true })
			.keepIccProfile()
			.webp({ quality: VIEW_QUALITY })
			.toBuffer()

		return { body: data, contentType: 'image/webp' }
	} catch (err) {
		logger().warn({ err, key }, 'photo view failed, the original stands in')

		return { body, contentType }
	}
}

/**
 * Copies an upload to its saved key, and writes its view beside it. `false` where the photo isn't
 * there: an upload that never finished, or that the lifecycle rule deleted.
 */
export async function keepPhoto(key: string): Promise<boolean> {
	const { client, name } = bucket()

	await keeping.acquire()

	try {
		return await copyWithView(client, name, key)
	} finally {
		keeping.release()
	}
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

const keeping = createSemaphore(KEEPS_AT_ONCE)

async function copyWithView(client: S3Client, name: string, key: string): Promise<boolean> {
	let original: Uint8Array

	let contentType: string | undefined

	try {
		const object = await client.send(new GetObjectCommand({ Bucket: name, Key: key }))

		original = await (object.Body as NonNullable<typeof object.Body>).transformToByteArray()

		contentType = object.ContentType
	} catch (err) {
		if (err instanceof NoSuchKey) return false

		throw err
	}

	const saved = savedKey(key)

	const resized = await view(original, contentType, key)

	await client.send(
		new PutObjectCommand({
			Bucket: name,
			Key: viewKey(saved),
			Body: resized.body,
			ContentType: resized.contentType,
		}),
	)

	await client.send(
		new CopyObjectCommand({ Bucket: name, CopySource: `${name}/${encodeURI(key)}`, Key: saved }),
	)

	return true
}

/**
 * Deletes photos, each with its view. Deleting one that isn't there succeeds,
 * as does deleting with no bucket.
 */
export function deletePhotos(keys: Iterable<string>): Promise<void> {
	return deleteObjects(
		[...keys].flatMap((key) => {
			const view = viewKey(key)

			return view ? [key, view] : [key]
		}),
	)
}

/** Deletes objects of the bucket. Deleting one that isn't there succeeds, as does deleting with no bucket. */
async function deleteObjects(keys: string[]): Promise<void> {
	const configured = configuredBucket()

	if (!configured) return

	const { client, name } = configured

	const queue = [...keys]

	const worker = async () => {
		for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
			await client.send(new DeleteObjectCommand({ Bucket: name, Key: key }))
		}
	}

	await Promise.all(Array.from({ length: Math.min(DELETES_AT_ONCE, queue.length) }, worker))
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
