import { startService } from 'grid/server'
import { createVidarApp } from './app.js'
import { cleanExpiredBans } from './handlers/bans.js'
import { purgeOldEvents } from './handlers/events.js'
import { purgeOldThreats } from './handlers/threats.js'
import { db } from './lib/db.js'
import { environment } from './lib/env.js'
import { logger } from './lib/log.js'

// Rules look back 30 minutes at most, and the logs keep the rest, so a day of
// events is plenty. Threats are what an admin reviews, so they stay a month.
const EVENT_RETENTION_DAYS = 1
const THREAT_RETENTION_DAYS = 30

startService({
	name: 'vidar',
	fetch: createVidarApp().fetch,
	port: environment().PORT,
	docs: '/vidar/docs',
	logger: logger(),
	hourly: {
		'clean expired bans': cleanExpiredBans,
		'purge old events': () => purgeOldEvents(EVENT_RETENTION_DAYS),
		'purge old threats': () => purgeOldThreats(THREAT_RETENTION_DAYS),
	},
	onShutdown: () => db.close(),
})
