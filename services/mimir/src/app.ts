import { createApp } from 'grid'
import { rateLimit } from 'grid/middleware'
import { bearerAuth } from 'hono/bearer-auth'
import { except } from 'hono/combine'
import { apps } from './apps/index.ts'
import { currentPath } from './apps/moved-paths.ts'
import { environment } from './lib/env.ts'
import { logger } from './lib/log.ts'
import { forwardedUser, type UserEnv, userKey } from './middleware/user.ts'
import { accountRoutes } from './routes/account.ts'
import { health } from './routes/health.ts'
import { photosRoutes } from './routes/photos.ts'

// The same base path as bifrost, which forwards each app's paths and
// `/api/photos` here unchanged, so the paths in this spec are the ones apps call.
const BASE_PATH = '/api'
const HEALTH_PATH = `${BASE_PATH}/health`

const UPLOADS_A_DAY = 300

export function createMimirApp() {
	const app = createApp<UserEnv>({
		basePath: BASE_PATH,
		title: 'Mimir',
		description: 'App data, reached through bifrost',
		logger: logger(),
	})

	// Assigned, because Hono takes this option only from an app with strict paths.
	const { getPath } = app

	Object.assign(app, { getPath: (request: Request) => currentPath(getPath(request)) })

	// Per user, not per address: Midgard's server reads for its pages, so many
	// users share its address. A page load reads a few lists, and each change is
	// one request. Sixty, then two a second.
	const limit = rateLimit({ rate: 2, burst: 60, key: userKey })

	const apiKey = bearerAuth({ token: environment().MIMIR_API_KEY })

	app.use(`${BASE_PATH}/*`, except(HEALTH_PATH, apiKey, forwardedUser(), limit))

	// Each upload URL lets the browser store 15 MB until the bucket's lifecycle
	// rule clears it a day later, so a user gets 300 a day, refilled evenly.
	app.use(
		`${BASE_PATH}/photos/uploads`,
		rateLimit({ rate: UPLOADS_A_DAY / 86_400, burst: UPLOADS_A_DAY, key: userKey }),
	)

	app.route(BASE_PATH, health)

	app.route(BASE_PATH, accountRoutes)

	app.route(BASE_PATH, photosRoutes)

	for (const { name, routes } of apps) app.route(`${BASE_PATH}/${name}`, routes)

	return app
}
