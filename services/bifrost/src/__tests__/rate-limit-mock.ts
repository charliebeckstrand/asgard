// Used in vi.mock('grid/middleware', …) to replace `rateLimit`.

import type { Context, Next } from 'hono'

/** Each request that a rate limit saw, such as `POST /auth/login`. */
export const limited: string[] = []

/** Records the request and lets it through. */
export const rateLimit = () => async (c: Context, next: Next) => {
	limited.push(`${c.req.method} ${c.req.path}`)

	await next()
}
