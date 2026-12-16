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
import { readNumbersStats, recordNumbersResult } from '../../handlers/numbers.js'

const migrationsDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../migrations')

/** The id of user `n`. */
const user = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

describe.skipIf(!dockerAvailable)('numbers', () => {
	let stop: () => Promise<unknown>

	beforeAll(async () => {
		const container = await startPostgres()

		holder.db = createDb(() => ({ url: container.getConnectionUri(), max: 10 }))

		stop = () => container.stop()

		// The documents of before the game tables, which migration 0002 copied to them.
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

	// Migration 0006 deletes the daily scores of the numbers documents, and 0007
	// drops the tables of the leaderboards.
	it('leaves the numbers documents with no daily scores, and no table of a leaderboard', async () => {
		const values = await holder.db?.many(sql`
			SELECT user_id, value FROM documents ORDER BY user_id
		`)

		expect(values).toEqual([
			{ user_id: user(90), value: { solo: { scores: [] }, vsCpu: { scores: [] } } },
			{ user_id: user(91), value: { solo: 'broken', vsCpu: {} } },
			{ user_id: user(92), value: { solo: { daily: { 20261115: 1 } } } },
		])

		const tables = await holder.db?.many(sql`
			SELECT tablename FROM pg_tables WHERE tablename IN ('game_results', 'game_players')
		`)

		expect(tables).toEqual([])
	})

	it('counts a run in the stats of the numbers document', async () => {
		await recordNumbersResult(user(7), { mode: 'solo', seed: 'k3x9q1', score: 6 })

		expect((await readNumbersStats(user(7))).solo).toMatchObject({ played: 1, best: 6 })
	})
})
