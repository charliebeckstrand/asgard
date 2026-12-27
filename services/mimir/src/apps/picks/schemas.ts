import { z } from '@hono/zod-openapi'

/** Weeks in a regular season, with room for one more. */
const MAX_WEEK = 19

/** Games in an NFL week, with room for a larger league. */
const MAX_GAMES = 32

/** The largest point spread a pick can carry, well past any NFL line. */
const MAX_LINE = 50

/** An id of the scoreboard feed, such as a game or a team. Short, so a pick can't carry a payload. */
const FeedIdSchema = z
	.string()
	.regex(/^[A-Za-z0-9_-]{1,32}$/, 'An id must be 1 to 32 letters, digits, `_` or `-`.')

const SEASON_MESSAGE = '`season` must be a year.'

export const SeasonSchema = z.coerce
	.number(SEASON_MESSAGE)
	.int(SEASON_MESSAGE)
	.min(2000, SEASON_MESSAGE)
	.max(2100, SEASON_MESSAGE)
	.openapi({ description: 'The year the season starts in', example: 2026 })

const WEEK_MESSAGE = '`week` must be a week number.'

export const WeekSchema = z.coerce
	.number(WEEK_MESSAGE)
	.int(WEEK_MESSAGE)
	.min(1, WEEK_MESSAGE)
	.max(MAX_WEEK, WEEK_MESSAGE)
	.openapi({ description: 'The week of the regular season, from 1', example: 5 })

/**
 * One pick: the picked team, and the point spread of that team when the pick
 * was saved. The line is `null` when the sportsbooks had no line yet, and the
 * picks app then scores the pick on the closing line.
 */
const PickSchema = z.object({
	team: FeedIdSchema,
	line: z
		.number('`line` must be a number or null.')
		.min(-MAX_LINE, `\`line\` must be within ${MAX_LINE} points.`)
		.max(MAX_LINE, `\`line\` must be within ${MAX_LINE} points.`)
		.nullable(),
})

export const WeekPicksSchema = z
	.record(FeedIdSchema, PickSchema)
	.refine(
		(picks) => Object.keys(picks).length <= MAX_GAMES,
		`A week holds at most ${MAX_GAMES} picks.`,
	)
	.openapi('WeekPicks', {
		description: 'The pick of each game id: the picked team and its line when it was saved',
	})

export type WeekPicks = z.infer<typeof WeekPicksSchema>

export const SeasonPicksSchema = z
	.record(z.string(), WeekPicksSchema)
	.openapi('SeasonPicks', { description: 'The picks of each week with any, by week number' })

export type SeasonPicks = z.infer<typeof SeasonPicksSchema>

export const SavePicksSchema = z.object({ picks: WeekPicksSchema }).openapi('SavePicks')
