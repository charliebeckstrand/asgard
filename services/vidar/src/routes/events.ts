import { createRoute } from '@hono/zod-openapi'
import { createRouter, errorResponse, jsonRequest } from 'grid'
import { ingestEvent } from '../handlers/events.ts'
import { IngestEventSchema } from '../lib/schemas.ts'

const ingestRoute = createRoute({
	method: 'post',
	path: '/events',
	tags: ['Events'],
	summary: 'Ingest a security event',
	description:
		'Report a security event for monitoring. Events are stored and evaluated against predefined rules.',
	security: [{ Bearer: [] }],
	request: {
		body: jsonRequest(IngestEventSchema),
	},
	responses: {
		204: { description: 'Event ingested' },
		401: errorResponse('Unauthorized'),
	},
})

export const events = createRouter().openapi(ingestRoute, async (c) => {
	await ingestEvent(c.req.valid('json'))

	return c.body(null, 204)
})
