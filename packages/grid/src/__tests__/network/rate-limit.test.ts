import { Hono } from 'hono'
import { clientIp } from '../../network/ip.js'
import { createTokenBucket, MAX_KEYS, rateLimit } from '../../network/rate-limit.js'

describe('createTokenBucket', () => {
	beforeEach(() => {
		vi.useFakeTimers()
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it('allows requests up to the burst', () => {
		const bucket = createTokenBucket({ rate: 5, burst: 3 })

		expect(bucket.consume('key1')).toBe(true)

		expect(bucket.consume('key1')).toBe(true)

		expect(bucket.consume('key1')).toBe(true)
	})

	it('forgets the key idle longest once it holds the most keys', () => {
		const bucket = createTokenBucket({ rate: 0, burst: 1 })

		bucket.consume('first')

		for (let i = 0; i < MAX_KEYS; i++) bucket.consume(`key${i}`)

		expect(bucket.consume('first')).toBe(true)

		expect(bucket.consume(`key${MAX_KEYS - 1}`)).toBe(false)
	})

	it('refuses a request once the tokens run out', () => {
		const bucket = createTokenBucket({ rate: 5, burst: 2 })

		bucket.consume('key1')
		bucket.consume('key1')

		expect(bucket.consume('key1')).toBe(false)
	})

	it('refills the tokens over time', () => {
		const bucket = createTokenBucket({ rate: 10, burst: 2 })

		bucket.consume('key1')
		bucket.consume('key1')

		expect(bucket.consume('key1')).toBe(false)

		vi.advanceTimersByTime(200)

		expect(bucket.consume('key1')).toBe(true)
	})

	it('refills no more tokens than the burst', () => {
		const bucket = createTokenBucket({ rate: 100, burst: 3 })

		bucket.consume('key1')

		vi.advanceTimersByTime(10_000)

		expect(bucket.consume('key1')).toBe(true)

		expect(bucket.consume('key1')).toBe(true)

		expect(bucket.consume('key1')).toBe(true)

		expect(bucket.consume('key1')).toBe(false)
	})

	it('keeps a separate bucket per key', () => {
		const bucket = createTokenBucket({ rate: 5, burst: 1 })

		bucket.consume('key-a')

		expect(bucket.consume('key-a')).toBe(false)

		expect(bucket.consume('key-b')).toBe(true)
	})

	it('keeps the count of an idle key until its tokens are all back', () => {
		const bucket = createTokenBucket({ rate: 24 / 86_400, burst: 24 })

		const drain = () => {
			let taken = 0

			while (bucket.consume('key1')) taken++

			return taken
		}

		expect(drain()).toBe(24)

		vi.advanceTimersByTime(2 * 3_600_000)

		expect(drain()).toBe(2)

		vi.advanceTimersByTime(25 * 3_600_000)

		expect(drain()).toBe(24)
	})
})

describe('rateLimit', () => {
	function buildApp(onLimited?: (ip: string) => void) {
		const app = new Hono()

		app.use('*', clientIp({ header: 'do-connecting-ip' }))

		app.use('*', rateLimit({ rate: 0, burst: 1, onLimited }))

		app.get('/x', (c) => c.text('OK'))

		return app
	}

	const from = (ip: string) => ({ headers: { 'do-connecting-ip': ip } })

	it('answers 429 once the address has used its burst', async () => {
		const app = buildApp()

		expect((await app.request('/x', from('203.0.113.7'))).status).toBe(200)

		expect((await app.request('/x', from('203.0.113.7'))).status).toBe(429)
	})

	it('names the refusal, for a client to act on', async () => {
		const app = buildApp()

		app.onError((err, c) => c.json({ code: 'code' in err ? err.code : null }, 429))

		await app.request('/x', from('203.0.113.7'))

		const res = await app.request('/x', from('203.0.113.7'))

		expect(await res.json()).toEqual({ code: 'too_many_requests' })
	})

	it('says when to retry', async () => {
		const app = new Hono()

		app.use('*', rateLimit({ rate: 1 / 6, burst: 1, key: () => 'k' }))

		app.get('/x', (c) => c.text('OK'))

		await app.request('/x')

		const res = await app.request('/x')

		expect(res.status).toBe(429)

		expect(res.headers.get('Retry-After')).toBe('6')
	})

	it('keeps a separate budget per address', async () => {
		const app = buildApp()

		await app.request('/x', from('203.0.113.7'))

		expect((await app.request('/x', from('203.0.113.8'))).status).toBe(200)
	})

	it('shares one budget across the addresses of an IPv6 /64', async () => {
		const onLimited = vi.fn()

		const app = buildApp(onLimited)

		await app.request('/x', from('2001:db8:1:2::1'))

		expect((await app.request('/x', from('2001:db8:1:2::2'))).status).toBe(429)

		expect(onLimited).toHaveBeenCalledWith('2001:db8:1:2::', expect.anything())
	})

	it('calls onLimited with the address it turned away', async () => {
		const onLimited = vi.fn()

		const app = buildApp(onLimited)

		await app.request('/x', from('203.0.113.7'))

		expect(onLimited).not.toHaveBeenCalled()

		await app.request('/x', from('203.0.113.7'))

		expect(onLimited).toHaveBeenCalledWith('203.0.113.7', expect.anything())
	})

	it('counts by the key it is given', async () => {
		const app = new Hono()

		app.use('*', rateLimit({ rate: 0, burst: 1, key: (c) => c.req.header('x-user') ?? '' }))

		app.get('/x', (c) => c.text('OK'))

		const as = (user: string) => ({ headers: { 'x-user': user } })

		await app.request('/x', as('a'))

		expect((await app.request('/x', as('b'))).status).toBe(200)

		expect((await app.request('/x', as('a'))).status).toBe(429)
	})
})
