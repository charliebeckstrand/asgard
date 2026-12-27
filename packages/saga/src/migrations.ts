import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from 'pg'
import { type ConnectionOptions, connectionConfig } from './connection.ts'

/**
 * Migrations are SQL files named `NNNN_name.sql`, applied once each, in order,
 * and recorded in `saga.migrations` with a checksum so an edit to an applied
 * file is caught instead of silently diverging from the database.
 *
 * A folder among them, such as `vinyl/`, holds the migrations of one part of the
 * database, with numbers of its own. The files outside a folder apply first, then
 * each folder in the order of its name.
 */

export interface Migration {
	name: string
	checksum: string
	sql: string
}

export interface MigrationStatus {
	name: string
	/** `changed`: applied, but the file differs. `missing`: applied, but the file is gone. */
	state: 'applied' | 'pending' | 'changed' | 'missing'
}

interface AppliedMigration {
	name: string
	checksum: string
}

export class MigrationError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options)

		this.name = 'MigrationError'
	}
}

/** The number of a migration, with its folder: `0001`, or `vinyl/0001`. */
const FILE_NAME = /^((?:[a-z0-9_]+\/)?\d{4})_[a-z0-9_]+\.sql$/

/** Bytes of "saga" as an int32; every migration run in a database holds this lock. */
const LOCK_KEY = 0x53616761

/**
 * How long a migration waits for a lock on a table. Every later query on the
 * table queues behind a waiting `ALTER TABLE`, so a long wait stops the service.
 */
const LOCK_TIMEOUT = '5s'

function checksum(sql: string): string {
	return createHash('sha256').update(sql).digest('hex')
}

/** The migration files in `dir` and its folders, in order. Throws on a misnamed file or a reused number. */
export async function readMigrations(dir: string): Promise<Migration[]> {
	const names = (await readdir(dir, { recursive: true }))
		.filter((name) => name.endsWith('.sql'))
		.sort()

	const numbers = new Map<string, string>()

	for (const name of names) {
		const number = FILE_NAME.exec(name)?.[1]

		if (!number) {
			throw new MigrationError(`${name} must be named NNNN_name.sql in lowercase`)
		}

		const other = numbers.get(number)

		if (other) {
			throw new MigrationError(`${other} and ${name} share the number ${number}`)
		}

		numbers.set(number, name)
	}

	return Promise.all(
		names.map(async (name) => {
			const sql = await readFile(join(dir, name), 'utf-8')

			return { name, checksum: checksum(sql), sql }
		}),
	)
}

/** Compares the files with what the database has applied. */
export function compare(files: Migration[], applied: AppliedMigration[]): MigrationStatus[] {
	const recorded = new Map(applied.map((m) => [m.name, m.checksum]))

	const onDisk = new Set(files.map((m) => m.name))

	const statuses: MigrationStatus[] = files.map(({ name, checksum }) => {
		if (!recorded.has(name)) return { name, state: 'pending' }

		return { name, state: recorded.get(name) === checksum ? 'applied' : 'changed' }
	})

	const missing: MigrationStatus[] = applied
		.filter((m) => !onDisk.has(m.name))
		.map(({ name }) => ({ name, state: 'missing' }))

	return [...statuses, ...missing].sort((a, b) => a.name.localeCompare(b.name))
}

async function connect(connection: ConnectionOptions): Promise<Client> {
	const client = new Client({ ...connectionConfig(connection), application_name: 'saga' })

	// A lost connection fails the query that is running, which reports it. The
	// client also emits it as an event, which would crash the process unheard.
	client.on('error', () => {})

	await client.connect()

	return client
}

async function readApplied(client: Client): Promise<AppliedMigration[]> {
	const { rows } = await client.query<AppliedMigration>(
		'SELECT name, checksum FROM saga.migrations ORDER BY name',
	)

	return rows
}

/**
 * Applies the pending migrations in `dir`, each in its own transaction, and
 * returns their names. One run at a time per database: a second waits for the
 * first. Refuses to start while an applied migration's file has changed. A
 * migration that can't lock a table in five seconds fails, unless its file sets
 * its own `SET LOCAL lock_timeout`.
 */
export async function migrate(connection: ConnectionOptions, dir: string): Promise<string[]> {
	const files = await readMigrations(dir)

	const client = await connect(connection)

	try {
		await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY])

		// Set after the advisory lock, which waits for as long as another run takes.
		await client.query(`SET lock_timeout = '${LOCK_TIMEOUT}'`)

		await client.query('CREATE SCHEMA IF NOT EXISTS saga')

		await client.query(`
			CREATE TABLE IF NOT EXISTS saga.migrations (
				id SERIAL PRIMARY KEY,
				name TEXT NOT NULL UNIQUE,
				checksum TEXT NOT NULL,
				applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
			)
		`)

		const recorded = await readApplied(client)

		const statuses = compare(files, recorded)

		const changed = statuses.filter((s) => s.state === 'changed').map((s) => s.name)

		if (changed.length > 0) {
			throw new MigrationError(
				`Applied migrations were edited: ${changed.join(', ')}. Restore them and add a new migration instead.`,
			)
		}

		const pending = new Set(statuses.filter((s) => s.state === 'pending').map((s) => s.name))

		const applied: string[] = []

		for (const file of files.filter((m) => pending.has(m.name))) {
			try {
				await client.query('BEGIN')

				await client.query(file.sql)

				await client.query('INSERT INTO saga.migrations (name, checksum) VALUES ($1, $2)', [
					file.name,
					file.checksum,
				])

				await client.query('COMMIT')
			} catch (err) {
				// Report the migration's error, not a failed rollback's: ending the
				// session rolls the transaction back anyway.
				await client.query('ROLLBACK').catch(() => {})

				throw new MigrationError(`${file.name} failed: ${(err as Error).message}`, { cause: err })
			}

			applied.push(file.name)
		}

		return applied
	} finally {
		// Ending the session releases the lock.
		await client.end()
	}
}

/** Each migration in `dir` or recorded in the database, and whether it's applied. */
export async function migrationStatus(
	connection: ConnectionOptions,
	dir: string,
): Promise<MigrationStatus[]> {
	const files = await readMigrations(dir)

	const client = await connect(connection)

	try {
		const { rows } = await client.query<{ exists: boolean }>(
			"SELECT to_regclass('saga.migrations') IS NOT NULL AS exists",
		)

		return compare(files, rows[0].exists ? await readApplied(client) : [])
	} finally {
		await client.end()
	}
}

/**
 * Writes an empty migration to `dir`, numbered after the last one there, and
 * returns its file name. Makes the folder for the first one.
 */
export async function createMigration(dir: string, description: string): Promise<string> {
	const slug = description
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_|_$/g, '')

	if (!slug) {
		throw new MigrationError('A migration needs a name, like "add_user_names"')
	}

	await mkdir(dir, { recursive: true })

	const files = await readMigrations(dir)

	// The folders in `dir` have numbers of their own.
	const last = files.findLast(({ name }) => !name.includes('/'))?.name.slice(0, 4) ?? '0000'

	const name = `${String(Number(last) + 1).padStart(4, '0')}_${slug}.sql`

	await writeFile(join(dir, name), '', { flag: 'wx' })

	return name
}
