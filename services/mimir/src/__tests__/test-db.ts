import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { migrate } from 'saga'
import { startPostgres } from 'vali/containers'
import { db } from '../lib/db.js'

export const migrationsDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../migrations')

/**
 * Starts Postgres in a container with Mimir's migrations applied, and points
 * `DATABASE_URL` at it, so the handlers' own `db` reaches it. Call before any
 * query: the pool reads the address on its first one. `prepare` runs before the
 * migrations, for a test of what they do to older data. Returns the teardown.
 */
export async function startTestDb(
	prepare?: (url: string) => Promise<void>,
): Promise<() => Promise<void>> {
	const container = await startPostgres()

	const url = container.getConnectionUri()

	vi.stubEnv('DATABASE_URL', url)

	await prepare?.(url)

	await migrate({ url }, migrationsDir)

	return async () => {
		await db.close()

		vi.unstubAllEnvs()

		await container.stop()
	}
}
