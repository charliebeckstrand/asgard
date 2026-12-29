import { createRouter } from 'grid'
import { sql } from 'saga'
import { db } from '../../lib/db.ts'
import type { UserEnv } from '../../middleware/user.ts'
import type { App } from '../app.ts'

/**
 * What is left of the vinyl app, which keeps its data on Discogs now. It has no
 * routes. Its tables stay until a migration drops them, so a user's export still
 * has their rows and deleting their account still deletes them.
 */
export const vinyl: App = {
	name: 'vinyl',
	routes: createRouter<UserEnv>(),

	async exportData(userId) {
		const [folders, records] = await Promise.all([
			db.many(sql`SELECT id, name FROM vinyl.folders WHERE user_id = ${userId} ORDER BY position`),
			db.many(sql`
				SELECT id, folder_id, created_at, value FROM vinyl.records
				WHERE user_id = ${userId} ORDER BY created_at DESC, id
			`),
		])

		return { folders, records }
	},

	async deleteData(userId, tx) {
		await tx.exec(sql`DELETE FROM vinyl.records WHERE user_id = ${userId}`)

		await tx.exec(sql`DELETE FROM vinyl.folders WHERE user_id = ${userId}`)

		await tx.exec(sql`DELETE FROM vinyl.snapshots WHERE user_id = ${userId}`)

		await tx.exec(sql`DELETE FROM vinyl.collections WHERE user_id = ${userId}`)
	},
}
