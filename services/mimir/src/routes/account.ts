import { createRoute } from '@hono/zod-openapi'
import { createRouter, errorResponse, jsonResponse } from 'grid'
import { deleteDocuments } from '../handlers/documents.ts'
import { listNumbers } from '../handlers/numbers.ts'
import { listPlaces } from '../handlers/places.ts'
import { listAllPicks } from '../handlers/predictions.ts'
import { listTrips } from '../handlers/trips.ts'
import { deleteVinyl, exportRecords, listFolders } from '../handlers/vinyl.ts'
import { AccountDataSchema } from '../lib/schemas.ts'
import { deleteUserPhotos } from '../lib/storage.ts'
import { requireUser, type UserEnv } from '../middleware/user.ts'

// Bifrost calls these itself when a user exports or deletes their account. It
// doesn't forward `/api/account`, so no app reaches them.

const getAccountDataRoute = createRoute({
	method: 'get',
	path: '/account',
	tags: ['Account'],
	summary: "Get all of a user's data",
	description: "Every app's data of the user, for their export.",
	responses: {
		200: jsonResponse(AccountDataSchema, "The user's data"),
		401: errorResponse('No user'),
	},
})

const deleteAccountDataRoute = createRoute({
	method: 'delete',
	path: '/account',
	tags: ['Account'],
	summary: "Delete all of a user's data",
	description:
		"Deletes every app's data of the user and all their photos, when their account is deleted.",
	responses: {
		204: { description: 'Data deleted' },
		401: errorResponse('No user'),
	},
})

const accountRoutes = createRouter<UserEnv>()

accountRoutes.openapi(getAccountDataRoute, async (c) => {
	const { id } = requireUser(c)

	const [places, trips, predictions, numbers, folders, records] = await Promise.all([
		listPlaces(id),
		listTrips(id),
		listAllPicks(id),
		listNumbers(id),
		listFolders(id),
		exportRecords(id),
	])

	return c.json({ places, trips, predictions, numbers, vinyl: { folders, records } }, 200)
})

accountRoutes.openapi(deleteAccountDataRoute, async (c) => {
	const { id } = requireUser(c)

	await Promise.all([deleteDocuments(id), deleteVinyl(id)])

	// After the data, so no write can save a photo this misses. A failure
	// answers 500, and bifrost keeps the account until a retry finishes.
	await deleteUserPhotos(id)

	return c.body(null, 204)
})

export { accountRoutes }
