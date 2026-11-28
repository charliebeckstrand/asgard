// Vidar's client for tests of the app: the ban check lets every request through.
// Use it with `vi.mock('vidar/client', () => import('../vidar-client-mock.js'))`.

import type { MiddlewareHandler } from 'hono'

export const configure = vi.fn()

export const reportEvent = vi.fn()

export function banCheck(): MiddlewareHandler {
	return async (_c, next) => {
		await next()
	}
}
