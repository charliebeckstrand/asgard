vi.stubEnv('DATABASE_URL', 'postgres://test:test@localhost:5432/test')

vi.mock('../auth/index.js', () => ({
	configure: vi.fn(),
	findSession: vi.fn(),
}))

vi.mock('vidar/client', () => import('./vidar-client-mock.js'))

vi.mock('../lib/db.js', () => import('./db-mock.js'))

import { createBifrostApp } from '../app.js'

const app = createBifrostApp()

it('GET /api/health returns healthy status', async () => {
	const res = await app.request('/api/health')

	expect(res.status).toBe(200)

	expect(await res.json()).toMatchObject({
		status: 'healthy',
		version: 'dev',
		uptime: expect.any(Number),
	})
})

// Midgard generates its client types from this file. Run `pnpm openapi` after an API change.
it('matches the committed openapi.json', async () => {
	const res = await app.request('/api/openapi.json')

	expect(res.status).toBe(200)

	const spec = await res.json()

	await expect(`${JSON.stringify(spec, null, '\t')}\n`).toMatchFileSnapshot('../../openapi.json')
})
