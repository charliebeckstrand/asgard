import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { createDb, migrate, sql } from 'saga'
import { type StartedPostgreSqlContainer, startPostgres } from 'vali/containers'

const migrationsDir = resolve(import.meta.dirname, '../../../migrations')

/**
 * Gives the tests of a file a Postgres container with bifrost's migrations
 * applied, and empties every table before each test. Returns the `db` to pass to
 * the code under test, and helpers that store rows in it.
 */
export function setupTestDb() {
	let container: StartedPostgreSqlContainer | undefined

	let url = ''

	const db = createDb(() => ({ url }))

	beforeAll(async () => {
		container = await startPostgres()

		url = container.getConnectionUri()

		await migrate({ url }, migrationsDir)
	}, 60_000)

	afterAll(async () => {
		await db.close()

		await container?.stop()
	})

	beforeEach(async () => {
		await db.exec(sql`
			DO $$ BEGIN
				EXECUTE (
					SELECT 'TRUNCATE ' || string_agg(format('%I', tablename), ', ') || ' CASCADE'
					FROM pg_tables
					WHERE schemaname = 'public'
				);
			END $$
		`)
	})

	return {
		db,

		/** Inserts a user, with a random email unless given one, and returns its id. */
		insertUser: (email = `${randomUUID()}@x.dev`, hashedPassword = 'old-hash') =>
			db.val<string>(
				sql`INSERT INTO users (email, hashed_password) VALUES (${email}, ${hashedPassword}) RETURNING id`,
			),

		async makeAdmin(userId: string) {
			await db.exec(sql`UPDATE users SET roles = '{user,admin}' WHERE id = ${userId}`)
		},

		/** Inserts a session that lasts a day. */
		async insertSession(id: string, userId: string) {
			await db.exec(
				sql`INSERT INTO sessions (id, user_id, expires_at) VALUES (${id}, ${userId}, now() + interval '1 day')`,
			)
		},
	}
}
