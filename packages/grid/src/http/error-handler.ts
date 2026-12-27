import { STATUS_CODES } from 'node:http'
import type { Context, Env } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { RequestLoggerEnv } from './request-logger.js'

interface ErrorNames {
	/** What went wrong, in words. Defaults to the name of the status. */
	error?: string
	/** A stable name that a client can act on without matching the message. */
	code?: string
}

export function errorBody(status: number, message: string, { error, code }: ErrorNames = {}) {
	return {
		error: error ?? STATUS_CODES[status] ?? 'Error',
		message,
		statusCode: status,
		...(code ? { code } : {}),
	}
}

export function errorHandler<E extends RequestLoggerEnv>(err: Error, c: Context<E>) {
	// Only an HTTPException is meant for the client. Another error that happens
	// to carry a `status`, such as one from an SDK, stays internal.
	if (err instanceof HTTPException) {
		const status = err.status as ContentfulStatusCode

		if (status >= 500) c.var.logger.error({ err }, 'request failed')

		// An error with a string `code`, such as an auth error, names itself so a
		// client can act on it without matching the message.
		const code = 'code' in err && typeof err.code === 'string' ? err.code : undefined

		// Hono's own middleware, such as bearerAuth, throws with no message.
		const message = err.message || (STATUS_CODES[status] ?? 'Error')

		const res = c.json(errorBody(status, message, { code }), status)

		// An exception built around a response, such as bearerAuth's, keeps its
		// headers (`WWW-Authenticate`, `Retry-After`). The body stays JSON.
		err.res?.headers.forEach((value, name) => {
			if (name !== 'content-length' && !res.headers.has(name)) res.headers.set(name, value)
		})

		return res
	}

	c.var.logger.error({ err }, 'unhandled error')

	return c.json(errorBody(500, 'An unexpected error occurred'), 500)
}

export function notFoundHandler<E extends Env>(c: Context<E>) {
	const message = `Route ${c.req.method} ${c.req.path} not found`

	return c.json(errorBody(404, message, { code: 'route_not_found' }), 404)
}
