import { isIP, isIPv6 } from 'node:net'
import { getConnInfo } from '@hono/node-server/conninfo'
import type { Context, MiddlewareHandler } from 'hono'
import { safeEqual } from '../auth/safe-equal.js'

export interface ClientIpEnv {
	Variables: {
		clientIp: string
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
	 * Secret a trusted proxy in front of the app sends in `x-client-ip-secret`.
	 * Its `x-client-ip` is trusted only on requests carrying it.
	 */
	secret?: string
}

const CLIENT_IP_HEADER = 'x-client-ip'

const CLIENT_IP_SECRET_HEADER = 'x-client-ip-secret'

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
 * {@link getIpAddress}. In order of trust: a trusted proxy's `x-client-ip`, the
 * edge's `header`, then the socket address. A header that is missing or not an
 * IP falls through to the next source.
 */
export function clientIp({ header, secret }: ClientIpOptions): MiddlewareHandler<ClientIpEnv> {
	return async (c, next) => {
		const proxied =
			secret && safeEqual(c.req.header(CLIENT_IP_SECRET_HEADER) ?? '', secret)
				? validIp(c.req.header(CLIENT_IP_HEADER))
				: undefined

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
