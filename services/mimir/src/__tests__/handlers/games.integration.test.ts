import { copyFile, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dockerAvailable, startPostgres } from 'vali/containers'
import { stubServiceEnv } from 'vali/env'

stubServiceEnv()

const { holder } = vi.hoisted(() => ({ holder: {} as { db?: import('saga').Db } }))

vi.mock('../../lib/db.js', () => ({
	get db() {
		return holder.db
	},
}))

import { createDb, migrate, sql } from 'saga'
import { deleteGames } from '../../handlers/games.js'
import { recordNumbersResult } from '../../handlers/numbers.js'

const migrationsDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../migrations')

/** The id of user `n`. */
const user = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

/** The database, once the suite has started it. */
function database() {
	if (!holder.db) throw new Error('No database')

	return holder.db
}

/** A row of the old leaderboards, with the name of the account, for user `n`. */
async function keepRow(n: number, name: string) {
	await database().exec(sql`
		INSERT INTO game_results (game, mode, day, user_id, score)
		VALUES ('numbers', 'solo', '2026-11-16', ${user(n)}, 10)
	`)

	await database().exec(sql`INSERT INTO game_players (user_id, name) VALUES (${user(n)}, ${name})`)
}

/** The users with a row in `game_results`, and in `game_players`. */
async function usersWithRows() {
	const ids = (rows: { user_id: string }[]) => rows.map((row) => row.user_id)

	return {
		results: ids(await database().many(sql`SELECT user_id FROM game_results ORDER BY user_id`)),
		players: ids(await database().many(sql`SELECT user_id FROM game_players ORDER BY user_id`)),
	}
}

describe.skipIf(!dockerAvailable)('games', () => {
	let stop: () => Promise<unknown>

	beforeAll(async () => {
		const container = await startPostgres()

		holder.db = createDb(() => ({ url: container.getConnectionUri(), max: 10 }))

		stop = () => container.stop()

		// The documents of before the games tables, which their migration copies.
		const first = await mkdtemp(join(tmpdir(), 'mimir-migrations-'))

		await copyFile(
			join(migrationsDir, '0001_create_documents.sql'),
			join(first, '0001_create_documents.sql'),
		)

		await migrate({ url: container.getConnectionUri() }, first)

		const stored = {
			solo: { scores: [], daily: { 20261114: 9, 20261115: 20 } },
			vsCpu: { scores: [], daily: { 20261115: 3 } },
		}

		await holder.db.exec(sql`
			INSERT INTO documents (user_id, name, value) VALUES
				(${user(90)}, 'numbers', ${sql.json(stored)}::jsonb),
				(${user(91)}, 'numbers', ${sql.json({ solo: 'broken', vsCpu: { daily: [] } })}::jsonb),
				(${user(92)}, 'places', ${sql.json({ solo: { daily: { 20261115: 1 } } })}::jsonb)
		`)

		await migrate({ url: container.getConnectionUri() }, migrationsDir)
	}, 60_000)

	afterAll(async () => {
		await holder.db?.close()

		await stop?.()
	})

	// Migration 0002 copies the daily scores to the boards, 0005 clears the vs
	// CPU board, and 0006 deletes the daily board and the daily scores.
	it('deletes the daily scores of the boards and of the numbers documents', async () => {
		const rows = await holder.db?.many(sql`SELECT mode FROM game_results`)

		expect(rows).toEqual([])

		const values = await holder.db?.many(sql`
			SELECT user_id, value FROM documents ORDER BY user_id
		`)

		expect(values).toEqual([
			{ user_id: user(90), value: { solo: { scores: [] }, vsCpu: { scores: [] } } },
			{ user_id: user(91), value: { solo: 'broken', vsCpu: {} } },
			{ user_id: user(92), value: { solo: { daily: { 20261115: 1 } } } },
		])
	})

	it('counts a run in the stats and writes no row of a leaderboard', async () => {
		await recordNumbersResult(user(7), { mode: 'solo', seed: 'k3x9q1', score: 6 })

		expect(await usersWithRows()).toEqual({ results: [], players: [] })
	})

	it("deletes the rows of the user and no one else's", async () => {
		await keepRow(1, 'Ada')

		await keepRow(2, 'Grace')

		onTestFinished(() => deleteGames(user(2)))

		await deleteGames(user(1))

		expect(await usersWithRows()).toEqual({ results: [user(2)], players: [user(2)] })
	})
})
