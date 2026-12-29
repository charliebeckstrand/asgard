import { sql } from 'saga'
import { dockerAvailable } from 'vali/containers'
import { setupTestDb } from '../../../__tests__/test-db.ts'
import { db } from '../../../lib/db.ts'
import { vinyl } from '../index.ts'

const USER = '00000000-0000-4000-8000-000000000001'

const OTHER = '00000000-0000-4000-8000-000000000002'

async function fill(userId: string): Promise<void> {
	await db.exec(sql`
		WITH folder AS (
			INSERT INTO vinyl.folders (user_id, name, position) VALUES (${userId}, 'Jazz', 0)
			RETURNING id
		)
		INSERT INTO vinyl.records (user_id, folder_id, value)
		SELECT ${userId}, id, '{"title":"Kind of Blue"}' FROM folder
	`)

	await db.exec(sql`
		INSERT INTO vinyl.snapshots (user_id, folders, records, photos)
		VALUES (${userId}, '[]', '[]', '{}')
	`)

	await db.exec(sql`INSERT INTO vinyl.collections (user_id) VALUES (${userId})`)
}

const rowsOf = (userId: string) =>
	db.first(sql`
		SELECT
			(SELECT count(*)::int FROM vinyl.records WHERE user_id = ${userId}) AS records,
			(SELECT count(*)::int FROM vinyl.folders WHERE user_id = ${userId}) AS folders,
			(SELECT count(*)::int FROM vinyl.snapshots WHERE user_id = ${userId}) AS snapshots,
			(SELECT count(*)::int FROM vinyl.collections WHERE user_id = ${userId}) AS collections
	`)

describe.skipIf(!dockerAvailable)('vinyl rows', () => {
	setupTestDb()

	beforeEach(async () => {
		await fill(USER)

		await fill(OTHER)
	})

	it('exports the records and folders of one user', async () => {
		expect(await vinyl.exportData(USER)).toEqual({
			folders: [{ id: expect.any(String), name: 'Jazz' }],
			records: [
				{
					id: expect.any(String),
					folder_id: expect.any(String),
					created_at: expect.anything(),
					value: { title: 'Kind of Blue' },
				},
			],
		})
	})

	it('deletes every row of one user', async () => {
		await db.tx((tx) => vinyl.deleteData?.(USER, tx) ?? Promise.resolve())

		expect(await rowsOf(USER)).toEqual({ records: 0, folders: 0, snapshots: 0, collections: 0 })

		expect(await rowsOf(OTHER)).toEqual({ records: 1, folders: 1, snapshots: 1, collections: 1 })
	})
})
