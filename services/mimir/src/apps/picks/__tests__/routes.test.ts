vi.mock('../picks.ts')

import { send, USER_ID } from '../../../__tests__/client.ts'
import { deletePicks, listPicks, savePicks } from '../picks.ts'

beforeEach(() => {
	vi.resetAllMocks()
})

describe('picks', () => {
	it('lists the picks of a season', async () => {
		vi.mocked(listPicks).mockResolvedValue({ 5: { g1: { team: 't1', line: null } } })

		const res = await send('GET', '/api/predictions/2026')

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ 5: { g1: { team: 't1', line: null } } })

		expect(listPicks).toHaveBeenCalledWith(USER_ID, 2026)
	})

	it('saves the picks of a week', async () => {
		vi.mocked(savePicks).mockImplementation(async (_user, _season, _week, picks) => picks)

		const res = await send('PUT', '/api/predictions/2026/5', {
			picks: { g1: { team: 't1', line: -3.5 } },
		})

		expect(res.status).toBe(200)

		expect(savePicks).toHaveBeenCalledWith(USER_ID, 2026, 5, {
			g1: { team: 't1', line: -3.5 },
		})
	})

	it('deletes the picks of a week', async () => {
		const res = await send('DELETE', '/api/predictions/2026/5')

		expect(res.status).toBe(204)

		expect(deletePicks).toHaveBeenCalledWith(USER_ID, 2026, 5)
	})

	it.each([
		['/api/predictions/1999/5', { g1: { team: 't1', line: null } }],
		['/api/predictions/2026/0', { g1: { team: 't1', line: null } }],
		['/api/predictions/2026/5', { g1: { team: '<script>', line: null } }],
		['/api/predictions/2026/5', { g1: 't1' }],
		['/api/predictions/2026/5', { g1: { team: 't1', line: 99 } }],
		['/api/predictions/2026/5', { g1: { team: 't1' } }],
	])('refuses PUT %s with %j', async (path, picks) => {
		const res = await send('PUT', path, { picks })

		expect(res.status).toBe(400)

		expect(savePicks).not.toHaveBeenCalled()
	})
})
