import type { AddressInfo } from 'node:net'
import type { Logger } from 'pino'
import { startService } from '../../server/start.ts'

const logger = {
	info: vi.fn(),
	warn: vi.fn(),
	error: vi.fn(),
	fatal: vi.fn(),
} as unknown as Logger

const onShutdown = vi.fn(async () => {})

function start(hourly?: Record<string, () => Promise<unknown>>) {
	const server = startService({
		name: 'alpha',
		fetch: () => new Response('ok'),
		port: 0,
		docs: '/api/docs',
		logger,
		hourly,
		onShutdown,
	})

	onTestFinished(() => {
		server.close()
	})

	return server
}

describe('startService', () => {
	beforeEach(() => {
		vi.clearAllMocks()

		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })

		vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
	})

	afterEach(() => {
		vi.useRealTimers()

		vi.restoreAllMocks()

		process.removeAllListeners('SIGTERM')

		process.removeAllListeners('SIGINT')
	})

	it('serves the app and logs where', async () => {
		const server = start()

		await vi.waitFor(() => {
			expect(logger.info).toHaveBeenCalledOnce()
		})

		const { port } = server.address() as AddressInfo

		expect(logger.info).toHaveBeenCalledWith(
			{ port, docs: '/api/docs' },
			`alpha listening on http://localhost:${port}`,
		)

		const res = await fetch(`http://localhost:${port}`)

		expect(await res.text()).toBe('ok')
	})

	it('runs each task on start and every hour, and a failure stops no other', async () => {
		const err = new Error('no database')

		const broken = vi.fn().mockRejectedValue(err)

		const works = vi.fn().mockResolvedValue(1)

		start({ 'delete old sessions': broken, 'delete old codes': works })

		expect(works).toHaveBeenCalledTimes(1)

		vi.advanceTimersByTime(3_600_000)

		expect(broken).toHaveBeenCalledTimes(2)

		expect(works).toHaveBeenCalledTimes(2)

		await vi.waitFor(() => {
			expect(logger.error).toHaveBeenCalledWith({ err }, 'failed to delete old sessions')
		})
	})

	it('stops the tasks and closes the service on SIGTERM', async () => {
		const task = vi.fn().mockResolvedValue(1)

		start({ 'delete old codes': task })

		process.emit('SIGTERM')

		await vi.waitFor(() => {
			expect(process.exit).toHaveBeenCalledWith(0)
		})

		expect(onShutdown).toHaveBeenCalledOnce()

		vi.advanceTimersByTime(3_600_000)

		expect(task).toHaveBeenCalledOnce()
	})
})
