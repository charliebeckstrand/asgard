import { z } from '@hono/zod-openapi'
import {
	createdAt,
	day,
	MAX_PHOTOS,
	optionalText,
	PhotoKeySchema,
	PhotoSchema,
	RatingSchema,
	storedPhotos,
	text,
} from '../../lib/schemas.ts'

/** The most vinyl records one user keeps, so no account can fill the database. */
export const MAX_RECORDS = 5_000

/** The most folders one user keeps. */
export const MAX_FOLDERS = 200

/**
 * The snapshots one user keeps. Each is a copy of the whole collection, and an
 * import takes one, so a few reach back past the last imports.
 */
export const MAX_SNAPSHOTS = 5

/** Tracks of one record, past the largest box sets. */
const MAX_TRACKS = 500

/** Genres of one record. */
const MAX_GENRES = 30

/** Artists of one record, past the longest credits. */
const MAX_ARTISTS = 100

/** Discs of one record, past the largest box sets. */
const MAX_DISCS = 200

const MAX_PRICE = 1_000_000

/** Discogs numbers its releases one by one. */
const MAX_DISCOGS_ID = 2_147_483_647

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

const ArtistSchema = z
	.object({
		id: uuid('artists.id').openapi({ description: 'The artist in MusicBrainz' }),
		name: text('artists.name').openapi({ description: 'The name as `artist` writes it' }),
	})
	.openapi('VinylArtist')

/** The fields of a record beside its cover, photos and tracks, the same in a draft, a stored record and an answer. */
const recordFields = {
	title: text('title'),
	artist: text('artist').openapi({ description: 'The artists as the sleeve credits them' }),
	artistSort: optionalText('artistSort').openapi({
		description: 'The artists as a list sorts them',
		example: 'Beatles, The',
	}),
	artists: z
		.array(ArtistSchema)
		.max(MAX_ARTISTS, `A record holds at most ${MAX_ARTISTS} artists.`)
		.optional()
		.openapi({
			description:
				'The artists that `artist` names, in its order, so an app can list the records of one. A record typed by hand has none.',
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
	color: optionalText('color').openapi({
		description: 'The color of the vinyl, in words',
		example: 'Transparent red, black marble',
	}),
	pressing: optionalText('pressing').openapi({
		description: 'What else tells this pressing from the others of the album, in words',
		example: 'Record Store Day 2019, gatefold',
	}),
	genres: z.array(text('genres')).max(MAX_GENRES, `A record holds at most ${MAX_GENRES} genres.`),
	releaseId: uuid('releaseId').optional().openapi({
		description: 'The MusicBrainz release it was added from. A record typed by hand has none.',
	}),
	releaseGroupId: uuid('releaseGroupId').optional().openapi({
		description: 'The MusicBrainz release group of the release: the album of all its pressings',
	}),
	discogsId: count('discogsId', 1, MAX_DISCOGS_ID).optional().openapi({
		description:
			'The Discogs release it was imported from, so a second import of the same collection can tell it is there',
		example: 249504,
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

const ADDED_MESSAGE = '`createdAt` must be a time in UTC, such as `2019-03-12T08:21:33Z`.'

const ImportedVinylRecordSchema = NewVinylRecordSchema.extend({
	// Postgres has no year 0, which the format lets through.
	createdAt: z.iso
		.datetime(ADDED_MESSAGE)
		.refine((value) => Date.parse(value) >= 0, ADDED_MESSAGE)
		.optional()
		.openapi({
			description:
				'When the user added it to the collection it comes from, in UTC. Now, where it is left out or still to come.',
			example: '2019-03-12T08:21:33Z',
		}),
}).openapi('ImportedVinylRecord')

export type ImportedVinylRecord = z.infer<typeof ImportedVinylRecordSchema>

export const ImportVinylSchema = z
	.object({
		records: z
			.array(ImportedVinylRecordSchema)
			.max(MAX_RECORDS, `An import holds at most ${MAX_RECORDS} records.`),
	})
	.openapi('ImportVinylRecords')

export const ImportedVinylSchema = z
	.object({
		ids: z
			.array(z.string())
			.openapi({ description: 'The id of each record, in the order they were sent' }),
	})
	.openapi('ImportedVinylRecords')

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

export const TracksDraftSchema = z.object({ tracks }).openapi('VinylTracksDraft')

export type VinylTrack = z.infer<typeof TrackSchema>

const RecordTracksSchema = z
	.object({
		id: z.string().openapi({ description: 'The id of the record' }),
		tracks,
	})
	.openapi('VinylRecordTracks')

export type RecordTracks = z.infer<typeof RecordTracksSchema>

export const TracksListSchema = z
	.array(RecordTracksSchema)
	.openapi('VinylTracksList', { description: 'A record that keeps no tracks is left out' })

/**
 * What anyone sees of a record in a public collection. It names each field, so
 * a new one stays private until it is named here. What the user paid, where and
 * when, their notes and their photos are left out on purpose.
 */
const PUBLIC_FIELDS = {
	id: true,
	createdAt: true,
	folderId: true,
	title: true,
	artist: true,
	artistSort: true,
	artists: true,
	year: true,
	releasedOn: true,
	country: true,
	label: true,
	catalogNumber: true,
	barcode: true,
	format: true,
	discs: true,
	color: true,
	pressing: true,
	genres: true,
	releaseId: true,
	releaseGroupId: true,
	mediaCondition: true,
	sleeveCondition: true,
	rating: true,
	cover: true,
} as const

export const PublicVinylSummarySchema = VinylSummarySchema.pick(PUBLIC_FIELDS).openapi(
	'PublicVinylRecordSummary',
	{
		description:
			'A record of a public collection, without its tracks and without what its owner keeps to themselves. The `originalUrl` of a cover that is a photo reads its view.',
	},
)

export type PublicVinylSummary = z.infer<typeof PublicVinylSummarySchema>

export const PublicVinylListSchema = z
	.array(PublicVinylSummarySchema)
	.openapi('PublicVinylRecordList', { description: 'Newest added first' })

export const PublicVinylRecordSchema = PublicVinylSummarySchema.extend({ tracks }).openapi(
	'PublicVinylRecord',
	{ description: 'A record of a public collection with its tracks' },
)

export type PublicVinylRecord = z.infer<typeof PublicVinylRecordSchema>

/** The tracks of a row of `vinyl.records`. */
export const StoredTracksSchema = tracks

/** The `value` of a row of `vinyl.records` as a list reads it, without the tracks. */
export const StoredVinylSummarySchema = z.object({
	...recordFields,
	cover: StoredCoverSchema.optional(),
	photos: storedPhotos,
})

/** The `value` of a row of `vinyl.records`. A row whose value doesn't parse stays, unread. */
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

export const SnapshotSchema = z
	.object({
		id: z.string(),
		createdAt,
		recordCount: z.number().int().openapi({ description: 'How many records it holds' }),
	})
	.openapi('VinylSnapshot', { description: 'A copy of the whole collection' })

export type VinylSnapshot = z.infer<typeof SnapshotSchema>

export const CollectionDraftSchema = z
	.object({
		isPublic: z
			.boolean()
			.openapi({ description: 'Whether anyone who has the id sees the records' }),
	})
	.openapi('VinylCollectionDraft')

export type CollectionDraft = z.infer<typeof CollectionDraftSchema>

export const CollectionSchema = CollectionDraftSchema.extend({
	id: z.string().openapi({ description: 'Random, and the same for good' }),
}).openapi('VinylCollection', { description: 'How others reach the collection of a user' })

export type VinylCollection = z.infer<typeof CollectionSchema>

export const SnapshotListSchema = z
	.array(SnapshotSchema)
	.openapi('VinylSnapshotList', { description: 'Newest first' })
