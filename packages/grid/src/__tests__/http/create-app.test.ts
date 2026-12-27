import { pino } from 'pino'
import { createApp } from '../../http/create-app.js'

const logger = pino({ level: 'silent' })

describe('createApp', () => {
	it('serves the base path with service info', async () => {
		const app = createApp({
			basePath: '/test',
			title: 'Test Service',
			description: 'A test service',
			logger,
		})

		const res = await app.request('/test')

		expect(res.status).toBe(200)

		const body = (await res.json()) as {
			service: string
			openApi: string
			docs: string
		}

		expect(body.service).toBe('test service')

		expect(body.openApi).toBe('/test/openapi.json')

		expect(body.docs).toBe('/test/docs')
	})

	it('serves OpenAPI JSON at basePath/openapi.json', async () => {
		const app = createApp({
			basePath: '/api',
			title: 'API',
			description: 'Main API',
			logger,
		})

		const res = await app.request('/api/openapi.json')

		expect(res.status).toBe(200)

		const body = (await res.json()) as { openapi: string; info: { title: string } }

		expect(body.openapi).toBe('3.0.0')

		expect(body.info.title).toBe('API')
	})

	it('answers 413 to a body over 256 KiB', async () => {
		const app = createApp({
			basePath: '/api',
			title: 'API',
			description: 'Main API',
			logger,
		})

		app.post('/api/echo', async (c) => c.text(await c.req.text()))

		const small = await app.request('/api/echo', { method: 'POST', body: 'x'.repeat(100 * 1024) })

		const large = await app.request('/api/echo', { method: 'POST', body: 'x'.repeat(257 * 1024) })

		expect(small.status).toBe(200)

		expect(large.status).toBe(413)

		expect(await large.json()).toMatchObject({ code: 'body_too_large' })
	})

	it('answers 500 when a route throws', async () => {
		const app = createApp({
			basePath: '/test',
			title: 'Test',
			logger,
		})

		app.get('/test/boom', () => {
			throw new Error('Boom')
		})

		const res = await app.request('/test/boom')

		expect(res.status).toBe(500)

		const body = (await res.json()) as { error: string }

		expect(body.error).toBe('Internal Server Error')
	})

	it('returns 404 for unknown routes', async () => {
		const app = createApp({
			basePath: '/test',
			title: 'Test',
			logger,
		})

		const res = await app.request('/test/nonexistent')

		expect(res.status).toBe(404)

		const body = (await res.json()) as { error: string }

		expect(body.error).toBe('Not Found')
	})

	it('matches a route with a trailing slash without a redirect', async () => {
		const app = createApp({ basePath: '/test', title: 'Test', logger })

		app.get('/test/thing', (c) => c.text('ok'))

		const res = await app.request('/test/thing/')

		expect(res.status).toBe(200)
	})

	it('sends no CORS headers unless asked to', async () => {
		const app = createApp({ basePath: '/test', title: 'Test', logger })

		const res = await app.request('/test', { headers: { Origin: 'https://example.com' } })

		expect(res.headers.has('Access-Control-Allow-Origin')).toBe(false)
	})

	it('serves Swagger UI outside production only', async () => {
		const dev = createApp({ basePath: '/test', title: 'Test', logger })

		expect((await dev.request('/test/docs')).status).toBe(200)

		vi.stubEnv('NODE_ENV', 'production')

		onTestFinished(() => {
			vi.unstubAllEnvs()
		})

		const production = createApp({ basePath: '/test', title: 'Test', logger })

		expect((await production.request('/test/docs')).status).toBe(404)

		expect((await production.request('/test/openapi.json')).status).toBe(200)
	})

	it('echoes a request ID', async () => {
		const app = createApp({ basePath: '/test', title: 'Test', logger })

		const res = await app.request('/test', { headers: { 'X-Request-Id': 'incoming-42' } })

		expect(res.headers.get('X-Request-Id')).toBe('incoming-42')
	})
})
