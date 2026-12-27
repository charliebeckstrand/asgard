import { createRoute, z } from '@hono/zod-openapi'
import { createRouter, errorResponse, jsonResponse } from 'grid'
import { apps } from '../apps/index.ts'
import { db } from '../lib/db.ts'
import { deleteDocuments } from '../lib/documents.ts'
import { deleteUserPhotos } from '../lib/storage.ts'
import { requireUser, type UserEnv } from '../middleware/user.ts'

// Bifrost calls these itself when a user exports or deletes their account. It
// doesn't forward `/api/account`, so no app reaches them.

const AccountDataSchema = z
	.record(z.string(), z.unknown())
	.openapi('AccountData', { description: 'What each app keeps about the user, by the app’s name' })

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

	const data = await Promise.all(
		apps.map(async ({ name, exportData }) => [name, await exportData(id)] as const),
	)

	return c.json(Object.fromEntries(data), 200)
})

accountRoutes.openapi(deleteAccountDataRoute, async (c) => {
	const { id } = requireUser(c)

	await db.tx(async (tx) => {
		await deleteDocuments(id, tx)

		for (const app of apps) await app.deleteData?.(id, tx)
	})

	// After the data, so no write can save a photo this misses. A failure
	// answers 500, and bifrost keeps the account until a retry finishes.
	await deleteUserPhotos(id)

	return c.body(null, 204)
})

export { accountRoutes }
