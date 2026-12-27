import { z } from '@hono/zod-openapi'

/** The highest score of a numbers run: every slot filled. */
export const MAX_SCORE = 20

const NumbersModeSchema = z
	.enum(['solo', 'vsCpu'], '`mode` must be `solo` or `vsCpu`.')
	.openapi({ description: 'The mode of the run' })

export type NumbersMode = z.infer<typeof NumbersModeSchema>

const SCORE_MESSAGE = `\`score\` must be a whole number from 0 to ${MAX_SCORE}.`

const ScoreSchema = z
	.number(SCORE_MESSAGE)
	.int(SCORE_MESSAGE)
	.min(0, SCORE_MESSAGE)
	.max(MAX_SCORE, SCORE_MESSAGE)

const SEED_MESSAGE = '`seed` must be 1 to 32 lower-case letters and digits.'

export const NumbersResultSchema = z
	.object({
		seed: z.string(SEED_MESSAGE).regex(/^[a-z0-9]{1,32}$/, SEED_MESSAGE),
		score: ScoreSchema,
		mode: NumbersModeSchema,
		beatCpu: z.boolean('`beatCpu` must be true or false.').optional().openapi({
			description:
				'Whether a vs CPU run ended with more slots filled than the CPU, for the share of wins. A solo run ignores it.',
		}),
	})
	.openapi('NumbersResult', {
		description: 'One finished run: a bust, a win, or a reset after the first placement',
	})

export type NumbersResult = z.infer<typeof NumbersResultSchema>

const ScoreCountsSchema = z
	.array(z.number().int().min(0))
	.length(MAX_SCORE + 1)
	.openapi({ description: 'How many runs ended on each score, from 0 to 20' })

/** The results of one mode as Mimir keeps them. */
export const StoredNumbersModeSchema = z.object({
	scores: ScoreCountsSchema,
	cpu: z
		.object({ played: z.number().int().min(0), beat: z.number().int().min(0) })
		.optional()
		.openapi({
			description:
				'Vs CPU only: the runs that came with `beatCpu`, from 2026-11-16, and the runs of those that beat the CPU',
		}),
	seeds: z.array(z.string()).optional().openapi({
		description:
			'The seed of each counted run, from 2026-11-18. A later run of one of these seeds is a replay, and counts nowhere.',
	}),
})

export type StoredNumbersMode = z.infer<typeof StoredNumbersModeSchema>

const StoredNumbersSchema = z
	.object({ solo: StoredNumbersModeSchema, vsCpu: StoredNumbersModeSchema })
	.openapi('StoredNumbers', { description: 'The results of the numbers app, by mode' })

export type StoredNumbers = z.infer<typeof StoredNumbersSchema>

const NumbersModeStatsSchema = z
	.object({
		played: z.number().int().openapi({ description: 'The counted runs' }),
		wins: z.number().int().openapi({ description: 'The runs that filled all 20 slots' }),
		best: z.number().int().nullable().openapi({ description: 'The highest score, or none' }),
		average: z.number().nullable().openapi({ description: 'The mean score, or none' }),
		scores: ScoreCountsSchema,
		winRate: z.number().nullable().openapi({
			description:
				'Vs CPU only: the share, from 0 to 1, of the runs that beat the CPU, of the runs since Mimir counts the outcome (2026-11-16). None for solo, and none before the first such run.',
		}),
	})
	.openapi('NumbersModeStats')

export type NumbersModeStats = z.infer<typeof NumbersModeStatsSchema>

export const NumbersStatsSchema = z
	.object({ solo: NumbersModeStatsSchema, vsCpu: NumbersModeStatsSchema })
	.openapi('NumbersStats', { description: 'The stats of each mode' })

export type NumbersStats = z.infer<typeof NumbersStatsSchema>
