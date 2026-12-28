import { stubServiceEnv } from 'vali/env'

stubServiceEnv({
	MIMIR_API_KEY: 'test-mimir-api-key-that-is-at-least-32-chars',
	SPACES_KEY: 'key',
	SPACES_SECRET: 'secret',
	SPACES_REGION: 'nyc3',
	SPACES_BUCKET: 'ivory-photos',
	// The bucket's own endpoint, as the dashboard shows it.
	SPACES_ENDPOINT: 'https://ivory-photos.nyc3.digitaloceanspaces.com',
})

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
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import sharp from 'sharp'
import {
	deletePhotos,
	deleteUserPhotos,
	hasResizedView,
	isOwnPhoto,
	keepPhoto,
	photoUrl,
	resizesDone,
	savedKey,
	uploadUrl,
	viewKey,
} from '../../lib/storage.ts'

const KEY = 'users/00000000-0000-4000-8000-000000000001/a/original.jpg'

const BUCKET_URL = 'https://ivory-photos.nyc3.digitaloceanspaces.com'

afterEach(() => {
	vi.useRealTimers()

	vi.restoreAllMocks()
})

const missing = { message: 'missing', $metadata: { httpStatusCode: 404 } }

/**
 * Stubs the bucket: GET and COPY read `object`, or answer NoSuchKey without
 * one, a list answers `listed` under its prefix, and every other command succeeds.
 * What `first` answers, when it answers, comes before those.
 */
function stubBucket(
	object?: { body: Uint8Array; contentType: string },
	listed: string[] = [],
	first?: (command: unknown) => Promise<unknown> | undefined,
) {
	return vi.spyOn(S3Client.prototype, 'send').mockImplementation(async (command: unknown) => {
		const answer = first?.(command)

		if (answer) return answer

		if (command instanceof ListObjectsV2Command) {
			const prefix = command.input.Prefix ?? ''

			return { Contents: listed.filter((key) => key.startsWith(prefix)).map((Key) => ({ Key })) }
		}

		const reads = command instanceof GetObjectCommand || command instanceof CopyObjectCommand

		if (!reads) return {}

		if (!object) throw new NoSuchKey(missing)

		return {
			Body: { transformToByteArray: async () => object.body },
			ContentType: object.contentType,
		}
	})
}

/** The input of each command of a type that the bucket was sent. */
function sent<T>(send: ReturnType<typeof stubBucket>, type: new (...args: never[]) => T) {
	return send.mock.calls.flatMap(([command]) =>
		command instanceof type ? [(command as { input: unknown }).input] : [],
	)
}

describe('storage', () => {
	it('signs an upload for five minutes, bound to its type and size', async () => {
		const url = new URL(await uploadUrl(KEY, 'image/jpeg', 1234))

		expect(`${url.origin}${url.pathname}`).toBe(`${BUCKET_URL}/${KEY}`)

		expect(url.searchParams.get('X-Amz-Expires')).toBe('300')

		expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host')
	})

	it('signs a read for an hour, the same URL within a quarter hour', async () => {
		vi.useFakeTimers({ now: new Date('2026-10-10T12:16:00Z'), toFake: ['Date'] })

		const first = await photoUrl(KEY)

		vi.setSystemTime(new Date('2026-10-10T12:29:59Z'))

		expect(await photoUrl(KEY)).toBe(first)

		const url = new URL(first)

		expect(url.searchParams.get('X-Amz-Date')).toBe('20261010T121500Z')

		expect(url.searchParams.get('X-Amz-Expires')).toBe('3600')

		vi.setSystemTime(new Date('2026-10-10T12:30:00Z'))

		expect(await photoUrl(KEY)).not.toBe(first)
	})

	it("signs a read as the SDK's own `getSignedUrl` does", async () => {
		const now = new Date('2026-10-10T12:15:00Z')

		vi.useFakeTimers({ now, toFake: ['Date'] })

		const client = new S3Client({
			region: 'nyc3',
			endpoint: 'https://nyc3.digitaloceanspaces.com',
			credentials: { accessKeyId: 'key', secretAccessKey: 'secret' },
			requestChecksumCalculation: 'WHEN_REQUIRED',
			responseChecksumValidation: 'WHEN_REQUIRED',
		})

		const command = new GetObjectCommand({ Bucket: 'ivory-photos', Key: KEY })

		const expected = new URL(await getSignedUrl(client, command, { expiresIn: 3600 }))

		const url = new URL(await photoUrl(KEY))

		expect(`${url.origin}${url.pathname}`).toBe(`${expected.origin}${expected.pathname}`)

		expect(Object.fromEntries(url.searchParams)).toEqual(Object.fromEntries(expected.searchParams))
	})

	it('keeps an upload in a folder of the same name, and a saved photo where it is', () => {
		expect(savedKey('uploads/u1/a.jpg')).toBe('users/u1/a/original.jpg')

		expect(savedKey('users/u1/a/original.jpg')).toBe('users/u1/a/original.jpg')
	})

	it('puts the view beside a saved photo', () => {
		expect(viewKey('users/u1/a/original.jpg')).toBe('users/u1/a/view.webp')
	})

	it('keeps a photo with its original as the view, before any resize', async () => {
		// Its resize never gets the photo to read.
		const get = Promise.withResolvers<never>()

		const send = stubBucket(
			{ body: new Uint8Array([1]), contentType: 'image/jpeg' },
			[],
			(command) => (command instanceof GetObjectCommand ? get.promise : undefined),
		)

		expect(await keepPhoto('uploads/u1/a.jpg')).toBe(true)

		expect(sent(send, CopyObjectCommand)).toEqual(
			['original.jpg', 'view.webp'].map((file) => ({
				Bucket: 'ivory-photos',
				CopySource: 'ivory-photos/uploads/u1/a.jpg',
				Key: `users/u1/a/${file}`,
			})),
		)

		expect(sent(send, PutObjectCommand)).toEqual([])

		get.reject(new Error('down'))

		await resizesDone()
	})

	it('then resizes the view to at most 2048 px on its long side, turned upright', async () => {
		// 3000 by 1000 px, stored on its side: EXIF orientation 6 turns it upright.
		const body = await sharp({
			create: { width: 3000, height: 1000, channels: 3, background: '#808080' },
		})
			.jpeg()
			.withMetadata({ orientation: 6 })
			.toBuffer()

		const send = stubBucket({ body, contentType: 'image/jpeg' })

		await keepPhoto('uploads/u1/a.jpg')

		await resizesDone()

		const [put] = sent(send, PutObjectCommand) as {
			Key: string
			Body: Buffer
			ContentType: string
			Metadata: Record<string, string>
		}[]

		expect(put?.Key).toBe('users/u1/a/view.webp')

		// What tells it from the original, which stands in for it until then.
		expect(put?.Metadata).toEqual({ resized: 'true' })

		expect(put?.ContentType).toBe('image/webp')

		expect(await sharp(put?.Body).metadata()).toMatchObject({
			format: 'webp',
			width: 683,
			height: 2048,
		})

		expect(sent(send, DeleteObjectCommand)).toEqual([])
	})

	it('leaves the original as the view of a photo it cannot read', async () => {
		const body = new TextEncoder().encode('not an image')

		const send = stubBucket({ body, contentType: 'image/png' })

		expect(await keepPhoto('uploads/u1/a.png')).toBe(true)

		await resizesDone()

		expect(sent(send, PutObjectCommand)).toEqual([])
	})

	it('tells a resized view from the original that stands in for one', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {})

		let view: () => Promise<unknown> = async () => ({ Metadata: {} })

		const send = stubBucket(undefined, [], (command) =>
			command instanceof HeadObjectCommand ? view() : undefined,
		)

		expect(await hasResizedView('users/u1/seen/original.jpg')).toBe(false)

		view = () => Promise.reject(new NotFound(missing))

		expect(await hasResizedView('users/u1/seen/original.jpg')).toBe(false)

		view = async () => ({ Metadata: { resized: 'true' } })

		expect(await hasResizedView('users/u1/seen/original.jpg')).toBe(true)

		// It stays resized, so the bucket isn't asked again.
		expect(await hasResizedView('users/u1/seen/original.jpg')).toBe(true)

		expect(sent(send, HeadObjectCommand)).toEqual(
			Array(3).fill({ Bucket: 'ivory-photos', Key: 'users/u1/seen/view.webp' }),
		)
	})

	it('deletes the view of a photo that was deleted during its resize', async () => {
		const body = await sharp({
			create: { width: 10, height: 10, channels: 3, background: '#808080' },
		})
			.png()
			.toBuffer()

		const send = stubBucket({ body, contentType: 'image/png' }, [], (command) =>
			command instanceof HeadObjectCommand ? Promise.reject(new NotFound(missing)) : undefined,
		)

		await keepPhoto('uploads/u1/a.png')

		await resizesDone()

		expect(sent(send, DeleteObjectCommand)).toEqual([
			{ Bucket: 'ivory-photos', Key: 'users/u1/a/view.webp' },
		])
	})

	it('resizes at most two photos at once', async () => {
		let inFlight = 0

		let most = 0

		vi.spyOn(S3Client.prototype, 'send').mockImplementation(async (command: unknown) => {
			if (!(command instanceof GetObjectCommand)) return {}

			inFlight++

			most = Math.max(most, inFlight)

			await new Promise((resolve) => setImmediate(resolve))

			inFlight--

			return { Body: { transformToByteArray: async () => new Uint8Array([1]) } }
		})

		await Promise.all(Array.from({ length: 6 }, (_, index) => keepPhoto(`uploads/u1/${index}.png`)))

		await resizesDone()

		expect(most).toBe(2)
	})

	it('keeps nothing of a photo that is not there', async () => {
		const send = stubBucket()

		expect(await keepPhoto('uploads/u1/a.jpg')).toBe(false)

		await resizesDone()

		expect(sent(send, GetObjectCommand)).toEqual([])
	})

	it('deletes each saved photo with its view', async () => {
		const send = stubBucket()

		await deletePhotos(['users/u1/a/original.jpg', 'users/u1/b/original.png'])

		expect(sent(send, DeleteObjectCommand).map((input) => (input as { Key: string }).Key)).toEqual([
			'users/u1/a/original.jpg',
			'users/u1/a/view.webp',
			'users/u1/b/original.png',
			'users/u1/b/view.webp',
		])
	})

	it('deletes at most ten objects at once', async () => {
		let inFlight = 0

		let most = 0

		vi.spyOn(S3Client.prototype, 'send').mockImplementation(async () => {
			inFlight++

			most = Math.max(most, inFlight)

			await Promise.resolve()

			inFlight--

			return {}
		})

		await deletePhotos(Array.from({ length: 30 }, (_, index) => `users/u1/${index}/original.jpg`))

		expect(most).toBe(10)
	})

	it("deletes a user's saved photos and uploads, and no one else's", async () => {
		const send = stubBucket(undefined, [
			'users/u1/a/original.jpg',
			'users/u1/a/view.webp',
			'uploads/u1/b.jpg',
			'uploads/u2/c.jpg',
		])

		await deleteUserPhotos('u1')

		expect(sent(send, DeleteObjectCommand).map((input) => (input as { Key: string }).Key)).toEqual([
			'users/u1/a/original.jpg',
			'users/u1/a/view.webp',
			'uploads/u1/b.jpg',
		])
	})

	it("counts a user's uploads and saved photos as their own, and no one else's", () => {
		expect(isOwnPhoto('u1', 'uploads/u1/a.jpg')).toBe(true)

		expect(isOwnPhoto('u1', 'users/u1/a/original.jpg')).toBe(true)

		expect(isOwnPhoto('u1', 'uploads/u2/a.jpg')).toBe(false)
	})
})
