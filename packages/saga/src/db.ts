import { Pool, type QueryConfig, type QueryResult, type QueryResultRow, types } from 'pg'
import { type ConnectionOptions, connectionConfig } from './connection.js'
import type { SqlFragment } from './sql.js'

export class NoRowsError extends Error {
	constructor(query?: string) {
		const base = 'Expected at least one row, but got none'

		// The query on one line, so the message reads well in a log.
		super(query ? `${base}: ${query.replace(/\s+/g, ' ').trim()}` : base)

		this.name = 'NoRowsError'
	}
}

export interface Queryable {
	/** The first row, or null when there is none. */
	first<T extends QueryResultRow>(fragment: SqlFragment): Promise<T | null>
	/** The first row. Throws `NoRowsError` when there is none. */
	one<T extends QueryResultRow>(fragment: SqlFragment): Promise<T>
	many<T extends QueryResultRow>(fragment: SqlFragment): Promise<T[]>
	/** Runs a statement and returns the number of rows it touched. */
	exec(fragment: SqlFragment): Promise<number>
	/** The first column of the first row. Throws `NoRowsError` when there is none. */
	val<T>(fragment: SqlFragment): Promise<T>
}

export interface Db extends Queryable {
	/** Runs `fn` in a transaction, committed when it resolves and rolled back when it throws. */
	tx<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>
	/** Whether the database answers. Logs the reason when it doesn't. */
	ping(): Promise<boolean>
	/** Ends the pool. A later query opens a new one. */
	close(): Promise<void>
}

export interface DbConfig extends ConnectionOptions {
	max?: number
	idleTimeoutMillis?: number
	connectionTimeoutMillis?: number
	/** Cancels a statement that runs longer, so one stuck query can't hold a connection. */
	statementTimeoutMillis?: number
	/** Receives failed pings and errors from idle connections. Defaults to the console. */
	logger?: DbLogger
}

/** The part of a pino logger that saga uses. */
interface DbLogger {
	error(details: { err: unknown }, message: string): void
}

const consoleLogger: DbLogger = {
	error({ err }, message) {
		console.error(`[saga] ${message}:`, err instanceof Error ? err.message : err)
	},
}

type Run = <T extends QueryResultRow>(query: QueryConfig) => Promise<QueryResult<T>>

function createQueryable(run: Run): Queryable {
	async function query<T extends QueryResultRow>(fragment: SqlFragment): Promise<QueryResult<T>> {
		return run<T>({ text: fragment.text, values: [...fragment.values] })
	}

	async function one<T extends QueryResultRow>(fragment: SqlFragment): Promise<T> {
		const { rows } = await query<T>(fragment)

		if (rows.length === 0) {
			throw new NoRowsError(fragment.text)
		}

		return rows[0]
	}

	return {
		async first<T extends QueryResultRow>(fragment: SqlFragment) {
			const { rows } = await query<T>(fragment)

			return rows[0] ?? null
		},

		one,

		async many<T extends QueryResultRow>(fragment: SqlFragment) {
			const { rows } = await query<T>(fragment)

			return rows
		},

		async exec(fragment) {
			const { rowCount } = await query(fragment)

			return rowCount ?? 0
		},

		async val<T>(fragment: SqlFragment) {
			return Object.values(await one<Record<string, T>>(fragment))[0]
		},
	}
}

const parseTimestamp = types.getTypeParser(types.builtins.TIMESTAMPTZ)

// Timestamps come back as ISO strings, the shape rows and API schemas use, and
// dates as their `YYYY-MM-DD` text, rather than the Date objects node-postgres
// makes by default. A date's Date is its local midnight, a day off in UTC.
const typeParsers = {
	getTypeParser: ((oid: number, format?: 'text' | 'binary') => {
		if (oid === types.builtins.TIMESTAMPTZ) {
			return (value: string) => parseTimestamp(value).toISOString()
		}

		if (oid === types.builtins.DATE) return (value: string) => value

		return types.getTypeParser(oid, format)
	}) as typeof types.getTypeParser,
}

function createPool({
	max,
	idleTimeoutMillis,
	connectionTimeoutMillis,
	statementTimeoutMillis,
	logger,
	...connection
}: DbConfig & { logger: DbLogger }): Pool {
	const pool = new Pool({
		...connectionConfig(connection),
		max: max ?? 5,
		idleTimeoutMillis: idleTimeoutMillis ?? 30_000,
		connectionTimeoutMillis: connectionTimeoutMillis ?? 5_000,
		statement_timeout: statementTimeoutMillis ?? 30_000,
		types: typeParsers,
	})

	// An idle connection can drop (network blip, database restart). Without a
	// listener, node-postgres raises that as an uncaught exception.
	pool.on('error', (err) => {
		logger.error({ err }, 'idle client error')
	})

	// A connection can also drop during a transaction. The next query on it fails,
	// which reports it, but the client raises its own error event too.
	pool.on('connect', (client) => {
		client.on('error', () => {})
	})

	return pool
}

/**
 * A database handle backed by a connection pool. The pool opens on the first
 * query, so `config` is read then, not when the module defining `db` loads.
 */
export function createDb(config: () => DbConfig): Db {
	let pool: Pool | null = null

	let logger = consoleLogger

	const getPool = (): Pool => {
		if (!pool) {
			const settings = config()

			logger = settings.logger ?? consoleLogger

			pool = createPool({ ...settings, logger })
		}

		return pool
	}

	return {
		...createQueryable((query) => getPool().query(query)),

		async tx(fn) {
			const client = await getPool().connect()

			// A connection that can't roll back is broken, so it's destroyed, not reused.
			let broken: Error | undefined

			try {
				await client.query('BEGIN')

				const result = await fn(createQueryable((query) => client.query(query)))

				const { command } = await client.query('COMMIT')

				// Postgres answers a COMMIT with ROLLBACK, not an error, when a statement
				// failed, which `fn` hides if it catches that error.
				if (command === 'ROLLBACK') {
					throw new Error('Transaction rolled back, because a statement in it failed')
				}

				return result
			} catch (err) {
				await client.query('ROLLBACK').catch((rollbackErr: Error) => {
					broken = rollbackErr
				})

				throw err
			} finally {
				client.release(broken)
			}
		},

		async ping() {
			try {
				await getPool().query('SELECT 1')

				return true
			} catch (err) {
				logger.error({ err }, 'database ping failed')

				return false
			}
		},

		async close() {
			const open = pool

			pool = null

			await open?.end()
		},
	}
}
