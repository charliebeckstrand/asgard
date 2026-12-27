vi.mock('../places/trips.ts')

import { send, USER_ID } from '../../__tests__/client.ts'
import { currentPath } from '../moved-paths.ts'
import { removeTrip } from '../places/trips.ts'

describe('currentPath', () => {
	it.each([
		['/api/trips', '/api/places/trips'],
		['/api/trips/t1/order', '/api/places/trips/t1/order'],
		['/api/predictions/2026/5', '/api/picks/2026/5'],
		['/api/games/numbers/stats', '/api/numbers/stats'],
	])('moves %s to %s', (old, current) => {
		expect(currentPath(old)).toBe(current)
	})

	it.each(['/api/places/trips', '/api/vinyl', '/api/photos/uploads', '/api/tripsx'])(
		'keeps %s',
		(path) => {
			expect(currentPath(path)).toBe(path)
		},
	)
})

describe('a request to an old path', () => {
	it('gets the answer of the route that moved, with its params', async () => {
		const res = await send('DELETE', '/api/trips/t1')

		expect(res.status).toBe(204)

		expect(removeTrip).toHaveBeenCalledWith(USER_ID, 't1')
	})
})
