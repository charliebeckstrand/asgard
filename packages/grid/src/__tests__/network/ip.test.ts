import { Hono } from 'hono'
import {
	appSignature,
	type ClientIpOptions,
	clientIp,
	getIpAddress,
	isFromApp,
	networkAddress,
} from '../../network/ip.js'

const KEY = 'an-app-signing-key-of-at-least-32-chars'

const NOW = 1_800_000_000

function buildApp(options?: ClientIpOptions) {
	const app = new Hono()

	if (options) app.use('*', clientIp(options))

	app.get('/ip', (c) => c.text(getIpAddress(c)))

	app.all('/from-app', (c) => c.json({ ip: getIpAddress(c), fromApp: isFromApp(c) }))

	return app
}

type Signed = { method?: string; path?: string; ip?: string; time?: number; key?: string }

/** The headers of a request to `path` that an app signed, with the browser address `ip`. */
function signed({
	method = 'GET',
	path = '/from-app',
	ip = '203.0.113.7',
	time = NOW,
	key = KEY,
}: Signed = {}) {
	return {
		'do-connecting-ip': '198.51.100.1',
		'x-client-ip': ip,
		'x-app-signature': appSignature(key, { method, path, ip, time }),
	}
}

async function resolve(
	app: Hono,
	headers: Record<string, string>,
	init: RequestInit = {},
	path = '/from-app',
) {
	const res = await app.request(path, { ...init, headers })

	return (await res.json()) as { ip: string; fromApp: boolean }
}

async function ipFor(app: Hono, headers: Record<string, string> = {}) {
	const res = await app.request('/ip', { headers })

	return res.text()
}

describe('clientIp', () => {
	it('reads the edge header', async () => {
		const app = buildApp({ header: 'do-connecting-ip' })

		await expect(ipFor(app, { 'do-connecting-ip': '203.0.113.7' })).resolves.toBe('203.0.113.7')
	})

	it('ignores an edge header that is not an IP', async () => {
		const app = buildApp({ header: 'do-connecting-ip' })

		await expect(ipFor(app, { 'do-connecting-ip': 'not-an-ip' })).resolves.toBe('unknown')
	})

	it('ignores x-client-ip when no signing key is configured', async () => {
		const app = buildApp({ header: 'do-connecting-ip' })

		const ip = ipFor(app, {
			'do-connecting-ip': '198.51.100.1',
			'x-client-ip': '203.0.113.7',
			'x-app-signature': appSignature(KEY, {
				method: 'GET',
				path: '/ip',
				ip: '203.0.113.7',
				time: NOW,
			}),
		})

		await expect(ip).resolves.toBe('198.51.100.1')
	})
})

describe('clientIp with a signing key', () => {
	const app = buildApp({ header: 'do-connecting-ip', signingKey: KEY })

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] })

		vi.setSystemTime(NOW * 1000)
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it('trusts the x-client-ip of a signed request', async () => {
		await expect(resolve(app, signed())).resolves.toEqual({ ip: '203.0.113.7', fromApp: true })
	})

	it('signs the query with the path', async () => {
		const result = resolve(app, signed({ path: '/from-app?limit=10' }), {}, '/from-app?limit=10')

		await expect(result).resolves.toEqual({ ip: '203.0.113.7', fromApp: true })
	})

	it.each([
		['/from-app?q=a%20b', '/from-app?q=a+b'],
		['/from-app?q=a+b', '/from-app?q=a+b'],
		['/from-app?flag', '/from-app?flag='],
		['/from-app?', '/from-app'],
	])('reads the query of %s as URLSearchParams writes it', async (url, path) => {
		await expect(resolve(app, signed({ path }), {}, url)).resolves.toMatchObject({ fromApp: true })
	})

	it('accepts a signature with no browser address and uses the edge header', async () => {
		const headers = signed({ ip: '' })

		await expect(resolve(app, headers)).resolves.toEqual({ ip: '198.51.100.1', fromApp: true })
	})

	it.each([
		['another method', signed({ method: 'POST' })],
		['another path', signed({ path: '/ip' })],
		['another query', signed({ path: '/from-app?limit=10' })],
		['another key', signed({ key: 'another-key-of-at-least-32-characters' })],
		['a time 61 seconds ago', signed({ time: NOW - 61 })],
		['a time 61 seconds ahead', signed({ time: NOW + 61 })],
		['a changed address', { ...signed(), 'x-client-ip': '203.0.113.8' }],
		['a value in another form', { ...signed(), 'x-app-signature': 'not-a-signature' }],
		['no signature', { 'do-connecting-ip': '198.51.100.1', 'x-client-ip': '203.0.113.7' }],
	])('refuses a signature for %s', async (_, headers) => {
		await expect(resolve(app, headers)).resolves.toEqual({ ip: '198.51.100.1', fromApp: false })
	})

	it('accepts a time 60 seconds from the server time', async () => {
		await expect(resolve(app, signed({ time: NOW - 60 }))).resolves.toMatchObject({ fromApp: true })

		await expect(resolve(app, signed({ time: NOW + 60 }))).resolves.toMatchObject({ fromApp: true })
	})

	it('ignores the old x-client-ip-secret', async () => {
		const headers = {
			'do-connecting-ip': '198.51.100.1',
			'x-client-ip': '203.0.113.7',
			'x-client-ip-secret': 'a-client-ip-secret-of-at-least-32-chars',
		}

		await expect(resolve(app, headers)).resolves.toEqual({ ip: '198.51.100.1', fromApp: false })
	})

	it('falls back to the edge header when the signed address is not an IP', async () => {
		await expect(resolve(app, signed({ ip: 'garbage' }))).resolves.toEqual({
			ip: '198.51.100.1',
			fromApp: true,
		})
	})

	it('trusts nothing with an empty key', async () => {
		const empty = buildApp({ header: 'do-connecting-ip', signingKey: '' })

		await expect(resolve(empty, signed({ key: '' }))).resolves.toEqual({
			ip: '198.51.100.1',
			fromApp: false,
		})
	})
})

describe('getIpAddress', () => {
	it('fails without the middleware', async () => {
		const res = await buildApp().request('/ip')

		expect(res.status).toBe(500)
	})
})

describe('isFromApp', () => {
	it('fails without the middleware', async () => {
		const res = await buildApp().request('/from-app')

		expect(res.status).toBe(500)
	})
})

describe('networkAddress', () => {
	it.each([
		['203.0.113.9', '203.0.113.9'],
		['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::'],
		['2001:db8:1:2::9', '2001:db8:1:2::'],
		['2001:DB8::1', '2001:db8:0:0::'],
		['::1', '0:0:0:0::'],
		['::ffff:203.0.113.9', '203.0.113.9'],
		['64:ff9b::203.0.113.9', '64:ff9b:0:0::'],
		['fe80::1%eth0', 'fe80:0:0:0::'],
		['unknown', 'unknown'],
	])('reads %s as the network %s', (ip, network) => {
		expect(networkAddress(ip)).toBe(network)
	})

	it('puts every address of one /64 in one network', () => {
		expect(networkAddress('2001:db8:aa:bb:1::')).toBe(networkAddress('2001:db8:aa:bb:ffff::1'))
	})
})
