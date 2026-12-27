import { resolve } from 'node:path'
import { migrate, sql } from 'saga'
import { type StartedPostgreSqlContainer, startPostgres } from 'vali/containers'
import { stubServiceEnv } from 'vali/env'
import { db } from '../lib/db.js'

const migrationsDir = resolve(import.meta.dirname, '../../migrations')

/**
 * Gives the tests of a file a Postgres container with Vidar's migrations applied,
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
			VIDAR_API_KEY: 'test-vidar-api-key-that-is-at-least-32-chars',
		})

		await migrate({ url }, migrationsDir)
	}, 60_000)

	afterAll(async () => {
		await db.close()

		vi.unstubAllEnvs()

		await container?.stop()
	})

	beforeEach(async () => {
		await db.exec(sql`TRUNCATE vdr_security_events, vdr_bans, vdr_threats`)
	})
}

/** Stores `count` events of one type from `ip`, `minutesAgo` minutes old. */
export async function insertEvents(
	ip: string,
	eventType: string,
	count: number,
	options: { minutesAgo?: number; email?: (n: number) => string | undefined } = {},
): Promise<void> {
	const { minutesAgo = 0, email } = options

	for (let n = 0; n < count; n++) {
		const address = email?.(n)

		await db.exec(sql`
			INSERT INTO vdr_security_events (ip, event_type, details, service, created_at)
			VALUES (
				${ip},
				${eventType},
				${sql.json(address ? { email: address } : {})},
				'test',
				now() - make_interval(mins => ${minutesAgo}::int)
			)
		`)
	}
}
