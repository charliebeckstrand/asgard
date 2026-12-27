import { createRoute, z } from '@hono/zod-openapi'
import { createRouter } from './create-app.js'
import { jsonResponse } from './responses.js'

const HealthStatusSchema = z
	.enum(['healthy', 'degraded', 'unhealthy'])
	.openapi({ description: 'Service health status' })

const ConnectionStatusSchema = z
	.enum(['up', 'down', 'unknown'])
	.openapi({ description: 'Connection status' })

const ServiceStatusSchema = z.object({
	status: ConnectionStatusSchema,
	latency: z.number(),
})

type ServiceStatus = z.infer<typeof ServiceStatusSchema>

const HealthResponseSchema = z
	.object({
		status: HealthStatusSchema,
		version: z.string(),
		uptime: z.number(),
		services: z.record(z.string(), ServiceStatusSchema),
	})
	.openapi('HealthResponse')

// The commit the running build came from. App Platform sets COMMIT_HASH; anywhere
// else the build is local.
const version = process.env.COMMIT_HASH || 'dev'

/** Whether something the service depends on answers. */
type ServiceProbe = () => Promise<boolean>

async function runProbe(probe: ServiceProbe): Promise<ServiceStatus> {
	const start = Date.now()

	const up = await probe().catch(() => false)

	return { status: up ? 'up' : 'down', latency: Date.now() - start }
}

function aggregateStatus(services: Record<string, ServiceStatus>) {
	const statuses = Object.values(services).map((s) => s.status)

	if (statuses.every((s) => s === 'up')) return 'healthy'
	if (statuses.every((s) => s === 'down')) return 'unhealthy'

	return 'degraded'
}

/** The health check of a service and what it depends on, by name. It is unhealthy when all are down. */
export function createHealthRoute(services: Record<string, ServiceProbe>) {
	const healthRoute = createRoute({
		method: 'get',
		path: '/health',
		tags: ['System'],
		summary: 'Health check',
		description: 'Returns the health status of the service and its database',
		responses: {
			200: jsonResponse(HealthResponseSchema, 'Service is healthy or degraded'),
			503: jsonResponse(HealthResponseSchema, 'Service is unhealthy'),
		},
	})

	return createRouter().openapi(healthRoute, async (c) => {
		const entries = await Promise.all(
			Object.entries(services).map(async ([name, probe]) => [name, await runProbe(probe)] as const),
		)

		const statuses = Object.fromEntries(entries)

		const status = aggregateStatus(statuses)

		return c.json(
			{ status, version, uptime: process.uptime(), services: statuses },
			status === 'unhealthy' ? 503 : 200,
		)
	})
}
