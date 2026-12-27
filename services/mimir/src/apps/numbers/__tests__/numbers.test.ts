vi.mock('../../../lib/documents.ts', () => import('../../../__tests__/documents-mock.ts'))

import { documents } from '../../../__tests__/documents-mock.ts'
import { listNumbers, readNumbersStats, recordNumbersResult } from '../numbers.ts'

const USER = 'user-1'

/** The seed of each run of {@link run}, so each run has a seed of its own. */
let seeds = 0

/** A run of `score` on a new seed. */
const run = (score: number, mode: 'solo' | 'vsCpu' = 'solo') => {
	seeds += 1

	return { seed: `k3x9q${seeds}`, score, mode }
}

/** The count of runs on each score, from the scores of `runs`. */
const counts = (...scores: number[]) =>
	Array.from({ length: 21 }, (_, score) => scores.filter((value) => value === score).length)

beforeEach(() => {
	documents.clear()
})

describe('numbers', () => {
	it('starts with no runs', async () => {
		expect((await readNumbersStats(USER)).solo).toEqual({
			played: 0,
			wins: 0,
			best: null,
			average: null,
			scores: counts(),
			winRate: null,
		})
	})

	it('counts every run of a new seed, and answers the new stats', async () => {
		await recordNumbersResult(USER, run(7))

		await recordNumbersResult(USER, run(20))

		const stats = await recordNumbersResult(USER, run(12))

		expect(stats.solo).toMatchObject({ played: 3, wins: 1, best: 20, average: 13 })

		expect(stats.solo.scores).toEqual(counts(7, 20, 12))

		expect(await readNumbersStats(USER)).toEqual(stats)
	})

	it('keeps the stats of each mode apart', async () => {
		await recordNumbersResult(USER, run(7, 'vsCpu'))

		const stats = await readNumbersStats(USER)

		expect(stats.solo.played).toBe(0)

		expect(stats.vsCpu).toMatchObject({ played: 1, best: 7 })
	})

	it('counts only the first run of a seed in a mode, and answers the stats as they were on a replay', async () => {
		const first = run(4)

		const stats = await recordNumbersResult(USER, first)

		expect(await recordNumbersResult(USER, { ...first, score: 18 })).toEqual(stats)

		expect(await readNumbersStats(USER)).toEqual(stats)

		expect(stats.solo).toMatchObject({ played: 1, best: 4 })

		expect((await listNumbers(USER)).solo.seeds).toEqual([first.seed])

		// The other mode keeps its own seeds.
		await recordNumbersResult(USER, { ...first, mode: 'vsCpu' })

		expect((await readNumbersStats(USER)).vsCpu.played).toBe(1)
	})

	it('counts a run of a seed from before Mimir kept the seeds', async () => {
		documents.set(`${USER}:numbers`, { solo: { scores: counts(4), daily: {} } })

		expect((await recordNumbersResult(USER, run(18))).solo.played).toBe(2)
	})

	it('counts a vs CPU run that tied or lost in the stats', async () => {
		await recordNumbersResult(USER, { ...run(15, 'vsCpu'), beatCpu: false })

		await recordNumbersResult(USER, run(12, 'vsCpu'))

		expect((await readNumbersStats(USER)).vsCpu).toMatchObject({ played: 2, best: 15 })
	})

	it('answers the share of vs CPU runs that beat the CPU, of the runs with an outcome', async () => {
		await recordNumbersResult(USER, { ...run(12, 'vsCpu'), beatCpu: true })

		await recordNumbersResult(USER, { ...run(9, 'vsCpu'), beatCpu: false })

		await recordNumbersResult(USER, { ...run(15, 'vsCpu'), beatCpu: true })

		await recordNumbersResult(USER, { ...run(8, 'vsCpu'), beatCpu: false })

		// A run from an app before `beatCpu` counts in the stats, but not in the share.
		await recordNumbersResult(USER, run(10, 'vsCpu'))

		const stats = await readNumbersStats(USER)

		expect(stats.vsCpu).toMatchObject({ played: 5, winRate: 0.5 })

		expect(stats.solo.winRate).toBeNull()

		expect((await listNumbers(USER)).vsCpu.cpu).toEqual({ played: 4, beat: 2 })
	})

	it('has no share of wins for vs CPU runs from before the outcome counts', async () => {
		await recordNumbersResult(USER, run(10, 'vsCpu'))

		expect((await readNumbersStats(USER)).vsCpu).toMatchObject({ played: 1, winRate: null })

		expect((await listNumbers(USER)).vsCpu).not.toHaveProperty('cpu')
	})

	it('reads a stored mode that is not a mode as empty', async () => {
		documents.set(`${USER}:numbers`, { solo: { scores: [1, 2] }, vsCpu: 'broken' })

		const stats = await readNumbersStats(USER)

		expect(stats.solo.played).toBe(0)

		expect(stats.vsCpu.played).toBe(0)
	})

	it('reads a stored mode with the daily scores of an earlier app, and leaves them out', async () => {
		documents.set(`${USER}:numbers`, { solo: { scores: counts(4), daily: { 20261116: 4 } } })

		expect((await readNumbersStats(USER)).solo.played).toBe(1)

		expect((await listNumbers(USER)).solo).toEqual({ scores: counts(4) })
	})
})
