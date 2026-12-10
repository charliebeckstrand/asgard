import type { Logger } from 'grid/log'
import { stubServiceEnv, TEST_APP_ORIGINS } from 'vali/env'
import { createTurnstileCheck } from '../turnstile.js'

const HOST = new URL(TEST_APP_ORIGINS).hostname

const check = (log = fakeLog()) => createTurnstileCheck('secret', log, [HOST])

function fakeLog() {
	return { error: vi.fn() } as unknown as Logger
}

function answer(body: unknown, status = 200) {
	const fetchMock = vi.fn().mockResolvedValue(Response.json(body, { status }))

	vi.stubGlobal('fetch', fetchMock)

	return fetchMock
}

afterEach(() => {
	vi.unstubAllGlobals()
})

describe('createTurnstileCheck', () => {
	it('sends the secret, the token and the address to Cloudflare', async () => {
		const fetchMock = answer({ success: true, hostname: HOST })

		await check()('token', '203.0.113.1')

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

		expect(await check()('token')).toBe(success)
	})

	it.each([
		['another site', 'evil.example'],
		['no site', undefined],
	])('fails a token solved on %s', async (_, hostname) => {
		answer({ success: true, hostname })

		expect(await check()('token')).toBe(false)
	})

	it('fails the token when Cloudflare does not answer', async () => {
		answer({}, 500)

		const log = fakeLog()

		expect(await check(log)('token')).toBe(false)

		expect(log.error).toHaveBeenCalled()
	})
})

describe('turnstile', () => {
	beforeEach(() => {
		vi.resetModules()

		stubServiceEnv()
	})

	afterEach(() => {
		vi.unstubAllEnvs()
	})

	/** The module as it reads the environment for the first time. */
	async function load() {
		return (await import('../turnstile.js')).turnstile
	}

	it.each([
		['no keys', {}],
		['only the site key', { TURNSTILE_SITE_KEY: 'site' }],
		['only the secret', { TURNSTILE_SECRET_KEY: 'secret' }],
	])('is off with %s', async (_, keys) => {
		stubServiceEnv(keys)

		const turnstile = await load()

		expect(turnstile()).toBeNull()
	})

	it('shows the site key and checks tokens with the secret once both are set', async () => {
		stubServiceEnv({ TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' })

		const fetchMock = answer({ success: true, hostname: HOST })

		const turnstile = await load()

		expect(turnstile()?.siteKey).toBe('site')

		expect(await turnstile()?.verify('token')).toBe(true)

		expect(JSON.parse(fetchMock.mock.calls[0]?.[1].body as string)).toMatchObject({
			secret: 'secret',
		})
	})

	it('reads the environment once', async () => {
		stubServiceEnv({ TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' })

		const turnstile = await load()

		expect(turnstile()).toBe(turnstile())
	})
})
