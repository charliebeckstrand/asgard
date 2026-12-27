vi.mock('../numbers.ts')

import { send, USER_ID } from '../../../__tests__/client.ts'
import { readNumbersStats, recordNumbersResult } from '../numbers.ts'

beforeEach(() => {
	vi.resetAllMocks()
})

describe('numbers', () => {
	const noStats = {
		played: 0,
		wins: 0,
		best: null,
		average: null,
		scores: Array.from({ length: 21 }, () => 0),
		winRate: null,
	}

	const stats = { solo: { ...noStats, played: 1, best: 12, average: 12 }, vsCpu: noStats }

	const result = { seed: 'k3x9q2', score: 12, mode: 'solo' }

	// An app from before the stats dropped the daily streaks sends `today`.
	it.each(['', '?today=20261116'])('reads your stats with %j', async (query) => {
		vi.mocked(readNumbersStats).mockResolvedValue(stats)

		const res = await send('GET', `/api/games/numbers/stats${query}`)

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual(stats)

		expect(readNumbersStats).toHaveBeenCalledWith(USER_ID)
	})

	it('counts a run and answers the new stats', async () => {
		vi.mocked(recordNumbersResult).mockResolvedValue(stats)

		const res = await send('POST', '/api/games/numbers/results', result)

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual(stats)

		expect(recordNumbersResult).toHaveBeenCalledWith(USER_ID, result)
	})

	// An app from before the leaderboards went sends the reader's date, which Mimir drops.
	it('counts a run that comes with `today`, and leaves it out', async () => {
		vi.mocked(recordNumbersResult).mockResolvedValue(stats)

		const res = await send('POST', '/api/games/numbers/results', { ...result, today: '20261116' })

		expect(res.status).toBe(200)

		expect(recordNumbersResult).toHaveBeenCalledWith(USER_ID, result)
	})

	it.each([
		{ score: 21 },
		{ score: 4.5 },
		{ mode: 'group' },
		{ seed: 'K3X9Q2' },
		{ beatCpu: 'yes' },
	])('refuses a result with %j', async (change) => {
		const res = await send('POST', '/api/games/numbers/results', { ...result, ...change })

		expect(res.status).toBe(400)

		expect(recordNumbersResult).not.toHaveBeenCalled()
	})
})
