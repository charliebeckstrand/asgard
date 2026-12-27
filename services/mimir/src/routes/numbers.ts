import { createRoute } from '@hono/zod-openapi'
import { createRouter, errorResponse, jsonRequest, jsonResponse } from 'grid'
import { readNumbersStats, recordNumbersResult } from '../handlers/numbers.ts'
import { NumbersResultSchema, NumbersStatsSchema } from '../lib/schemas.ts'
import { requireRole, requireUser, type UserEnv } from '../middleware/user.ts'

const getStatsRoute = createRoute({
	method: 'get',
	path: '/games/numbers/stats',
	tags: ['Numbers'],
	summary: 'Get your numbers stats',
	description: 'The stats of each mode.',
	responses: {
		200: jsonResponse(NumbersStatsSchema, 'Stats'),
		401: errorResponse('Not signed in'),
	},
})

const recordResultRoute = createRoute({
	method: 'post',
	path: '/games/numbers/results',
	tags: ['Numbers'],
	summary: 'Count a finished run',
	description:
		'Only the first run of each seed counts in each mode. A replay, a later run of a seed, changes no stat, and the answer is the stats as they were.',
	middleware: [requireRole('user')] as const,
	request: {
		body: jsonRequest(NumbersResultSchema),
	},
	responses: {
		200: jsonResponse(NumbersStatsSchema, 'The new stats'),
		400: errorResponse('Invalid result'),
		401: errorResponse('Not signed in'),
		403: errorResponse('No user role, or email not verified'),
		409: errorResponse('No room is left for it (`too-much-data`)'),
	},
})

const numbersRoutes = createRouter<UserEnv>()

numbersRoutes.openapi(getStatsRoute, async (c) => {
	return c.json(await readNumbersStats(requireUser(c).id), 200)
})

numbersRoutes.openapi(recordResultRoute, async (c) => {
	return c.json(await recordNumbersResult(requireUser(c).id, c.req.valid('json')), 200)
})

export { numbersRoutes }
