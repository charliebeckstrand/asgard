import { createRoute, z } from '@hono/zod-openapi'
import { createRouter, errorResponse, jsonRequest, jsonResponse } from 'grid'
import {
	createTrip,
	listTrips,
	MAX_TRIPS,
	orderTrip,
	removeTrip,
	updateTrip,
} from '../handlers/trips.ts'
import {
	CreatedTripSchema,
	NewTripSchema,
	TripDraftSchema,
	TripListSchema,
	TripOrderSchema,
	TripSchema,
} from '../lib/schemas.ts'
import { requireRole, requireUser, type UserEnv } from '../middleware/user.ts'

const params = z.object({ id: z.string().min(1).openapi({ description: 'The id of the trip' }) })

const listTripsRoute = createRoute({
	method: 'get',
	path: '/trips',
	tags: ['Trips'],
	summary: 'List your trips',
	description: 'Newest `startsOn` first.',
	responses: {
		200: jsonResponse(TripListSchema, 'Trips'),
		401: errorResponse('Not signed in'),
	},
})

const createTripRoute = createRoute({
	method: 'post',
	path: '/trips',
	tags: ['Trips'],
	summary: 'Add a trip',
	description:
		'Adds the trip and records each stop on it, in one change. Every stop must fall in the trip’s days: 400 `visit-outside-trip` otherwise.',
	middleware: [requireRole('user')] as const,
	request: {
		body: jsonRequest(NewTripSchema),
	},
	responses: {
		201: jsonResponse(CreatedTripSchema, 'Trip added'),
		400: errorResponse(
			'Invalid trip, a stop outside its days (`visit-outside-trip`), a stop naming no place of yours (`stop-place-not-found`), or another user’s photo (`photo-not-yours`)',
		),
		401: errorResponse('Not signed in'),
		403: errorResponse('No user role, or email not verified'),
		409: errorResponse(
			`Already keeping ${MAX_TRIPS} trips (\`too-many-trips\`), or as many places or visits as allowed (\`too-many-places\`, \`too-many-visits\`), no room is left for it (\`too-many-photos\`, \`too-much-data\`), or a photo is no longer available (\`photo-missing\`)`,
		),
	},
})

const updateTripRoute = createRoute({
	method: 'put',
	path: '/trips/{id}',
	tags: ['Trips'],
	summary: 'Replace a trip',
	description: 'Keeps its id, when it was added, its visits, and their order.',
	middleware: [requireRole('user')] as const,
	request: {
		params,
		body: jsonRequest(TripDraftSchema),
	},
	responses: {
		200: jsonResponse(TripSchema, 'Trip replaced'),
		400: errorResponse('Invalid trip, or another user’s photo (`photo-not-yours`)'),
		401: errorResponse('Not signed in'),
		403: errorResponse('No user role, or email not verified'),
		404: errorResponse('No trip with that id (`trip-not-found`)'),
		409: errorResponse(
			'The new days would leave out one of its visits (`trip-days-exclude-visits`), no room is left for it (`too-many-photos`, `too-much-data`), or a photo is no longer available (`photo-missing`)',
		),
	},
})

const orderTripRoute = createRoute({
	method: 'put',
	path: '/trips/{id}/order',
	tags: ['Trips'],
	summary: 'Order the visits of a trip',
	description:
		'Replaces the trip’s `visitOrder`. An id that names no visit of the trip is left out.',
	middleware: [requireRole('user')] as const,
	request: {
		params,
		body: jsonRequest(TripOrderSchema),
	},
	responses: {
		200: jsonResponse(TripSchema, 'Visits ordered'),
		400: errorResponse('Invalid order'),
		401: errorResponse('Not signed in'),
		403: errorResponse('No user role, or email not verified'),
		404: errorResponse('No trip with that id (`trip-not-found`)'),
		409: errorResponse('No room is left for it (`too-much-data`)'),
	},
})

const removeTripRoute = createRoute({
	method: 'delete',
	path: '/trips/{id}',
	tags: ['Trips'],
	summary: 'Remove a trip',
	description: 'Its visits stay on their places, without the trip. Its photos are deleted.',
	middleware: [requireRole('user')] as const,
	request: {
		params,
	},
	responses: {
		204: { description: 'Trip removed' },
		401: errorResponse('Not signed in'),
		403: errorResponse('No user role, or email not verified'),
		404: errorResponse('No trip with that id (`trip-not-found`)'),
	},
})

const tripsRoutes = createRouter<UserEnv>()

tripsRoutes.openapi(listTripsRoute, async (c) => {
	return c.json(await listTrips(requireUser(c).id), 200)
})

tripsRoutes.openapi(createTripRoute, async (c) => {
	return c.json(await createTrip(requireUser(c).id, c.req.valid('json')), 201)
})

tripsRoutes.openapi(updateTripRoute, async (c) => {
	const { id } = c.req.valid('param')

	return c.json(await updateTrip(requireUser(c).id, id, c.req.valid('json')), 200)
})

tripsRoutes.openapi(orderTripRoute, async (c) => {
	const { id } = c.req.valid('param')

	return c.json(await orderTrip(requireUser(c).id, id, c.req.valid('json').visitIds), 200)
})

tripsRoutes.openapi(removeTripRoute, async (c) => {
	const { id } = c.req.valid('param')

	await removeTrip(requireUser(c).id, id)

	return c.body(null, 204)
})

export { tripsRoutes }
