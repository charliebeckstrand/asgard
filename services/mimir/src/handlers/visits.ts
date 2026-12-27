import type { Queryable } from 'saga'
import { DataError } from '../lib/errors.js'
import { isRecord } from '../lib/is-record.js'
import type { VisitScope, Visits } from '../lib/schemas.js'
import { changeDocument, readDocument } from './documents.js'
import { storedPlaces } from './places.js'

/**
 * The visited regions of each user, in one document beside their places. A
 * region can be visited with no place recorded in it, so this isn't derived
 * from the places.
 */

/** The most regions one user marks in each scope, so no account can fill the database. */
export const MAX_REGIONS = 1000

/** The region names in an unknown list: trimmed, unique, alphabetical. */
function names(input: unknown): string[] {
	if (!Array.isArray(input)) return []

	const trimmed = input.filter((entry) => typeof entry === 'string').map((entry) => entry.trim())

	return [...new Set(trimmed)].filter((name) => name !== '').sort((a, b) => a.localeCompare(b))
}

/** Reads a stored document as the two scopes. */
function parseVisits(input: unknown): Visits {
	const scopes = isRecord(input) ? input : {}

	return { states: names(scopes.states), countries: names(scopes.countries) }
}

/**
 * The visited regions a document holds. A user with no document has already
 * said some: a region they recorded a place in is a region they went to.
 * Nothing is written until their first change, which keeps these along with it.
 */
async function readVisits(userId: string, document: unknown, q?: Queryable): Promise<Visits> {
	if (document !== undefined) return parseVisits(document)

	const places = await storedPlaces(userId, q)

	return parseVisits({
		states: places.map((place) => place.state),
		countries: places.map((place) => place.country),
	})
}

/** Every visited region, each scope alphabetical. */
export async function listVisits(userId: string): Promise<Visits> {
	return readVisits(userId, await readDocument(userId, 'visits'))
}

/**
 * Marks one region visited or not, and answers with both scopes. Refused where
 * marking it would pass {@link MAX_REGIONS} in its scope.
 */
export function setVisit(
	userId: string,
	scope: VisitScope,
	region: string,
	visited: boolean,
): Promise<Visits> {
	return changeDocument(userId, 'visits', async (document, tx) => {
		const held = await readVisits(userId, document, tx)

		const regions = new Set(held[scope])

		if (visited && !regions.has(region) && regions.size >= MAX_REGIONS) {
			throw new DataError(
				'too-many-regions',
				`You can mark up to ${MAX_REGIONS.toLocaleString('en-US')} regions`,
			)
		}

		if (visited) regions.add(region)
		else regions.delete(region)

		const next: Visits = { ...held, [scope]: names([...regions]) }

		return { result: next, value: next }
	})
}
