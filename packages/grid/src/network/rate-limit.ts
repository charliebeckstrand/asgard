import type { Context, MiddlewareHandler } from 'hono'
import { HTTPException } from 'hono/http-exception'

import { getClientNetwork } from './ip.js'

export interface RateLimitOptions {
	/** Tokens refilled per second */
	rate: number
	/** Maximum bucket size / burst capacity */
	burst: number
	/**
	 * What each bucket belongs to. Defaults to the client's network (an IPv4
	 * address, or an IPv6 /64), which needs the clientIp middleware.
	 */
	key?: (c: Context) => string
	/** Called with the key and the request each time one is turned away */
	onLimited?: (key: string, c: Context) => void
}

interface TokenBucket {
	/** Consume one token for the given key. Returns false when the bucket is empty. */
	consume(key: string): boolean
}

interface BucketEntry {
	tokens: number
	lastRefill: number
}

const SWEEP_INTERVAL_MS = 300_000 // 5 minutes

/**
 * The most keys a bucket keeps. Past it, the key idle longest goes first, so a
 * flood of new keys can't grow the process without bound.
 */
export const MAX_KEYS = 50_000

export function createTokenBucket({ rate, burst }: { rate: number; burst: number }): TokenBucket {
	const buckets = new Map<string, BucketEntry>()

	// A bucket idle this long is full again, so dropping it forgets nothing.
	const refillMs = (burst / rate) * 1000

	let lastSweep = Date.now()

	return {
		consume(key: string): boolean {
			const now = Date.now()

			if (now - lastSweep > SWEEP_INTERVAL_MS) {
				lastSweep = now

				for (const [k, v] of buckets) {
					if (now - v.lastRefill > refillMs) {
						buckets.delete(k)
					}
				}
			}

			let entry = buckets.get(key)

			if (entry) {
				// Moves the key to the end, so the first key is always the one idle longest.
				buckets.delete(key)
			} else {
				entry = { tokens: burst, lastRefill: now }

				if (buckets.size >= MAX_KEYS) {
					const idlest = buckets.keys().next().value

					if (idlest !== undefined) buckets.delete(idlest)
				}
			}

			buckets.set(key, entry)

			const elapsed = (now - entry.lastRefill) / 1000

			entry.tokens = Math.min(burst, entry.tokens + elapsed * rate)

			entry.lastRefill = now

			if (entry.tokens < 1) {
				return false
			}

			entry.tokens -= 1

			return true
		},
	}
}

/**
 * Hono middleware that limits requests per key, the client's network unless
 * `key` says otherwise, with an in-memory token bucket, answering 429 once the
 * bucket is empty. Each call has its own bucket, so reuse one instance to share
 * a budget across routes.
 */
export function rateLimit({
	rate,
	burst,
	key = getClientNetwork,
	onLimited,
}: RateLimitOptions): MiddlewareHandler {
	const bucket = createTokenBucket({ rate, burst })

	// An empty bucket holds a token again within this many seconds.
	const retryAfter = String(Math.ceil(1 / rate))

	return async (c, next) => {
		const id = key(c)

		if (!bucket.consume(id)) {
			onLimited?.(id, c)

			const res =
				rate > 0 ? new Response(null, { headers: { 'Retry-After': retryAfter } }) : undefined

			throw Object.assign(new HTTPException(429, { message: 'Too many requests', res }), {
				code: 'too_many_requests',
			})
		}

		await next()
	}
}
