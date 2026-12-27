import { startService } from 'grid/server'
import { createMimirApp } from './app.ts'
import { db } from './lib/db.ts'
import { environment } from './lib/env.ts'
import { logger } from './lib/log.ts'
import { resizesDone } from './lib/storage.ts'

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
