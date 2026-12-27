import { z } from '@hono/zod-openapi'

const MAX_TEXT = 2_000

const MAX_RATING = 5

/** Weeks in a regular season, with room for one more. */
const MAX_WEEK = 19

/** Games in an NFL week, with room for a larger league. */
const MAX_GAMES = 32

/** The largest point spread a pick can carry, well past any NFL line. */
const MAX_LINE = 50

/** Photos on one visit or one vinyl record, so neither can fill its document. */
const MAX_PHOTOS = 12

/** Visits to one place, so a place can't fill the document. */
export const MAX_PLACE_VISITS = 200

/** Longer than any country or state name, so a region can't carry a payload. */
const MAX_REGION = 100

/**
 * Whether Postgres can keep a string in a JSON document. It refuses a NUL, and
 * half of a surrogate pair, such as an emoji cut in two.
 */
const isStorable = (value: string) => value.isWellFormed() && !value.includes('\0')

const NOT_STORABLE = 'has a character that can’t be saved.'

const text = (field: string) =>
	z
		.string(`\`${field}\` is required.`)
		.trim()
		.min(1, `\`${field}\` is required.`)
		.max(MAX_TEXT, `\`${field}\` must be at most ${MAX_TEXT} characters.`)
		.refine(isStorable, `\`${field}\` ${NOT_STORABLE}`)

const optionalText = (field: string) =>
	z
		.string()
		.trim()
		.max(MAX_TEXT, `\`${field}\` must be at most ${MAX_TEXT} characters.`)
		.refine(isStorable, `\`${field}\` ${NOT_STORABLE}`)
		.optional()

/**
 * Whether a string is an http or https address, or one typed without a scheme,
 * such as `katzs.com/menu`. Without a scheme the host needs a top-level domain,
 * which refuses other schemes (`javascript:alert(1)` leaves no valid host),
 * and it can't carry a user name, which refuses an email address.
 */
function isWebAddress(value: string): boolean {
	if (/^https?:/i.test(value)) return URL.canParse(value)

	const url = URL.parse(`https://${value}`)

	return (
		url !== null && url.username === '' && /\.(?:[a-z]{2,}|xn--[a-z0-9-]+)$/i.test(url.hostname)
	)
}

// It becomes a link in the page, so no other scheme passes. The stored text is what the user typed.
const webAddress = (field: string) =>
	z
		.string()
		.trim()
		.max(MAX_TEXT, `\`${field}\` must be at most ${MAX_TEXT} characters.`)
		.refine(
			(value) => isStorable(value) && isWebAddress(value),
			`\`${field}\` must be a web address.`,
		)

const coordinate = (field: string, limit: number) =>
	z
		.number(`\`${field}\` must be a number between -${limit} and ${limit}.`)
		.min(-limit, `\`${field}\` must be a number between -${limit} and ${limit}.`)
		.max(limit, `\`${field}\` must be a number between -${limit} and ${limit}.`)

/** Photos on one trip. */
const MAX_TRIP_PHOTOS = 50

/** Stops a new trip can carry. */
const MAX_STOPS = 100

/** Visits the order of a trip can name, so an order can't fill the document. */
const MAX_ORDERED_VISITS = 1_000

/** The largest photo a user can upload, in bytes. */
const MAX_PHOTO_BYTES = 15 * 1024 * 1024

/** The image types a user can upload, and the extension of each one's key. */
export const PHOTO_TYPES = {
	'image/jpeg': 'jpg',
	'image/png': 'png',
	'image/webp': 'webp',
} as const

export type PhotoType = keyof typeof PHOTO_TYPES

const day = (field: string) => z.iso.date(`\`${field}\` must be a YYYY-MM-DD day.`)

/** An id Mimir gave, of a place, visit or trip. */
const id = (field: string) =>
	z
		.string(`\`${field}\` is required.`)
		.min(1, `\`${field}\` is required.`)
		.max(64)
		.refine(isStorable, `\`${field}\` ${NOT_STORABLE}`)

const createdAt = z
	.string()
	.refine((value) => !Number.isNaN(Date.parse(value)))
	.openapi({ description: 'When it was added, ISO 8601' })

/**
 * A photo in a draft: the key `POST /api/photos/uploads` gave for a new photo,
 * `uploads/{userId}/{uuid}.{ext}`, or the stored key of a kept one,
 * `users/{userId}/{uuid}/original.{ext}`. A document keeps keys, never URLs, so
 * a stored photo can't point anywhere else.
 */
const PhotoKeySchema = z
	.string('A photo must be the key of an uploaded photo.')
	.regex(
		/^(users\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/original|uploads\/[0-9a-f-]{36}\/[0-9a-f-]{36})\.[a-z]{3,4}$/,
		'A photo must be the key of an uploaded photo.',
	)
	.openapi({ description: 'The key `POST /api/photos/uploads` gave, or a stored photo’s key' })

const PhotoSchema = z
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
const storedPhotos = z.array(z.string())

const LocationSchema = z
	.object({
		address: text('address').openapi({ description: 'The address on one line' }),
		city: optionalText('city'),
		state: optionalText('state').openapi({
			description:
				'The state the geocoder named, for places the map outline leaves out and for the state filter',
		}),
		country: optionalText('country').openapi({
			description: 'The country the geocoder named, for the country filter',
		}),
		latitude: coordinate('latitude', 90),
		longitude: coordinate('longitude', 180),
	})
	.openapi('Location')

/**
 * The location of a trip itself. A trip's places say where it goes, so a new
 * trip has none. An older trip keeps the one it was given.
 */
const TripLocationSchema = LocationSchema.partial()
	.extend({
		address: text('address').optional().openapi({
			description:
				'The address of the location that an older trip has of its own, on one line. It comes with a latitude and a longitude, or not at all. A new trip has none: its places say where it goes.',
		}),
	})
	.openapi('TripLocation')

const wholeLocation = (trip: z.infer<typeof TripLocationSchema>) =>
	new Set([trip.address, trip.latitude, trip.longitude].map((part) => part === undefined)).size ===
	1

const WHOLE_LOCATION = {
	message: '`address`, `latitude` and `longitude` go together.',
	path: ['address'],
}

const PlaceCategorySchema = z
	.enum(['food', 'entertainment', 'nature', 'shopping', 'other'], {
		error: '`category` is not one of the known categories.',
	})
	.openapi('PlaceCategory')

const RATING_MESSAGE = `\`rating\` must be a half step from 0 to ${MAX_RATING}.`

const RatingSchema = z
	.number(RATING_MESSAGE)
	.multipleOf(0.5, RATING_MESSAGE)
	.min(0, RATING_MESSAGE)
	.max(MAX_RATING, RATING_MESSAGE)
	.openapi({ description: `0.5 to ${MAX_RATING} in half steps, or 0 for none` })

/** The fields of a visit beside its id and photos, the same in a draft and in a stored visit. */
const visitFields = {
	visitedAt: day('visitedAt').openapi({
		description: 'The day of the visit',
		example: '2026-09-27',
	}),
	rating: RatingSchema,
	review: optionalText('review'),
	tripId: id('tripId').optional().openapi({
		description: "The user's trip the visit was part of. `visitedAt` must fall in its days.",
	}),
}

const VisitDraftSchema = z
	.object({
		id: id('id').optional().openapi({
			description: 'The id of a stored visit, kept on a write. Mimir gives a new visit its id.',
		}),
		...visitFields,
		photos: z
			.array(PhotoKeySchema)
			.max(MAX_PHOTOS, `A visit holds at most ${MAX_PHOTOS} photos.`)
			.openapi({ description: 'Pictures of the visit, in the order the user put them' }),
	})
	.openapi('VisitDraft')

const VisitSchema = z
	.object({ id: z.string(), ...visitFields, photos: z.array(PhotoSchema) })
	.openapi('Visit')

const StoredVisitSchema = z.object({ id: z.string().min(1), ...visitFields, photos: storedPhotos })

export type StoredVisit = z.infer<typeof StoredVisitSchema>

/** The fields a place carries beside its location and visits, the same in a draft and in a stored place. */
const placeFields = {
	name: text('name').openapi({ description: 'The business or place name' }),
	category: PlaceCategorySchema,
	url: webAddress('url').optional().openapi({
		description:
			'The website, as the user typed it. It can leave out the scheme, and a link to it then opens `https://`',
		example: 'katzs.com',
	}),
}

export const PlaceDraftSchema = LocationSchema.extend({
	...placeFields,
	visits: z
		.array(VisitDraftSchema)
		.min(1, 'A place needs at least one visit.')
		.max(MAX_PLACE_VISITS, `A place holds at most ${MAX_PLACE_VISITS} visits.`)
		.refine((visits) => {
			const ids = visits.flatMap((visit) => (visit.id === undefined ? [] : [visit.id]))

			return new Set(ids).size === ids.length
		}, 'Each visit needs its own id.'),
}).openapi('PlaceDraft')

export type PlaceDraft = z.infer<typeof PlaceDraftSchema>

export const PlaceSchema = LocationSchema.extend({
	id: z.string(),
	createdAt,
	...placeFields,
	visits: z.array(VisitSchema).openapi({ description: 'Newest visit first' }),
}).openapi('Place')

export type Place = z.infer<typeof PlaceSchema>

/** A place as the document keeps it. A record that doesn't parse stays in the document unread. */
export const StoredPlaceSchema = LocationSchema.extend({
	id: z.string().min(1),
	createdAt,
	...placeFields,
	visits: z.array(StoredVisitSchema).min(1),
})

export type StoredPlace = z.infer<typeof StoredPlaceSchema>

export const PlaceListSchema = z.array(PlaceSchema).openapi('PlaceList')

const tripFields = {
	name: text('name').openapi({ description: 'What the user calls the trip' }),
	startsOn: day('startsOn').openapi({
		description: 'The first day of the trip',
		example: '2026-09-25',
	}),
	endsOn: day('endsOn').openapi({
		description: 'The last day of the trip, on or after `startsOn`',
		example: '2026-09-28',
	}),
}

/** The order of a trip's visits, the same in an answer and in a stored trip. No draft carries it. */
const visitOrder = z.array(z.string()).optional().openapi({
	description:
		'The ids of the trip’s visits in the order the user put them, for the visits of one day. It can name a visit that has left the trip, and leave out one that joined since.',
})

const daysInOrder = (trip: { startsOn: string; endsOn: string }) => trip.endsOn >= trip.startsOn

const DAYS_IN_ORDER = { message: '`endsOn` must be on or after `startsOn`.', path: ['endsOn'] }

export const TripDraftSchema = TripLocationSchema.extend({
	...tripFields,
	photos: z
		.array(PhotoKeySchema)
		.max(MAX_TRIP_PHOTOS, `A trip holds at most ${MAX_TRIP_PHOTOS} photos.`)
		.openapi({ description: 'Pictures of the trip, in the order the user put them' }),
})
	.refine(daysInOrder, DAYS_IN_ORDER)
	.refine(wholeLocation, WHOLE_LOCATION)
	.openapi('TripDraft')

export type TripDraft = z.infer<typeof TripDraftSchema>

export const TripSchema = TripLocationSchema.extend({
	id: z.string(),
	createdAt,
	...tripFields,
	photos: z.array(PhotoSchema),
	visitOrder,
}).openapi('Trip')

export type Trip = z.infer<typeof TripSchema>

export const StoredTripSchema = TripLocationSchema.extend({
	id: z.string().min(1),
	createdAt,
	...tripFields,
	photos: storedPhotos,
	visitOrder,
})

export type StoredTrip = z.infer<typeof StoredTripSchema>

export const TripListSchema = z
	.array(TripSchema)
	.openapi('TripList', { description: 'Newest `startsOn` first' })

export const TripOrderSchema = z
	.object({
		visitIds: z
			.array(id('visitIds'))
			.max(MAX_ORDERED_VISITS, `An order names at most ${MAX_ORDERED_VISITS} visits.`)
			.openapi({ description: 'The ids of visits of the trip, first to last' }),
	})
	.openapi('TripOrder')

const TripStopSchema = z
	.union([
		z.object({
			placeId: id('placeId').openapi({ description: 'A stored place the visit is added to' }),
			visit: VisitDraftSchema,
		}),
		z.object({
			place: PlaceDraftSchema.refine(
				(place) => place.visits.length === 1,
				'A new place on a trip has one visit.',
			),
		}),
	])
	.openapi('TripStop', {
		description:
			'A visit to a stored place, or a new place with its one visit. Mimir sets the visit’s `tripId`. A visit with the `id` of one of the place’s visits replaces it.',
	})

export type TripStop = z.infer<typeof TripStopSchema>

export const NewTripSchema = TripDraftSchema.extend({
	stops: z
		.array(TripStopSchema)
		.max(MAX_STOPS, `A new trip holds at most ${MAX_STOPS} stops.`)
		.optional(),
}).openapi('NewTrip')

export type NewTrip = z.infer<typeof NewTripSchema>

export const CreatedTripSchema = z
	.object({
		trip: TripSchema,
		places: PlaceListSchema.openapi({ description: 'The places the stops added or changed' }),
	})
	.openapi('CreatedTrip')

export const PhotoUploadRequestSchema = z
	.object({
		contentType: z.enum(Object.keys(PHOTO_TYPES) as [PhotoType, ...PhotoType[]], {
			error: '`contentType` must be image/jpeg, image/png or image/webp.',
		}),
		size: z
			.number('`size` must be a number of bytes.')
			.int('`size` must be a number of bytes.')
			.min(1, '`size` must be a number of bytes.')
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

export const VisitScopeSchema = z
	.enum(['states', 'countries'], { error: '`scope` must be `states` or `countries`.' })
	.openapi({
		description:
			'The atlas a region is named by. Kept apart because names collide: Georgia is a state and a country.',
	})

export type VisitScope = z.infer<typeof VisitScopeSchema>

export const VisitsSchema = z
	.object({
		states: z.array(z.string()),
		countries: z.array(z.string()),
	})
	.openapi('Visits')

export type Visits = z.infer<typeof VisitsSchema>

export const RegionSchema = z
	.string()
	.trim()
	.min(1, '`region` is required.')
	.max(MAX_REGION, `\`region\` must be at most ${MAX_REGION} characters.`)
	.refine(isStorable, `\`region\` ${NOT_STORABLE}`)

export const SetVisitSchema = z
	.object({ visited: z.boolean('`visited` must be a boolean.') })
	.openapi('SetVisit')

/** An id of the scoreboard feed, such as a game or a team. Short, so a pick can't carry a payload. */
const FeedIdSchema = z
	.string()
	.regex(/^[A-Za-z0-9_-]{1,32}$/, 'An id must be 1 to 32 letters, digits, `_` or `-`.')

export const SeasonSchema = z.coerce
	.number('`season` must be a year.')
	.int('`season` must be a year.')
	.min(2000, '`season` must be a year.')
	.max(2100, '`season` must be a year.')
	.openapi({ description: 'The year the season starts in', example: 2026 })

export const WeekSchema = z.coerce
	.number('`week` must be a week number.')
	.int('`week` must be a week number.')
	.min(1, '`week` must be a week number.')
	.max(MAX_WEEK, '`week` must be a week number.')
	.openapi({ description: 'The week of the regular season, from 1', example: 5 })

/**
 * One pick: the picked team, and the point spread of that team when the pick
 * was saved. The line is `null` when the sportsbooks had no line yet, and the
 * picks app then scores the pick on the closing line.
 */
const PickSchema = z.object({
	team: FeedIdSchema,
	line: z
		.number('`line` must be a number or null.')
		.min(-MAX_LINE, `\`line\` must be within ${MAX_LINE} points.`)
		.max(MAX_LINE, `\`line\` must be within ${MAX_LINE} points.`)
		.nullable(),
})

export const WeekPicksSchema = z
	.record(FeedIdSchema, PickSchema)
	.refine(
		(picks) => Object.keys(picks).length <= MAX_GAMES,
		`A week holds at most ${MAX_GAMES} picks.`,
	)
	.openapi('WeekPicks', {
		description: 'The pick of each game id: the picked team and its line when it was saved',
	})

export type WeekPicks = z.infer<typeof WeekPicksSchema>

export const SeasonPicksSchema = z
	.record(z.string(), WeekPicksSchema)
	.openapi('SeasonPicks', { description: 'The picks of each week with any, by week number' })

export type SeasonPicks = z.infer<typeof SeasonPicksSchema>

export const SavePicksSchema = z.object({ picks: WeekPicksSchema }).openapi('SavePicks')

/** The highest score of a numbers run: every slot filled. */
export const MAX_SCORE = 20

const NumbersModeSchema = z
	.enum(['solo', 'vsCpu'], '`mode` must be `solo` or `vsCpu`.')
	.openapi({ description: 'The mode of the run' })

export type NumbersMode = z.infer<typeof NumbersModeSchema>

const SCORE_MESSAGE = `\`score\` must be a whole number from 0 to ${MAX_SCORE}.`

const ScoreSchema = z
	.number(SCORE_MESSAGE)
	.int(SCORE_MESSAGE)
	.min(0, SCORE_MESSAGE)
	.max(MAX_SCORE, SCORE_MESSAGE)

export const NumbersResultSchema = z
	.object({
		seed: z
			.string('`seed` must be 1 to 32 lower-case letters and digits.')
			.regex(/^[a-z0-9]{1,32}$/, '`seed` must be 1 to 32 lower-case letters and digits.'),
		score: ScoreSchema,
		mode: NumbersModeSchema,
		beatCpu: z.boolean('`beatCpu` must be true or false.').optional().openapi({
			description:
				'Whether a vs CPU run ended with more slots filled than the CPU, for the share of wins. A solo run ignores it.',
		}),
	})
	.openapi('NumbersResult', {
		description: 'One finished run: a bust, a win, or a reset after the first placement',
	})

export type NumbersResult = z.infer<typeof NumbersResultSchema>

const ScoreCountsSchema = z
	.array(z.number().int().min(0))
	.length(MAX_SCORE + 1)
	.openapi({ description: 'How many runs ended on each score, from 0 to 20' })

/** The results of one mode as Mimir keeps them. */
export const StoredNumbersModeSchema = z.object({
	scores: ScoreCountsSchema,
	cpu: z
		.object({ played: z.number().int().min(0), beat: z.number().int().min(0) })
		.optional()
		.openapi({
			description:
				'Vs CPU only: the runs that came with `beatCpu`, from 2026-11-16, and the runs of those that beat the CPU',
		}),
	seeds: z.array(z.string()).optional().openapi({
		description:
			'The seed of each counted run, from 2026-11-18. A later run of one of these seeds is a replay, and counts nowhere.',
	}),
})

export type StoredNumbersMode = z.infer<typeof StoredNumbersModeSchema>

const StoredNumbersSchema = z
	.object({ solo: StoredNumbersModeSchema, vsCpu: StoredNumbersModeSchema })
	.openapi('StoredNumbers', { description: 'The results of the numbers app, by mode' })

export type StoredNumbers = z.infer<typeof StoredNumbersSchema>

const NumbersModeStatsSchema = z
	.object({
		played: z.number().int().openapi({ description: 'The counted runs' }),
		wins: z.number().int().openapi({ description: 'The runs that filled all 20 slots' }),
		best: z.number().int().nullable().openapi({ description: 'The highest score, or none' }),
		average: z.number().nullable().openapi({ description: 'The mean score, or none' }),
		scores: ScoreCountsSchema,
		winRate: z.number().nullable().openapi({
			description:
				'Vs CPU only: the share, from 0 to 1, of the runs that beat the CPU, of the runs since Mimir counts the outcome (2026-11-16). None for solo, and none before the first such run.',
		}),
	})
	.openapi('NumbersModeStats')

export type NumbersModeStats = z.infer<typeof NumbersModeStatsSchema>

export const NumbersStatsSchema = z
	.object({ solo: NumbersModeStatsSchema, vsCpu: NumbersModeStatsSchema })
	.openapi('NumbersStats', { description: 'The stats of each mode' })

export type NumbersStats = z.infer<typeof NumbersStatsSchema>

/** The most vinyl records one user keeps, so no account can fill the database. */
export const MAX_RECORDS = 5_000

/** The most folders one user keeps. */
export const MAX_FOLDERS = 200

/** Tracks of one record, past the largest box sets. */
const MAX_TRACKS = 500

/** Genres of one record. */
const MAX_GENRES = 30

/** Discs of one record, past the largest box sets. */
const MAX_DISCS = 200

const MAX_PRICE = 1_000_000

const uuid = (field: string) => z.uuid(`\`${field}\` must be an id.`)

const count = (field: string, min: number, max: number) =>
	z
		.number(`\`${field}\` must be a whole number from ${min} to ${max}.`)
		.int(`\`${field}\` must be a whole number from ${min} to ${max}.`)
		.min(min, `\`${field}\` must be a whole number from ${min} to ${max}.`)
		.max(max, `\`${field}\` must be a whole number from ${min} to ${max}.`)

/** The condition of a record or a sleeve, on the Goldmine scale. */
const GradeSchema = z
	.enum(['M', 'NM', 'VG+', 'VG', 'G+', 'G', 'F', 'P'], {
		error: 'A condition must be M, NM, VG+, VG, G+, G, F or P.',
	})
	.openapi('VinylGrade', {
		description:
			'The Goldmine scale: mint, near mint, very good plus, very good, good plus, good, fair, poor',
	})

/**
 * The covers that the Cover Art Archive holds, by MusicBrainz id. A record
 * keeps an id or a photo's key, never a URL, so a cover can't point anywhere else.
 */
const archiveCovers = [
	z.object({ kind: z.literal('release'), id: uuid('cover.id') }),
	z.object({ kind: z.literal('release-group'), id: uuid('cover.id') }),
] as const

const COVER = {
	description:
		'The front cover: of a MusicBrainz release or release group in the Cover Art Archive, or a photo. A record without one has a plain sleeve.',
}

const CoverDraftSchema = z
	.discriminatedUnion(
		'kind',
		[...archiveCovers, z.object({ kind: z.literal('photo'), key: PhotoKeySchema })],
		{ error: '`cover` must be a release, a release group or a photo.' },
	)
	.openapi('VinylCoverDraft', COVER)

const CoverSchema = z
	.discriminatedUnion('kind', [
		...archiveCovers,
		PhotoSchema.extend({ kind: z.literal('photo') }).openapi('VinylPhotoCover'),
	])
	.openapi('VinylCover', COVER)

const StoredCoverSchema = z.discriminatedUnion('kind', [
	...archiveCovers,
	z.object({ kind: z.literal('photo'), key: z.string() }),
])

const TrackSchema = z
	.object({
		position: text('position').openapi({ description: 'The side and number', example: 'A1' }),
		title: text('title'),
		seconds: count('seconds', 0, 86_400).optional(),
	})
	.openapi('VinylTrack')

/** The fields of a record beside its cover, photos and tracks, the same in a draft, a stored record and an answer. */
const recordFields = {
	title: text('title'),
	artist: text('artist').openapi({ description: 'The artists as the sleeve credits them' }),
	artistSort: optionalText('artistSort').openapi({
		description: 'The artists as a list sorts them',
		example: 'Beatles, The',
	}),
	year: count('year', 1800, 2100).optional().openapi({
		description: 'The year the album first came out',
	}),
	releasedOn: z
		.string()
		.regex(
			/^\d{4}(-\d{2}(-\d{2})?)?$/,
			'`releasedOn` must be a year, a year and month, or a YYYY-MM-DD day.',
		)
		.optional()
		.openapi({
			description: 'When this pressing came out, as much of the date as is known',
			example: '1977-02',
		}),
	country: optionalText('country').openapi({
		description: 'Where this pressing came out, by its MusicBrainz code: `US`, or `XE` for Europe',
	}),
	label: optionalText('label'),
	catalogNumber: optionalText('catalogNumber').openapi({
		description: 'The number on the spine',
		example: 'BSK 3010',
	}),
	barcode: optionalText('barcode'),
	format: z
		.enum(['12-inch', '10-inch', '7-inch', 'other'], {
			error: '`format` must be `12-inch`, `10-inch`, `7-inch` or `other`.',
		})
		.optional()
		.openapi({ description: 'The size of the disc, where it is known' }),
	discs: count('discs', 1, MAX_DISCS).optional(),
	genres: z.array(text('genres')).max(MAX_GENRES, `A record holds at most ${MAX_GENRES} genres.`),
	releaseId: uuid('releaseId').optional().openapi({
		description: 'The MusicBrainz release it was added from. A record typed by hand has none.',
	}),
	releaseGroupId: uuid('releaseGroupId').optional().openapi({
		description: 'The MusicBrainz release group of the release: the album of all its pressings',
	}),
	mediaCondition: GradeSchema.optional(),
	sleeveCondition: GradeSchema.optional(),
	purchasedOn: day('purchasedOn').optional(),
	price: z
		.object({
			amount: z
				.number(`\`amount\` must be a number from 0 to ${MAX_PRICE}.`)
				.min(0, `\`amount\` must be a number from 0 to ${MAX_PRICE}.`)
				.max(MAX_PRICE, `\`amount\` must be a number from 0 to ${MAX_PRICE}.`),
			currency: z
				.string('`currency` must be an ISO 4217 code.')
				.regex(/^[A-Z]{3}$/, '`currency` must be an ISO 4217 code.')
				.openapi({ example: 'USD' }),
		})
		.optional()
		.openapi({ description: 'What the user paid' }),
	store: optionalText('store').openapi({ description: 'Where the user bought it' }),
	rating: RatingSchema,
	notes: optionalText('notes'),
}

const tracks = z
	.array(TrackSchema)
	.max(MAX_TRACKS, `A record holds at most ${MAX_TRACKS} tracks.`)
	.openapi({ description: 'In the order of the sides' })

export const VinylDraftSchema = z
	.object({
		...recordFields,
		tracks,
		cover: CoverDraftSchema.optional(),
		photos: z
			.array(PhotoKeySchema)
			.max(MAX_PHOTOS, `A record holds at most ${MAX_PHOTOS} photos.`)
			.openapi({
				description: 'Pictures of the user’s copy, in the order they put them. Apart from `cover`',
			}),
	})
	.openapi('VinylRecordDraft')

export type VinylDraft = z.infer<typeof VinylDraftSchema>

export const NewVinylRecordSchema = VinylDraftSchema.extend({
	folderId: uuid('folderId').optional().openapi({ description: 'The folder it goes in' }),
}).openapi('NewVinylRecord')

export type NewVinylRecord = z.infer<typeof NewVinylRecordSchema>

const VinylSummarySchema = z
	.object({
		id: z.string(),
		createdAt,
		folderId: z.string().optional().openapi({ description: 'The folder it is in, if any' }),
		...recordFields,
		cover: CoverSchema.optional(),
		photos: z.array(PhotoSchema),
	})
	.openapi('VinylRecordSummary', { description: 'A record without its tracks' })

export type VinylSummary = z.infer<typeof VinylSummarySchema>

export const VinylListSchema = z
	.array(VinylSummarySchema)
	.openapi('VinylRecordList', { description: 'Newest added first' })

export const VinylRecordSchema = VinylSummarySchema.extend({ tracks }).openapi('VinylRecord', {
	description: 'A record with its tracks',
})

export type VinylRecord = z.infer<typeof VinylRecordSchema>

/** The `value` of a row of `vinyl_records` as a list reads it, without the tracks. */
export const StoredVinylSummarySchema = z.object({
	...recordFields,
	cover: StoredCoverSchema.optional(),
	photos: storedPhotos,
})

/** The `value` of a row of `vinyl_records`. A row whose value doesn't parse stays, unread. */
export const StoredVinylRecordSchema = StoredVinylSummarySchema.extend({ tracks })

export type StoredVinylRecord = z.infer<typeof StoredVinylRecordSchema>

const recordIds = (field: string) =>
	z
		.array(uuid(field))
		.max(MAX_RECORDS, `\`${field}\` names at most ${MAX_RECORDS} records.`)
		.openapi({ description: 'Records of yours. An id that names none is left out.' })

export const MoveVinylSchema = z
	.object({
		ids: recordIds('ids'),
		folderId: uuid('folderId').nullable().openapi({ description: '`null` for no folder' }),
	})
	.openapi('MoveVinylRecords')

export const RemoveVinylSchema = z.object({ ids: recordIds('ids') }).openapi('RemoveVinylRecords')

/** Longer than any name a menu can show. */
const MAX_FOLDER_NAME = 100

export const FolderDraftSchema = z
	.object({
		name: text('name').max(
			MAX_FOLDER_NAME,
			`\`name\` must be at most ${MAX_FOLDER_NAME} characters.`,
		),
	})
	.openapi('VinylFolderDraft')

export const NewFolderSchema = FolderDraftSchema.extend({
	recordIds: recordIds('recordIds').optional().openapi({
		description: 'Records that move into the new folder. An id that names none is left out.',
	}),
}).openapi('NewVinylFolder')

export type NewFolder = z.infer<typeof NewFolderSchema>

export const FolderSchema = z.object({ id: z.string(), name: z.string() }).openapi('VinylFolder')

export type VinylFolder = z.infer<typeof FolderSchema>

export const FolderListSchema = z
	.array(FolderSchema)
	.openapi('VinylFolderList', { description: 'In the order the user put them' })

export const FolderOrderSchema = z
	.object({
		ids: z
			.array(uuid('ids'))
			.max(MAX_FOLDERS, `An order names at most ${MAX_FOLDERS} folders.`)
			.openapi({ description: 'The ids of your folders, first to last' }),
	})
	.openapi('VinylFolderOrder')

export const AccountDataSchema = z
	.object({
		places: PlaceListSchema,
		visits: VisitsSchema,
		trips: TripListSchema,
		predictions: z.record(z.string(), SeasonPicksSchema).openapi({
			description: 'The NFL picks, by season',
		}),
		numbers: StoredNumbersSchema,
		vinyl: z.object({ folders: FolderListSchema, records: z.array(VinylRecordSchema) }),
	})
	.openapi('AccountData')
