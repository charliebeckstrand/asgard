import { HTTPException } from 'grid'
import { type Context, Hono } from 'hono'
import { environment } from '../lib/env.ts'
import { logger } from '../lib/log.ts'
import { requireSession, type SessionEnv } from '../middleware/session.ts'

// Apps' data lives in Mimir, which stays off the internet. Bifrost checks the
// session and forwards the request unchanged, with its user and Mimir's API
// key. Mimir declares which routes need which role, and its own spec
// (services/mimir/openapi.json) describes these paths.

export const unavailable = () => new HTTPException(503, { message: 'App data is unavailable' })

// Only what a JSON API needs. Cookies stay here.
const RESPONSE_HEADERS = ['content-type', 'cache-control', 'retry-after']

const READ_TIMEOUT_MS = 10_000

// A save copies its new photos before it answers. It gets as long as Midgard's
// proxy waits (Next's default), because a save cut off here still commits in
// Mimir, and a user who tries again would store it twice.
const WRITE_TIMEOUT_MS = 30_000

type MimirRequest = { method: string; headers?: Record<string, string>; body?: ArrayBuffer }

/** Sends a request to Mimir as the user of the session, as {@link sendToMimir} does, or a 401 without one. */
export async function requestMimir(
	c: Context<SessionEnv>,
	path: string,
	init: MimirRequest,
): Promise<Response> {
	const { id, roles, is_verified } = requireSession(c).user

	return sendToMimir(c, path, {
		...init,
		headers: { ...init.headers, 'x-mimir-user': JSON.stringify({ id, roles, is_verified }) },
	})
}

/**
 * Sends a request to Mimir with this request's id, so the logs of both services
 * line up. Answers 503 when Mimir can't be reached, fails, or refuses the key.
 * Only a path that is open to all is sent with no user, so a 401 means the key
 * is wrong.
 */
async function sendToMimir(
	c: Context<SessionEnv>,
	path: string,
	init: MimirRequest,
): Promise<Response> {
	const requestId = c.get('requestId')

	const { MIMIR_URL, MIMIR_API_KEY } = environment()

	if (!MIMIR_URL || !MIMIR_API_KEY) throw unavailable()

	let res: Response

	try {
		res = await fetch(`${MIMIR_URL}${path}`, {
			method: init.method,
			headers: {
				...init.headers,
				authorization: `Bearer ${MIMIR_API_KEY}`,
				'x-request-id': requestId,
			},
			body: init.body,
			signal: AbortSignal.timeout(init.method === 'GET' ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS),
		})
	} catch (err) {
		logger().error({ err, path, requestId }, 'mimir unreachable')

		throw unavailable()
	}

	if (res.status === 401 || res.status >= 500) {
		logger().error({ status: res.status, path, requestId }, 'mimir failed')

		throw unavailable()
	}

	return res
}

/** Forwards the request with the user of the session, or a 401 without one. */
async function forward(c: Context<SessionEnv>): Promise<Response> {
	const { pathname, search } = new URL(c.req.url)

	const method = c.req.method

	const contentType = c.req.header('content-type')

	const res = await requestMimir(c, `${pathname}${search}`, {
		method,
		headers: contentType ? { 'content-type': contentType } : {},
		body: method === 'GET' || method === 'HEAD' ? undefined : await c.req.arrayBuffer(),
	})

	return withoutCookies(res)
}

/** Forwards a read that is open to all, with no user. */
async function forwardOpen(c: Context<SessionEnv>): Promise<Response> {
	const { pathname, search } = new URL(c.req.url)

	return withoutCookies(await sendToMimir(c, `${pathname}${search}`, { method: 'GET' }))
}

/** Mimir's answer as the browser gets it. */
function withoutCookies(res: Response): Response {
	const forwarded = new Headers()

	for (const name of RESPONSE_HEADERS) {
		const value = res.headers.get(name)

		if (value) forwarded.set(name, value)
	}

	return new Response(res.body, { status: res.status, headers: forwarded })
}

// The apps in Mimir, and what they share. Mimir's `/api/account` stays out: it
// deletes all of a user's data, so only `/auth/account` calls it, after a recent
// sign-in.
const FORWARDED = ['places', 'picks', 'numbers', 'vinyl', 'photos']

const mimirRoutes = new Hono<SessionEnv>()

// The vinyl collection that its owner shows to everyone. It comes before the
// app's other paths, which all need a session.
mimirRoutes.get('/vinyl/public/*', forwardOpen)

for (const name of FORWARDED) mimirRoutes.all(`/${name}/*`, forward)

export { mimirRoutes }
