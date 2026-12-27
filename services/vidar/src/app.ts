import { createApp } from 'grid'
import { bearerAuth } from 'hono/bearer-auth'
import { except } from 'hono/combine'

import { environment } from './lib/env.ts'
import { logger } from './lib/log.ts'
import { bans } from './routes/bans.ts'
import { checkIp } from './routes/check-ip.ts'
import { events } from './routes/events.ts'
import { health } from './routes/health.ts'
import { threats } from './routes/threats.ts'

const BASE_PATH = '/vidar'
const HEALTH_PATH = `${BASE_PATH}/health`

export function createVidarApp() {
	const app = createApp({
		basePath: BASE_PATH,
		title: 'Vidar',
		description: 'Security events, threat rules and IP bans',
		logger: logger(),
	})

	app.use(`${BASE_PATH}/*`, except(HEALTH_PATH, bearerAuth({ token: environment().VIDAR_API_KEY })))

	return app
		.route(BASE_PATH, health)
		.route(BASE_PATH, events)
		.route(BASE_PATH, checkIp)
		.route(BASE_PATH, bans)
		.route(BASE_PATH, threats)
}

export type VidarApp = ReturnType<typeof createVidarApp>
