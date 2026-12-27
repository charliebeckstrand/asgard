// The database for tests of the app, which mock the repositories, so only the health check reaches it.
// Use it with `vi.mock('../../lib/db.ts', () => import('../db-mock.ts'))`.

export const db = { ping: vi.fn().mockResolvedValue(true) }
