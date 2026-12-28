import { createApp } from 'grid'
import { clientIp, isFromApp, rateLimit } from 'grid/middleware'
import type { MiddlewareHandler } from 'hono'
import { every } from 'hono/combine'
import { csrf } from 'hono/csrf'
import { banCheck, reportEvent } from 'vidar/client'

import { AuthError } from './auth/errors.ts'
import { environment } from './lib/env.ts'
import { logger } from './lib/log.ts'
import { session } from './middleware/session.ts'
import { accountRoutes } from './routes/account.ts'
import { authRoutes } from './routes/auth.ts'
import { health } from './routes/health.ts'
import { mfaRoutes } from './routes/mfa.ts'
import { mimirRoutes } from './routes/mimir.ts'
import { oauthRoutes } from './routes/oauth.ts'
import { passkeysRoutes } from './routes/passkeys.ts'
import { securityRoutes } from './routes/security.ts'
import { usersRoutes } from './routes/users.ts'

// Any site can make its visitor's browser send these to an app, such as with an
// image tag. `csrf` and the preflight stop its writes.
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Limits each address to `burst` requests, refilled at `rate` a second. Vidar,
 * once configured, bans addresses that keep hitting a limit with writes;
 * without it, both the ban check and the report do nothing.
 */
function limit(route: string, { rate, burst }: { rate: number; burst: number }): MiddlewareHandler {
	return every(
		banCheck(),
		rateLimit({
			rate,
			burst,
			onLimited: (ip, c) => {
				if (SAFE_METHODS.has(c.req.method)) return

				reportEvent({ type: 'rate_limited', ip, details: { route } })
			},
		}),
	)
}

// Midgard caches these two for hours, so they keep the default caching.
const CACHEABLE = new Set(['/auth/oauth/providers', '/auth/register/options'])

// Routes that answer the same to every caller: the health check of App Platform,
// and the two reads that Midgard prerenders at build time, with no key.
const OPEN_TO_ALL = new Set(['/api/health', ...CACHEABLE])

/**
 * Refuses a request that no Midgard app sent, so each caller goes through the
 * rules of an app. Only in production, and not on the routes in OPEN_TO_ALL.
 */
function requireApp(production: boolean): MiddlewareHandler {
	return async (c, next) => {
		if (production && !OPEN_TO_ALL.has(c.req.path) && !isFromApp(c)) {
			throw new AuthError('app_signature_required', 'Send the request through an app')
		}

		await next()
	}
}

/**
 * Marks every answer private and uncacheable unless its handler set its own
 * caching, so no answer about an account lands in a shared cache.
 */
function noStore(): MiddlewareHandler {
	return async (c, next) => {
		await next()

		if (!CACHEABLE.has(c.req.path) && !c.res.headers.has('Cache-Control')) {
			c.header('Cache-Control', 'private, no-store')
		}
	}
}

export function createBifrostApp() {
	const env = environment()

	const app = createApp({
		basePath: '/api',
		title: 'Bifrost',
		description: 'Accounts and sign-in for the Ivory Image apps.',
		logger: logger(),
	})

	// App Platform overwrites `do-connecting-ip` with the client address on every request.
	app.use(
		'*',
		clientIp({
			header: 'do-connecting-ip',
			signingKey: env.APP_SIGNING_KEY,
		}),
	)
	app.use('*', requireApp(env.NODE_ENV === 'production'))
	// Before the session, so a cross-site write is refused without a database read.
	app.use('*', csrf({ origin: env.APP_ORIGINS }))
	app.use('*', session())

	app.use('/auth/*', noStore())
	app.use('/api/users/*', noStore())
	app.use('/api/security/*', noStore())

	// Also covers `/auth/login` itself and the second step of a session, so passkey
	// sign-ins and second steps share the password budget.
	// Ten tries, then one every six seconds per address.
	const loginLimit = limit('/auth/login', { rate: 1 / 6, burst: 10 })

	app.use('/auth/login/*', loginLimit)
	app.use('/auth/session/verify/*', loginLimit)
	app.use('/auth/session/confirm', loginLimit)

	// Each start stores a state row, and each callback calls the provider and can
	// make an account. Ten tries, then one every six seconds per address.
	const oauthLimit = limit('/auth/oauth', { rate: 1 / 6, burst: 10 })

	app.use('/auth/oauth/:provider/start', oauthLimit)
	app.use('/auth/oauth/:provider/callback', oauthLimit)

	// Three accounts, then one a minute per address, so no one can fill the database.
	app.use('/auth/register', limit('/auth/register', { rate: 1 / 60, burst: 3 }))

	// Each request can send an email. Three, then one a minute per address. A
	// user also gets at most one email of each kind a minute.
	const emailLimit = limit('/auth/email', { rate: 1 / 60, burst: 3 })

	app.use('/auth/verify-email', emailLimit)
	app.use('/auth/reset-password', emailLimit)
	app.use('/auth/account/email', emailLimit)

	// Hash a new password, like a sign-in checks one.
	app.use('/auth/reset-password/confirm', loginLimit)
	app.use('/auth/account/password', loginLimit)

	// Checks a code, like a second step does.
	app.use('/auth/account/email/confirm', loginLimit)

	// Open to all, and each request reads a whole collection. A page load reads
	// two lists. Sixty, then two a second per address, as Mimir gives each user.
	app.use('/api/vinyl/collections/*', limit('/api/vinyl/collections', { rate: 2, burst: 60 }))

	return app
		.route('/auth', authRoutes)
		.route('/auth/account', accountRoutes)
		.route('/auth/passkeys', passkeysRoutes)
		.route('/auth/mfa', mfaRoutes)
		.route('/auth/oauth', oauthRoutes)
		.route('/api', health)
		.route('/api/users', usersRoutes)
		.route('/api/security', securityRoutes)
		.route('/api', mimirRoutes)
}
