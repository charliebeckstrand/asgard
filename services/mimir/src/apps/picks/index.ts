import type { App } from '../app.ts'
import { listAllPicks } from './picks.ts'
import { picksRoutes } from './routes.ts'

export const picks: App = { name: 'picks', routes: picksRoutes, exportData: listAllPicks }
