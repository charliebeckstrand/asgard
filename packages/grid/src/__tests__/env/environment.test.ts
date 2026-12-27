import { z } from 'zod'
import { createEnvironment, requiredInProduction } from '../../env/environment.js'

describe('createEnvironment', () => {
	beforeEach(() => {
		vi.stubEnv('PORT', '4000')

		vi.stubEnv('NODE_ENV', 'test')

		vi.stubEnv('DATABASE_URL', 'postgres://localhost/test')
	})

	afterEach(() => {
		vi.unstubAllEnvs()

		vi.restoreAllMocks()
	})

	it('parses the environment', () => {
		const env = createEnvironment({})()

		expect(env.PORT).toBe(4000)

		expect(env.NODE_ENV).toBe('test')
	})

	it.each([
		['unset', undefined],
		['empty', ''],
	])('defaults NODE_ENV to development when it is %s', (_, value) => {
		vi.stubEnv('NODE_ENV', value)

		expect(createEnvironment({})().NODE_ENV).toBe('development')
	})

	it('parses the environment once', () => {
		const environment = createEnvironment({})

		expect(environment()).toBe(environment())
	})

	it('adds the fields of an extra schema', () => {
		vi.stubEnv('API_KEY', 'key')

		const env = createEnvironment({ API_KEY: z.string() })()

		expect(env.API_KEY).toBe('key')

		expect(env.PORT).toBe(4000)
	})

	it('treats an empty value of an optional field as unset', () => {
		vi.stubEnv('OPTIONAL_VAR', '')

		const env = createEnvironment({ OPTIONAL_VAR: z.string().optional() })()

		expect(env.OPTIONAL_VAR).toBeUndefined()
	})

	it.each([
		['the port is not a number', { PORT: 'not-a-number' }],
		['the database has no URL', { DATABASE_URL: '' }],
		['production has no database certificate', { NODE_ENV: 'production', DATABASE_CA_CERT: '' }],
	])('exits when %s', (_, variables) => {
		for (const [name, value] of Object.entries(variables)) vi.stubEnv(name, value)

		vi.spyOn(console, 'error').mockImplementation(() => {})

		const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)

		createEnvironment({})()

		expect(exit).toHaveBeenCalledWith(1)
	})
})

describe('requiredInProduction', () => {
	afterEach(() => {
		vi.unstubAllEnvs()
	})

	it('requires the value in production', () => {
		vi.stubEnv('NODE_ENV', 'production')

		expect(requiredInProduction(z.string()).safeParse(undefined).success).toBe(false)
	})

	it('leaves the value optional elsewhere', () => {
		vi.stubEnv('NODE_ENV', 'development')

		expect(requiredInProduction(z.string()).safeParse(undefined).success).toBe(true)
	})
})
