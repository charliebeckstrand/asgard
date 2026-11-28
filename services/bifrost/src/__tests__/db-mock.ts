// The database for tests of the app, which mock the repositories, so only the health check reaches it.
// Use it with `vi.mock('../../lib/db.js', () => import('../db-mock.js'))`.

export const db = { ping: vi.fn().mockResolvedValue(true) }
