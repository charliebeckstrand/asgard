import { type ServerType, serve } from '@hono/node-server'
import type { Logger } from '../log/logger.ts'
import { setupLifecycle } from './lifecycle.ts'

interface ServiceOptions {
	/** What the start-up log line calls the service. */
	name: string
	fetch: Parameters<typeof serve>[0]['fetch']
	port: number
	/** The path of the API docs, for the start-up log line. */
	docs: string
	logger: Logger
	/**
	 * What to clean up, by what each task does, such as `delete old sessions`.
	 * Runs on start and then every hour. Each task runs on its own, so one failure
	 * doesn't stop the others, and is logged as `failed to <name>`.
	 */
	hourly?: Record<string, () => Promise<unknown>>
	/** Runs after the last request, to close what the service holds open. */
	onShutdown: () => Promise<void>
}

const HOUR_MS = 3_600_000

/** Starts a service: its server, its hourly tasks, and a clean shutdown of both. */
export function startService(options: ServiceOptions): ServerType {
	const { name, fetch, port, docs, logger, hourly = {}, onShutdown } = options

	function runTasks() {
		for (const [task, run] of Object.entries(hourly)) {
			run().catch((err: unknown) => {
				logger.error({ err }, `failed to ${task}`)
			})
		}
	}

	// Also on start, so deploys more often than hourly don't skip them.
	runTasks()

	const timer = setInterval(runTasks, HOUR_MS)

	const server = serve({ fetch, port }, (info) => {
		logger.info({ port: info.port, docs }, `${name} listening on http://localhost:${info.port}`)
	})

	setupLifecycle({
		server,
		logger,
		onShutdown: async () => {
			clearInterval(timer)

			await onShutdown()
		},
	})

	return server
}
