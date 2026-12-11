import { createHmac } from 'node:crypto'
import { isIP, isIPv6 } from 'node:net'
import { getConnInfo } from '@hono/node-server/conninfo'
import type { Context, MiddlewareHandler } from 'hono'
import { safeEqual } from '../auth/safe-equal.js'

export interface ClientIpEnv {
	Variables: {
		clientIp: string
		/** Whether a trusted app sent the request: a valid `x-app-signature`, or the legacy secret. */
		fromApp: boolean
	}
}

export interface ClientIpOptions {
	/**
	 * Header the edge sets to the client address, replacing any value the client
	 * sent (e.g. `do-connecting-ip` on DigitalOcean App Platform). Only use it when
	 * every request reaches the app through that edge.
	 */
	header: string
	/**
	 * Key that a trusted app signs each request with, in `x-app-signature` (see
	 * {@link appSignature}). Its `x-client-ip` is trusted only on a request with a
	 * valid signature.
	 */
	signingKey?: string
	/**
	 * Legacy secret that a trusted app sends in `x-client-ip-secret`. Its
	 * `x-client-ip` is trusted on a request that carries it. Remove it when each
	 * app signs its requests.
	 */
	secret?: string
}

const CLIENT_IP_HEADER = 'x-client-ip'

const CLIENT_IP_SECRET_HEADER = 'x-client-ip-secret'

const APP_SIGNATURE_HEADER = 'x-app-signature'

/** How far the time of a signature can be from the time of the server, in seconds. */
const SIGNATURE_WINDOW = 60

const SIGNATURE_FORMAT = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/

/**
 * The `x-app-signature` value for a request: `t=<unix seconds>,v1=<hex>`, where
 * `v1` is the HMAC-SHA256, under `key`, of five lines: `v1`, the method, the path
 * with its query as `URLSearchParams` writes it (so `?q=a%20b` and `?q=a+b` both
 * sign `?q=a+b`, and an empty query signs nothing), the browser address that the request sends in `x-client-ip`
 * (empty when there is none), and `t`.
 */
export function appSignature(
	key: string,
	request: { method: string; path: string; ip: string; time: number },
): string {
	const lines = ['v1', request.method.toUpperCase(), request.path, request.ip, String(request.time)]

	const mac = createHmac('sha256', key).update(lines.join('\n')).digest('hex')

	return `t=${request.time},v1=${mac}`
}

/** Whether `x-app-signature` signs this request under `key`, within the window. */
function signedByApp(c: Context, key: string): boolean {
	const match = SIGNATURE_FORMAT.exec(c.req.header(APP_SIGNATURE_HEADER) ?? '')

	if (!match) return false

	const time = Number(match[1])

	if (Math.abs(Date.now() / 1000 - time) > SIGNATURE_WINDOW) return false

	const { pathname, searchParams } = new URL(c.req.url)

	const expected = appSignature(key, {
		method: c.req.method,
		path: `${pathname}${searchParams.size ? `?${searchParams}` : ''}`,
		ip: c.req.header(CLIENT_IP_HEADER) ?? '',
		time,
	})

	return safeEqual(match[0], expected)
}

function socketAddress(c: Context): string | undefined {
	try {
		return getConnInfo(c).remote.address
	} catch {
		return undefined
	}
}

function validIp(value: string | undefined): string | undefined {
	const ip = value?.trim()

	return ip && isIP(ip) ? ip : undefined
}

/**
 * Hono middleware that resolves the client address once per request, for
 * {@link getIpAddress}, and whether a trusted app sent the request, for
 * {@link isFromApp}. In order of trust: a trusted app's `x-client-ip`, the
 * edge's `header`, then the socket address. A header that is missing or not an
 * IP falls through to the next source.
 */
export function clientIp({
	header,
	signingKey,
	secret,
}: ClientIpOptions): MiddlewareHandler<ClientIpEnv> {
	return async (c, next) => {
		const fromApp =
			(!!signingKey && signedByApp(c, signingKey)) ||
			(!!secret && safeEqual(c.req.header(CLIENT_IP_SECRET_HEADER) ?? '', secret))

		const proxied = fromApp ? validIp(c.req.header(CLIENT_IP_HEADER)) : undefined

		c.set('fromApp', fromApp)
		c.set('clientIp', proxied ?? validIp(c.req.header(header)) ?? socketAddress(c) ?? 'unknown')

		await next()
	}
}

/**
 * The client address that {@link clientIp} resolved. Throws when the middleware
 * is not installed, so an app can't silently key on the wrong address.
 */
export function getIpAddress(c: Context): string {
	const ip: string | undefined = c.get('clientIp')

	if (!ip) throw new Error('getIpAddress needs the clientIp middleware')

	return ip
}

/**
 * Whether a trusted app sent the request, as {@link clientIp} resolved it.
 * Throws when the middleware is not installed.
 */
export function isFromApp(c: Context): boolean {
	const fromApp: boolean | undefined = c.get('fromApp')

	if (fromApp === undefined) throw new Error('isFromApp needs the clientIp middleware')

	return fromApp
}

/** The eight groups of an IPv6 address, each a number, with `::` and a dotted IPv4 tail expanded. */
function ipv6Groups(ip: string): number[] {
	let text = ip

	const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text)

	if (dotted) {
		const [a, b, c, d] = dotted.slice(1).map(Number) as [number, number, number, number]

		text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
	}

	const [head = '', tail] = text.split('::')

	const parse = (part: string) =>
		part ? part.split(':').map((group) => Number.parseInt(group, 16)) : []

	const front = parse(head)

	const back = tail === undefined ? [] : parse(tail)

	return [...front, ...Array<number>(8 - front.length - back.length).fill(0), ...back]
}

/**
 * The network an address belongs to, as an address: an IPv4 address itself, and
 * for IPv6 the first address of its /64, which is what one subscriber or one
 * server gets. Rate limits and bans count by it, so stepping through the 2^64
 * addresses of one network buys no more tries. An IPv4-mapped address is its
 * IPv4 address. Anything else comes back as it is.
 */
export function networkAddress(ip: string): string {
	if (!isIPv6(ip)) return ip

	const groups = ipv6Groups(ip)

	if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
		const [high = 0, low = 0] = groups.slice(6)

		return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.')
	}

	return `${groups
		.slice(0, 4)
		.map((group) => group.toString(16))
		.join(':')}::`
}

/** The network of the client address, by {@link networkAddress}. Needs {@link clientIp}. */
export function getClientNetwork(c: Context): string {
	return networkAddress(getIpAddress(c))
}
