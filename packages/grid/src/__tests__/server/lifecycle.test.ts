import { EventEmitter, once } from 'node:events'
import { Agent, createServer, get, type IncomingMessage } from 'node:http'
import type { AddressInfo, Server } from 'node:net'
import type { Logger } from 'pino'
import { setupLifecycle } from '../../server/lifecycle.ts'

function fakeServer(close: () => Promise<void> = async () => {}) {
	return Object.assign(new EventEmitter(), {
		listen: vi.fn(),
		[Symbol.asyncDispose]: vi.fn(close),
	}) as unknown as Server & { listen: ReturnType<typeof vi.fn> }
}

/** The error a server emits when another process holds its port. */
function portInUse(port = 4000) {
	return Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE', port })
}

const logger = { info: vi.fn(), warn: vi.fn(), fatal: vi.fn() } as unknown as Logger

describe('setupLifecycle', () => {
	beforeEach(() => {
		vi.useFakeTimers()

		vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
	})

	afterEach(() => {
		vi.useRealTimers()

		vi.restoreAllMocks()

		vi.clearAllMocks()

		process.removeAllListeners('SIGTERM')

		process.removeAllListeners('SIGINT')
	})

	it('runs onShutdown and exits cleanly once the server closes', async () => {
		const onShutdown = vi.fn().mockResolvedValue(undefined)

		setupLifecycle({ server: fakeServer(), logger, onShutdown })

		process.emit('SIGTERM')

		await vi.waitFor(() => {
			expect(process.exit).toHaveBeenCalledWith(0)
		})

		expect(onShutdown).toHaveBeenCalledOnce()

		expect(logger.info).toHaveBeenCalledWith({ signal: 'SIGTERM' }, 'shut down')
	})

	it('exits with an error when the server does not close in time', () => {
		setupLifecycle({ server: fakeServer(() => new Promise(() => {})), logger })

		process.emit('SIGTERM')

		vi.advanceTimersByTime(10_000)

		expect(process.exit).toHaveBeenCalledWith(1)

		expect(logger.fatal).toHaveBeenCalled()
	})

	it('exits with an error when onShutdown fails', async () => {
		const onShutdown = vi.fn().mockRejectedValue(new Error('pool would not close'))

		setupLifecycle({ server: fakeServer(), logger, onShutdown })

		process.emit('SIGINT')

		await vi.waitFor(() => {
			expect(process.exit).toHaveBeenCalledWith(1)
		})

		expect(logger.fatal).toHaveBeenCalledWith(
			expect.objectContaining({ signal: 'SIGINT' }),
			'failed to shut down cleanly',
		)
	})

	it('shuts down once when a second signal arrives', async () => {
		const server = fakeServer()

		setupLifecycle({ server, logger })

		process.emit('SIGTERM')

		process.emit('SIGINT')

		await vi.waitFor(() => {
			expect(process.exit).toHaveBeenCalledWith(0)
		})

		expect(server[Symbol.asyncDispose]).toHaveBeenCalledOnce()
	})

	it('closes the connection of a client that keeps sending requests', async () => {
		vi.useRealTimers()

		const server = createServer((_req, res) => res.end('ok')).listen(0)

		const agent = new Agent({ keepAlive: true, maxSockets: 1 })

		onTestFinished(() => {
			agent.destroy()

			server.close()
		})

		await once(server, 'listening')

		setupLifecycle({ server, logger })

		const { port } = server.address() as AddressInfo

		const send = async () => {
			const [res] = (await once(get({ port, agent }), 'response')) as [IncomingMessage]

			res.resume()

			await once(res, 'end')

			return res.headers.connection
		}

		// The first request is still open when the shutdown starts, so its connection stays.
		server.prependOnceListener('request', () => {
			process.emit('SIGTERM')
		})

		expect(await send()).toBe('keep-alive')

		expect(await send()).toBe('close')

		await vi.waitFor(() => {
			expect(process.exit).toHaveBeenCalledWith(0)
		})
	})

	describe('when the port is in use', () => {
		it('listens again after a pause', () => {
			const server = fakeServer()

			setupLifecycle({ server, logger })

			server.emit('error', portInUse())

			expect(server.listen).not.toHaveBeenCalled()

			vi.advanceTimersByTime(500)

			expect(server.listen).toHaveBeenCalledWith(4000)

			expect(logger.warn).toHaveBeenCalledWith(
				{ port: 4000, retries: 1 },
				'port in use, retrying in 500ms',
			)
		})

		it('exits with an error after five retries', () => {
			const server = fakeServer()

			setupLifecycle({ server, logger })

			for (let retry = 0; retry < 5; retry++) server.emit('error', portInUse())

			expect(process.exit).not.toHaveBeenCalled()

			server.emit('error', portInUse())

			expect(logger.fatal).toHaveBeenCalledWith({ port: 4000 }, 'port still in use after 5 retries')

			expect(process.exit).toHaveBeenCalledWith(1)
		})

		it('throws any other error', () => {
			const server = fakeServer()

			setupLifecycle({ server, logger })

			expect(() => server.emit('error', new Error('boom'))).toThrow('boom')
		})
	})
})
