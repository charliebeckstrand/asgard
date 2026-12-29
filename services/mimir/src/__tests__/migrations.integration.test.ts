import { resolve } from 'node:path'
import { createDb, type Db, migrate, sql } from 'saga'
import { dockerAvailable, type StartedPostgreSqlContainer, startPostgres } from 'vali/containers'
import { apps } from '../apps/index.ts'

// In production the admin user runs the migrations, and Mimir connects as `places`.

const migrationsDir = resolve(import.meta.dirname, '../../migrations')

describe.skipIf(!dockerAvailable)('the `places` user', () => {
	let container: StartedPostgreSqlContainer

	let places: Db

	beforeAll(async () => {
		container = await startPostgres()

		const url = new URL(container.getConnectionUri())

		const admin = createDb(() => ({ url: url.href }))

		await admin.exec(sql`CREATE ROLE places LOGIN PASSWORD 'places'`)

		await migrate({ url: url.href }, migrationsDir)

		// The tables of an app that comes later, as its own migrations would make them.
		await admin.exec(sql`CREATE SCHEMA later_app`)

		await admin.exec(sql`CREATE TABLE later_app.things (id int)`)

		await admin.close()

		url.username = 'places'

		url.password = 'places'

		places = createDb(() => ({ url: url.href }))
	}, 60_000)

	afterAll(async () => {
		await places?.close()

		await container?.stop()
	})

	it("reads and writes every app's tables", async () => {
		// All but `documents`, which `places` owns in production, where Midgard made it.
		const refused = await places.many(sql`
			SELECT schemaname, tablename, privilege
			FROM pg_tables, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS privilege
			WHERE schemaname NOT IN ('pg_catalog', 'information_schema', 'saga')
				AND tablename <> 'documents'
				AND NOT has_table_privilege(format('%I.%I', schemaname, tablename), privilege)
		`)

		expect(refused).toEqual([])

		expect(await places.many(sql`SELECT id FROM later_app.things`)).toEqual([])
	})

	it('finds each schema named after an app that deletes its rows', async () => {
		const schemas = await places.many<{ name: string }>(sql`
			SELECT DISTINCT schemaname AS name FROM pg_tables
			WHERE schemaname NOT IN ('pg_catalog', 'information_schema', 'saga', 'public', 'later_app')
		`)

		const deleting = apps.filter((app) => app.deleteData).map((app) => app.name)

		// An app missing here would keep a user's rows after their account is gone.
		expect(deleting).toEqual(expect.arrayContaining(schemas.map(({ name }) => name)))
	})

	it('changes no schema', async () => {
		await expect(places.exec(sql`CREATE TABLE later_app.extra (id int)`)).rejects.toThrow(
			'permission denied',
		)

		await expect(places.exec(sql`DROP TABLE later_app.things`)).rejects.toThrow('must be owner')
	})
})
