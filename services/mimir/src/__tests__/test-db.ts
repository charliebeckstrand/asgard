import { resolve } from 'node:path'
import { migrate, sql } from 'saga'
import { type StartedPostgreSqlContainer, startPostgres } from 'vali/containers'
import { stubServiceEnv } from 'vali/env'
import { db } from '../lib/db.js'

const migrationsDir = resolve(import.meta.dirname, '../../migrations')

/**
 * Gives the tests of a file a Postgres container with Mimir's migrations applied,
 * and empties every table before each test. `DATABASE_URL` points at it, so the
 * handlers' own `db` reaches it: the pool reads the address on its first query.
 */
export function setupTestDb(): void {
	let container: StartedPostgreSqlContainer | undefined

	beforeAll(async () => {
		container = await startPostgres()

		const url = container.getConnectionUri()

		stubServiceEnv({
			DATABASE_URL: url,
			MIMIR_API_KEY: 'test-mimir-api-key-that-is-at-least-32-chars',
		})

		await migrate({ url }, migrationsDir)
	}, 60_000)

	afterAll(async () => {
		await db.close()

		vi.unstubAllEnvs()

		await container?.stop()
	})

	beforeEach(async () => {
		await db.exec(sql`TRUNCATE documents, vinyl_records, vinyl_folders`)
	})
}
