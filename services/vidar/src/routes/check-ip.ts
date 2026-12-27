import { createRoute, z } from '@hono/zod-openapi'
import { createRouter, errorResponse, jsonResponse } from 'grid'
import { IpAddressSchema } from 'skuld'
import { isIpBanned } from '../handlers/bans.js'
import { CheckIpResponseSchema } from '../lib/schemas.js'

const checkIpRoute = createRoute({
	method: 'get',
	path: '/check-ip',
	tags: ['Bans'],
	summary: 'Check if an IP is banned',
	description:
		'Returns ban status for a given IP address. Used by other services before processing requests.',
	security: [{ Bearer: [] }],
	request: {
		query: z.object({
			ip: IpAddressSchema,
		}),
	},
	responses: {
		200: jsonResponse(CheckIpResponseSchema, 'Ban check result'),
		401: errorResponse('Unauthorized'),
	},
})

export const checkIp = createRouter().openapi(checkIpRoute, async (c) => {
	const { ip } = c.req.valid('query')

	return c.json({ banned: await isIpBanned(ip) }, 200)
})
