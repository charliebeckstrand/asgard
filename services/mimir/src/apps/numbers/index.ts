import type { App } from '../app.ts'
import { listNumbers } from './numbers.ts'
import { numbersRoutes } from './routes.ts'

export const numbers: App = { name: 'numbers', routes: numbersRoutes, exportData: listNumbers }
