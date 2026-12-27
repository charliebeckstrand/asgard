import { z } from '@hono/zod-openapi'

export const MAX_TEXT = 2_000

const MAX_RATING = 5

/** Photos on one visit or one vinyl record, so neither can fill its document. */
export const MAX_PHOTOS = 12

/**
 * Whether Postgres can keep a string in a JSON document. It refuses a NUL, and
 * half of a surrogate pair, such as an emoji cut in two.
 */
export const isStorable = (value: string) => value.isWellFormed() && !value.includes('\0')

export const NOT_STORABLE = 'has a character that can’t be saved.'

export const text = (field: string) =>
	z
		.string(`\`${field}\` is required.`)
		.trim()
		.min(1, `\`${field}\` is required.`)
		.max(MAX_TEXT, `\`${field}\` must be at most ${MAX_TEXT} characters.`)
		.refine(isStorable, `\`${field}\` ${NOT_STORABLE}`)

export const optionalText = (field: string) =>
	z
		.string()
		.trim()
		.max(MAX_TEXT, `\`${field}\` must be at most ${MAX_TEXT} characters.`)
		.refine(isStorable, `\`${field}\` ${NOT_STORABLE}`)
		.optional()

/** The largest photo a user can upload, in bytes. */
const MAX_PHOTO_BYTES = 15 * 1024 * 1024

/** The image types a user can upload, and the extension of each one's key. */
export const PHOTO_TYPES = {
	'image/jpeg': 'jpg',
	'image/png': 'png',
	'image/webp': 'webp',
} as const

export type PhotoType = keyof typeof PHOTO_TYPES

export const day = (field: string) => z.iso.date(`\`${field}\` must be a YYYY-MM-DD day.`)

export const createdAt = z
	.string()
	.refine((value) => !Number.isNaN(Date.parse(value)))
	.openapi({ description: 'When it was added, ISO 8601' })

const PHOTO_KEY_MESSAGE = 'A photo must be the key of an uploaded photo.'

/**
 * A photo in a draft: the key `POST /api/photos/uploads` gave for a new photo,
 * `uploads/{userId}/{uuid}.{ext}`, or the stored key of a kept one,
 * `users/{userId}/{uuid}/original.{ext}`. A document keeps keys, never URLs, so
 * a stored photo can't point anywhere else.
 */
export const PhotoKeySchema = z
	.string(PHOTO_KEY_MESSAGE)
	.regex(
		/^(users\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/original|uploads\/[0-9a-f-]{36}\/[0-9a-f-]{36})\.[a-z]{3,4}$/,
		PHOTO_KEY_MESSAGE,
	)
	.openapi({ description: 'The key `POST /api/photos/uploads` gave, or a stored photo’s key' })

export const PhotoSchema = z
	.object({
		key: z.string(),
		url: z.string().openapi({
			description: 'Reads the photo at most 2048 px on its long side, for at least 45 minutes',
		}),
		originalUrl: z.string().openapi({
			description: 'Reads the photo as it was uploaded, for at least 45 minutes',
		}),
	})
	.openapi('Photo')

export type Photo = z.infer<typeof PhotoSchema>

/** A stored photo's key. */
export const storedPhotos = z.array(z.string())

const RATING_MESSAGE = `\`rating\` must be a half step from 0 to ${MAX_RATING}.`

export const RatingSchema = z
	.number(RATING_MESSAGE)
	.multipleOf(0.5, RATING_MESSAGE)
	.min(0, RATING_MESSAGE)
	.max(MAX_RATING, RATING_MESSAGE)
	.openapi({ description: `0.5 to ${MAX_RATING} in half steps, or 0 for none` })

const SIZE_MESSAGE = '`size` must be a number of bytes.'

export const PhotoUploadRequestSchema = z
	.object({
		contentType: z.enum(Object.keys(PHOTO_TYPES) as [PhotoType, ...PhotoType[]], {
			error: '`contentType` must be image/jpeg, image/png or image/webp.',
		}),
		size: z
			.number(SIZE_MESSAGE)
			.int(SIZE_MESSAGE)
			.min(1, SIZE_MESSAGE)
			.max(MAX_PHOTO_BYTES, 'A photo can be at most 15 MB.')
			.openapi({ description: 'The size of the photo in bytes, at most 15 MB' }),
	})
	.openapi('PhotoUploadRequest')

export const PhotoUploadSchema = z
	.object({
		key: z
			.string()
			.openapi({ description: 'What a draft sends for the photo once it is uploaded' }),
		uploadUrl: z.string().openapi({
			description:
				'PUT the photo here within five minutes, with the same `content-type` and exactly `size` bytes',
		}),
	})
	.openapi('PhotoUpload')
