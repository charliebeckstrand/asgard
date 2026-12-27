vi.mock('../../lib/db.ts')

vi.mock('../../lib/documents.ts')

vi.mock('../../lib/storage.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../lib/storage.ts')>()),
	deleteUserPhotos: vi.fn(),
}))

// Two apps of its own, so this test stays the same as apps come and go. Only
// `notes` keeps rows outside the documents.
const { drafts, notes } = vi.hoisted(() => ({
	drafts: { exportData: vi.fn() },
	notes: { exportData: vi.fn(), deleteData: vi.fn() },
}))

vi.mock('../../apps/index.ts', async () => {
	const { createRouter } = await import('grid')

	return {
		apps: [
			{ name: 'drafts', routes: createRouter(), ...drafts },
			{ name: 'notes', routes: createRouter(), ...notes },
		],
	}
})

import type { Queryable } from 'saga'
import { member, send, USER_ID } from '../../__tests__/client.ts'
import { db } from '../../lib/db.ts'
import { deleteDocuments } from '../../lib/documents.ts'
import { deleteUserPhotos } from '../../lib/storage.ts'

beforeEach(() => {
	vi.resetAllMocks()
})

describe('GET /api/account', () => {
	it("returns each app's data of the user under its name", async () => {
		drafts.exportData.mockResolvedValue({ 2026: 'a draft' })

		notes.exportData.mockResolvedValue([])

		const res = await send('GET', '/api/account')

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ drafts: { 2026: 'a draft' }, notes: [] })

		expect(notes.exportData).toHaveBeenCalledWith(USER_ID)

		expect(res.headers.get('cache-control')).toBe('private, no-store')
	})
})

describe('DELETE /api/account', () => {
	it("deletes all of the user's data in one transaction, whatever their roles", async () => {
		const tx = {} as Queryable

		vi.mocked(db.tx).mockImplementation((run) => run(tx))

		const user = { ...member, roles: [], is_verified: false }

		const res = await send('DELETE', '/api/account', undefined, user)

		expect(res.status).toBe(204)

		expect(deleteDocuments).toHaveBeenCalledWith(USER_ID, tx)

		expect(notes.deleteData).toHaveBeenCalledWith(USER_ID, tx)

		expect(deleteUserPhotos).toHaveBeenCalledWith(USER_ID)
	})

	it('keeps the photos when the data stays', async () => {
		vi.mocked(db.tx).mockRejectedValue(new Error('no connection'))

		expect((await send('DELETE', '/api/account')).status).toBe(500)

		expect(deleteUserPhotos).not.toHaveBeenCalled()
	})

	it('needs a user', async () => {
		const res = await send('DELETE', '/api/account', undefined, null)

		expect(res.status).toBe(401)

		expect(db.tx).not.toHaveBeenCalled()
	})
})
