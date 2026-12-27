const { env, log } = vi.hoisted(() => ({
	env: { APP_ORIGINS: ['https://admin.ivoryimage.dev', 'https://places.ivoryimage.dev'] } as {
		APP_ORIGINS: string[]
		TURNSTILE_SITE_KEY?: string
		TURNSTILE_SECRET_KEY?: string
	},
	log: { error: vi.fn() },
}))

vi.mock('../env.ts', () => ({ environment: () => env }))

vi.mock('../log.ts', () => ({ logger: () => log }))

import { turnstileSiteKey, verifyTurnstile } from '../turnstile.ts'

const HOST = 'places.ivoryimage.dev'

function answer(body: unknown, status = 200) {
	const fetchMock = vi.fn().mockResolvedValue(Response.json(body, { status }))

	vi.stubGlobal('fetch', fetchMock)

	return fetchMock
}

beforeEach(() => {
	vi.clearAllMocks()

	env.TURNSTILE_SITE_KEY = 'site'

	env.TURNSTILE_SECRET_KEY = 'secret'
})

afterEach(() => {
	vi.unstubAllGlobals()
})

describe('turnstileSiteKey', () => {
	it('returns the site key once both keys are set', () => {
		expect(turnstileSiteKey()).toBe('site')
	})

	it.each([
		['no keys', undefined, undefined],
		['only the site key', 'site', undefined],
		['only the secret', undefined, 'secret'],
	])('is null with %s', (_, siteKey, secret) => {
		env.TURNSTILE_SITE_KEY = siteKey

		env.TURNSTILE_SECRET_KEY = secret

		expect(turnstileSiteKey()).toBeNull()
	})
})

describe('verifyTurnstile', () => {
	it('sends the secret, the token and the address to Cloudflare', async () => {
		const fetchMock = answer({ success: true, hostname: HOST })

		await verifyTurnstile('token', '203.0.113.1')

		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]

		expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify')

		expect(JSON.parse(init.body as string)).toEqual({
			secret: 'secret',
			response: 'token',
			remoteip: '203.0.113.1',
		})
	})

	it.each([true, false])('returns what Cloudflare answers (%s)', async (success) => {
		answer({ success, hostname: HOST })

		expect(await verifyTurnstile('token')).toBe(success)
	})

	it.each([
		['another site', 'evil.example'],
		['no site', undefined],
	])('fails a token solved on %s', async (_, hostname) => {
		answer({ success: true, hostname })

		expect(await verifyTurnstile('token')).toBe(false)
	})

	it('fails the token when Cloudflare does not answer', async () => {
		answer({}, 500)

		expect(await verifyTurnstile('token')).toBe(false)

		expect(log.error).toHaveBeenCalled()
	})
})
