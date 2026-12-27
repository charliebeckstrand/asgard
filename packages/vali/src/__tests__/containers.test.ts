import { execFileSync } from 'node:child_process'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))

async function loadDockerAvailable(): Promise<boolean> {
	vi.resetModules()

	const { dockerAvailable } = await import('../containers.js')

	return dockerAvailable
}

describe('dockerAvailable', () => {
	beforeEach(() => {
		vi.mocked(execFileSync).mockImplementation(() => {
			throw new Error('docker info timed out')
		})
	})

	afterEach(() => {
		vi.unstubAllEnvs()
	})

	it('is false when Docker does not answer', async () => {
		vi.stubEnv('CI', undefined)

		expect(await loadDockerAvailable()).toBe(false)
	})

	it('is true in CI even then, so the suites fail rather than skip', async () => {
		vi.stubEnv('CI', 'true')

		expect(await loadDockerAvailable()).toBe(true)
	})
})
