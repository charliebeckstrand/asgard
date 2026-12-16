import {
	MAX_SCORE,
	type NumbersMode,
	type NumbersModeStats,
	type NumbersResult,
	type NumbersStats,
	type StoredNumbers,
	type StoredNumbersMode,
	StoredNumbersModeSchema,
} from '../lib/schemas.js'
import { changeDocument, readDocument } from './documents.js'

/**
 * The results of the numbers app of each user, in one document. For each mode,
 * the count of runs that ended on each score, and the seed of each counted
 * run. Vs CPU also counts the runs that came with an outcome and the runs of
 * those that beat the CPU. Every other stat comes from these on read.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A mode with no runs yet. */
function emptyMode(): StoredNumbersMode {
	return { scores: Array.from({ length: MAX_SCORE + 1 }, () => 0) }
}

/** The stored document, with an empty mode for each mode that doesn't read as one. */
function stored(document: unknown): StoredNumbers {
	const modes = isRecord(document) ? document : {}

	const read = (mode: NumbersMode) => {
		const parsed = StoredNumbersModeSchema.safeParse(modes[mode])

		return parsed.success ? parsed.data : emptyMode()
	}

	return { solo: read('solo'), vsCpu: read('vsCpu') }
}

function modeStats(mode: StoredNumbersMode): NumbersModeStats {
	const played = mode.scores.reduce((sum, count) => sum + count, 0)

	const total = mode.scores.reduce((sum, count, score) => sum + count * score, 0)

	const best = mode.scores.findLastIndex((count) => count > 0)

	return {
		played,
		wins: mode.scores[MAX_SCORE] ?? 0,
		best: best === -1 ? null : best,
		average: played === 0 ? null : total / played,
		scores: mode.scores,
		winRate: mode.cpu?.played ? mode.cpu.beat / mode.cpu.played : null,
	}
}

function stats(numbers: StoredNumbers): NumbersStats {
	return { solo: modeStats(numbers.solo), vsCpu: modeStats(numbers.vsCpu) }
}

/** The stats of each mode. */
export async function readNumbersStats(userId: string): Promise<NumbersStats> {
	return stats(stored(await readDocument(userId, 'numbers')))
}

/** Every stored result of the user, for their export. */
export async function listNumbers(userId: string): Promise<StoredNumbers> {
	return stored(await readDocument(userId, 'numbers'))
}

/**
 * Counts one finished run, and answers with the new stats. Only the first run
 * of each seed counts in each mode: a replay changes no stat, and the answer
 * is the stats as they were. Mimir does not know the seeds of the runs from
 * before `seeds`.
 */
export async function recordNumbersResult(
	userId: string,
	result: NumbersResult,
): Promise<NumbersStats> {
	return changeDocument(userId, 'numbers', (document) => {
		const numbers = stored(document)

		const mode = numbers[result.mode]

		if (mode.seeds?.includes(result.seed)) return { result: stats(numbers) }

		const scores = mode.scores.map((count, score) => (score === result.score ? count + 1 : count))

		const seeds = [...(mode.seeds ?? []), result.seed]

		// A run from an app before `beatCpu` has no outcome, so it does not count
		// toward the share of wins.
		const cpu =
			result.mode === 'vsCpu' && result.beatCpu !== undefined
				? {
						played: (mode.cpu?.played ?? 0) + 1,
						beat: (mode.cpu?.beat ?? 0) + (result.beatCpu ? 1 : 0),
					}
				: mode.cpu

		const next = { ...numbers, [result.mode]: { scores, ...(cpu && { cpu }), seeds } }

		return { result: stats(next), value: next }
	})
}
