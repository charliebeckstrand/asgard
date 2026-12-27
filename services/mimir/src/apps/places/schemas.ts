import { z } from '@hono/zod-openapi'
import {
	createdAt,
	day,
	isStorable,
	MAX_PHOTOS,
	MAX_TEXT,
	NOT_STORABLE,
	optionalText,
	PhotoKeySchema,
	PhotoSchema,
	RatingSchema,
	storedPhotos,
	text,
} from '../../lib/schemas.ts'

/** Visits to one place, so a place can't fill the document. */
export const MAX_PLACE_VISITS = 200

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

const coordinate = (field: string, limit: number) => {
	const message = `\`${field}\` must be a number between -${limit} and ${limit}.`

	return z.number(message).min(-limit, message).max(limit, message)
}

/** Photos on one trip. */
const MAX_TRIP_PHOTOS = 50

/** Stops a new trip can carry. */
const MAX_STOPS = 100

/** Visits the order of a trip can name, so an order can't fill the document. */
const MAX_ORDERED_VISITS = 1_000

/** An id Mimir gave, of a place, visit or trip. */
const id = (field: string) =>
	z
		.string(`\`${field}\` is required.`)
		.min(1, `\`${field}\` is required.`)
		.max(64)
		.refine(isStorable, `\`${field}\` ${NOT_STORABLE}`)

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
