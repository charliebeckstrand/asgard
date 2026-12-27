import { createRoute, z } from '@hono/zod-openapi'
import { createRouter, errorResponse, HTTPException, jsonRequest, jsonResponse } from 'grid'
import { IdSchema, ResolveThreatSchema, ThreatListSchema, ThreatSchema } from 'skuld'
import { listThreats, setThreatResolved } from '../handlers/threats.js'

const listThreatsRoute = createRoute({
	method: 'get',
	path: '/threats',
	tags: ['Threats'],
	summary: 'List detected threats',
	description: 'Returns detected threat incidents, optionally filtered by resolution status.',
	security: [{ Bearer: [] }],
	request: {
		query: z.object({
			resolved: z.stringbool().optional().openapi({ description: 'Filter by resolved status' }),
		}),
	},
	responses: {
		200: jsonResponse(ThreatListSchema, 'List of threats'),
		401: errorResponse('Unauthorized'),
	},
})

const resolveThreatRoute = createRoute({
	method: 'patch',
	path: '/threats/{id}',
	tags: ['Threats'],
	summary: 'Resolve or reopen a threat',
	description: 'Marks a threat as handled, or reopens it.',
	security: [{ Bearer: [] }],
	request: {
		params: z.object({ id: IdSchema }),
		body: jsonRequest(ResolveThreatSchema),
	},
	responses: {
		200: jsonResponse(ThreatSchema, 'Threat updated'),
		401: errorResponse('Unauthorized'),
		404: errorResponse('Threat not found'),
	},
})

const app = createRouter()

export const threats = app
	.openapi(listThreatsRoute, async (c) => {
		const result = await listThreats(c.req.valid('query').resolved)

		return c.json(result, 200)
	})
	.openapi(resolveThreatRoute, async (c) => {
		const { id } = c.req.valid('param')
		const { resolved } = c.req.valid('json')

		const threat = await setThreatResolved(id, resolved)

		if (!threat) {
			throw new HTTPException(404, { message: `No threat found with id ${id}` })
		}

		return c.json(threat, 200)
	})
