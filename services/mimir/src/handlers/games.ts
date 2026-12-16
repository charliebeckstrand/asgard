import { sql } from 'saga'
import { db } from '../lib/db.js'

/**
 * The rows that the leaderboards of the numbers app kept outside the documents:
 * the best score of each user on each board of each day, in `game_results`, and
 * the name of the account of each user, in `game_players`. Charlie removed the
 * leaderboards (2026-12-16), so no run writes them now. They stay until a later
 * migration drops them, and a deleted account still deletes its rows.
 */

/** Deletes the results and the name of the user, for when their account is deleted. */
export async function deleteGames(userId: string): Promise<void> {
	await db.tx(async (tx) => {
		await tx.exec(sql`DELETE FROM game_results WHERE user_id = ${userId}`)

		await tx.exec(sql`DELETE FROM game_players WHERE user_id = ${userId}`)
	})
}
