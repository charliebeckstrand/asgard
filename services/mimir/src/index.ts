import { startService } from 'grid/server'
import { createMimirApp } from './app.js'
import { db } from './lib/db.js'
import { environment } from './lib/env.js'
import { logger } from './lib/log.js'
import { resizesDone } from './lib/storage.js'

startService({
	name: 'mimir',
	fetch: createMimirApp().fetch,
	port: environment().PORT,
	docs: '/api/docs',
	logger: logger(),
	onShutdown: async () => {
		await resizesDone()

		await db.close()
	},
})
