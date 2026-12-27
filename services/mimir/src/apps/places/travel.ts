import { changeDocuments, readDocument } from '../../lib/documents.ts'
import { DataError } from '../../lib/errors.ts'
import { isRecord } from '../../lib/is-record.ts'
import { checkPhotos, deleteUnused, keepUploads, presentPhotos } from '../../lib/photos.ts'
import { savedKey } from '../../lib/storage.ts'
import {
	type Place,
	type StoredPlace,
	StoredPlaceSchema,
	type StoredTrip,
	StoredTripSchema,
	type StoredVisit,
	type Trip,
} from './schemas.ts'

/**
 * What places and trips share. A visit can name a trip, so a write of either
 * reads both documents under one lock, and the rules between them hold. Each
 * write also keeps the photos it adds and deletes the ones it leaves unused.
 */

/** The stored records of a document, or none where it doesn't exist yet. */
export function records(document: unknown): unknown[] {
	return Array.isArray(document) ? document : []
}

/** Whether a stored record carries this id, whether or not the rest of it reads. */
export function hasId(record: unknown, id: string): boolean {
	return isRecord(record) && record.id === id
}

/** The stored place under a record, or `undefined` where the record doesn't read as one. */
export function readPlace(record: unknown): StoredPlace | undefined {
	return StoredPlaceSchema.safeParse(record).data
}

/** The stored trip under a record, or `undefined` where the record doesn't read as one. */
export function readTrip(record: unknown): StoredTrip | undefined {
	return StoredTripSchema.safeParse(record).data
}

/** The stored place with this id, or `undefined` where there is none, or it doesn't read as one. */
export function findPlace(places: unknown[], id: string): StoredPlace | undefined {
	return readPlace(places.find((record) => hasId(record, id)))
}

/** The stored trip with this id, or `undefined` where there is none, or it doesn't read as one. */
export function findTrip(trips: unknown[], id: string): StoredTrip | undefined {
	return readTrip(trips.find((record) => hasId(record, id)))
}

/** The records with the one that carries the id of `next` replaced by it. */
export function replaceRecord(records: unknown[], next: StoredPlace | StoredTrip): unknown[] {
	return records.map((record) => (hasId(record, next.id) ? next : record))
}

/** Every visit to the places. */
export function allVisits(places: unknown[]): StoredVisit[] {
	return places.flatMap((record) => readPlace(record)?.visits ?? [])
}

/** Every photo key the places and trips hold, one that two records hold twice. */
function photoKeys(places: unknown[], trips: unknown[]): string[] {
	return [
		...allVisits(places).flatMap((visit) => visit.photos),
		...trips.flatMap((record) => readTrip(record)?.photos ?? []),
	]
}

/** What a change of places and trips gives back: the result, and each new document. */
type TravelChange<T> = { result: T; places?: unknown[]; trips?: unknown[] }

/** The value with each string that `keys` maps replaced, however deep. */
function replaceKeys<V>(value: V, keys: Map<string, string>): V {
	if (typeof value === 'string') return (keys.get(value) ?? value) as V

	if (Array.isArray(value)) return value.map((item) => replaceKeys(item, keys)) as V

	if (typeof value === 'object' && value !== null) {
		return Object.fromEntries(
			Object.entries(value).map(([name, item]) => [name, replaceKeys(item, keys)]),
		) as V
	}

	return value
}

/** Every photo key the user's places and trips hold now, read without the lock. */
async function heldPhotos(userId: string): Promise<string[]> {
	const [places, trips] = await Promise.all([
		readDocument(userId, 'places'),
		readDocument(userId, 'trips'),
	])

	return photoKeys(records(places), records(trips))
}

/**
 * Reads the user's places and trips, gives their records to `change`, and
 * writes the documents it gives back, in one transaction.
 *
 * `photos` are the photos of the draft, which must be the user's own. Before
 * the lock, the write keeps each new upload under its saved key (see
 * {@link keepUploads}), and stores that, so the result answers with saved keys.
 * Under the lock, a draft holds each photo by a key the documents hold, or by
 * an upload kept for it. A key that is neither is a photo gone since the
 * draft was opened, and the write is refused. Once it commits, deletes the photos
 * that the documents held before it and no place or trip holds anymore.
 */
export async function changeTravel<T>(
	userId: string,
	photos: string[],
	change: (places: unknown[], trips: unknown[]) => TravelChange<T>,
): Promise<T> {
	const kept = await keepUploads(userId, photos, () => heldPhotos(userId))

	let held: string[] = []

	let stored: string[] = []

	const result = await changeDocuments(userId, ['places', 'trips'], ([placesDoc, tripsDoc]) => {
		const places = records(placesDoc)

		const trips = records(tripsDoc)

		const changed = change(places, trips)

		held = photoKeys(places, trips)

		const drafted = photoKeys(changed.places ?? places, changed.trips ?? trips)

		const saved = new Map(drafted.map((key) => [key, savedKey(key)]))

		stored = drafted.map(savedKey)

		checkPhotos(held, stored, kept)

		return {
			result: replaceKeys(changed.result, saved),
			values: [replaceKeys(changed.places, saved), replaceKeys(changed.trips, saved)],
		}
	})

	await deleteUnused(userId, held, stored)

	return result
}

/** Whether a day falls within a trip's days. */
export function onTrip(day: string, trip: { startsOn: string; endsOn: string }): boolean {
	return day >= trip.startsOn && day <= trip.endsOn
}

/** Refuses a visit whose trip isn't one of the user's, or whose day falls outside that trip. */
export function checkVisitsOnTrips(
	visits: { visitedAt: string; tripId?: string }[],
	trips: unknown[],
): void {
	for (const visit of visits) {
		if (visit.tripId === undefined) continue

		const trip = findTrip(trips, visit.tripId)

		if (trip === undefined || !onTrip(visit.visitedAt, trip)) {
			throw new DataError(400, 'visit-outside-trip', 'A visit falls outside the days of its trip')
		}
	}
}

/** A stored place as the API answers with it. */
export async function presentPlace(place: StoredPlace): Promise<Place> {
	return {
		...place,
		visits: await Promise.all(
			place.visits.map(async (visit) => ({ ...visit, photos: await presentPhotos(visit.photos) })),
		),
	}
}

/** A stored trip as the API answers with it. */
export async function presentTrip(trip: StoredTrip): Promise<Trip> {
	return { ...trip, photos: await presentPhotos(trip.photos) }
}
