import { randomUUID } from 'node:crypto'
import { sql } from 'saga'
import { dockerAvailable } from 'vali/containers'
import type { SessionRepository } from '../session-repository.js'
import { createSessionRepository } from '../session-repository.js'
import type { UserRepository } from '../user-repository.js'
import { createUserRepository } from '../user-repository.js'
import { startTestDb, type TestDb } from './test-db.js'

let testDb: TestDb
let users: UserRepository
let sessions: SessionRepository

const inADay = () => new Date(Date.now() + 24 * 60 * 60 * 1000)

const insertUser = (email?: string) => testDb.insertUser({ email })

async function openSession(
	userId: string,
	options: { replacing?: string; limit?: number; twoStep?: boolean } = {},
) {
	const id = randomUUID()

	await sessions.createSession(id, userId, inADay(), { limit: 10, twoStep: false, ...options })

	return id
}

async function sessionIds(userId: string) {
	const rows = await testDb.db.many<{ id: string }>(
		sql`SELECT id FROM sessions WHERE user_id = ${userId} ORDER BY created_at`,
	)

	return rows.map((r) => r.id)
}

describe.skipIf(!dockerAvailable)('createSessionRepository (integration)', () => {
	beforeAll(async () => {
		testDb = await startTestDb()

		users = createUserRepository(testDb.db)

		sessions = createSessionRepository(testDb.db)
	}, 60_000)

	afterAll(async () => {
		await testDb?.stop()
	})

	beforeEach(async () => {
		await testDb.reset()
	})

	describe('createSession', () => {
		it('returns the session with its user', async () => {
			const userId = await insertUser()

			const id = randomUUID()

			const session = await sessions.createSession(id, userId, inADay(), {
				limit: 10,
				twoStep: false,
			})

			expect(session.id).toBe(id)

			expect(session.two_step).toBe(false)

			expect(session.user.id).toBe(userId)

			expect(session.user.name).toBeNull()

			expect(session.user.roles).toEqual(['user'])
		})

		it('starts a session past its second step', async () => {
			const id = await openSession(await insertUser(), { twoStep: true })

			expect((await sessions.findSession(id))?.two_step).toBe(true)
		})

		it('deletes the session it replaces', async () => {
			const userId = await insertUser()

			const old = await openSession(userId)

			const next = await openSession(userId, { replacing: old })

			expect(await sessionIds(userId)).toEqual([next])
		})

		it('keeps only the newest sessions up to the limit', async () => {
			const userId = await insertUser()

			const first = await openSession(userId, { limit: 2 })
			const second = await openSession(userId, { limit: 2 })
			const third = await openSession(userId, { limit: 2 })

			expect(await sessionIds(userId)).toEqual([second, third])

			expect(await sessionIds(userId)).not.toContain(first)
		})

		it('holds the limit under concurrent sign-ins', async () => {
			const userId = await insertUser()

			await Promise.all(Array.from({ length: 5 }, () => openSession(userId, { limit: 2 })))

			expect(await sessionIds(userId)).toHaveLength(2)
		})

		it('keeps the new session when another looks newer', async () => {
			const userId = await insertUser()

			// A sign-in that began later but committed first, while this one waited on the lock.
			await testDb.db.exec(
				sql`INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES ('later', ${userId}, now() + interval '1 second', now() + interval '1 day')`,
			)

			const id = await openSession(userId, { limit: 1 })

			expect(await sessionIds(userId)).toEqual([id])
		})

		it("never touches another user's sessions", async () => {
			const alice = await insertUser()
			const bob = await insertUser()

			const bobs = await openSession(bob, { limit: 1 })

			await openSession(alice, { limit: 1 })

			expect(await sessionIds(bob)).toEqual([bobs])
		})
	})

	describe('findSession', () => {
		it('finds a live session', async () => {
			const userId = await insertUser()

			const id = await openSession(userId)

			expect((await sessions.findSession(id))?.user.id).toBe(userId)
		})

		it('ignores an expired session', async () => {
			const id = await openSession(await insertUser())

			await testDb.db.exec(sql`UPDATE sessions SET expires_at = now() - interval '1 second'`)

			expect(await sessions.findSession(id)).toBeNull()
		})

		it('ignores the session of a deactivated user', async () => {
			const userId = await insertUser()

			const id = await openSession(userId)

			await users.setUserActive(userId, false)

			expect(await sessions.findSession(id)).toBeNull()
		})

		it('reflects a role change at once', async () => {
			const userId = await insertUser()

			const id = await openSession(userId)

			await testDb.db.exec(sql`UPDATE users SET roles = '{user,admin}' WHERE id = ${userId}`)

			expect((await sessions.findSession(id))?.user.roles).toEqual(['user', 'admin'])
		})
	})

	describe('second_step_required', () => {
		const insertPasskey = (userId: string) =>
			testDb.db.exec(
				sql`INSERT INTO passkeys (id, user_id, public_key, counter, transports)
					VALUES (${randomUUID()}, ${userId}, ${Buffer.from([1])}, 0, ${[]})`,
			)

		const insertTotp = (userId: string, confirmed: boolean) =>
			testDb.db.exec(
				sql`INSERT INTO totp_secrets (user_id, secret, confirmed_at)
					VALUES (${userId}, ${Buffer.from([1])}, ${confirmed ? new Date() : null})`,
			)

		it('is false for a user with no second factor', async () => {
			const id = await openSession(await insertUser())

			expect((await sessions.findSession(id))?.second_step_required).toBe(false)
		})

		it('is true for a one-step session of a user with a passkey', async () => {
			const userId = await insertUser()

			await insertPasskey(userId)

			const id = await openSession(userId)

			expect((await sessions.findSession(id))?.second_step_required).toBe(true)
		})

		it('is true with a confirmed authenticator app, and false with a pending one', async () => {
			const confirmed = await insertUser('a@example.com')

			const pending = await insertUser('b@example.com')

			await insertTotp(confirmed, true)

			await insertTotp(pending, false)

			expect((await sessions.findSession(await openSession(confirmed)))?.second_step_required).toBe(
				true,
			)

			expect((await sessions.findSession(await openSession(pending)))?.second_step_required).toBe(
				false,
			)
		})

		it('is false once the session passes its second step', async () => {
			const userId = await insertUser()

			await insertPasskey(userId)

			const id = await openSession(userId)

			await sessions.passSecondStep(id)

			expect((await sessions.findSession(id))?.second_step_required).toBe(false)
		})
	})

	describe('passSecondStep', () => {
		it('marks the session as past its second step and clears its wrong tries', async () => {
			const id = await openSession(await insertUser())

			await sessions.failSecondStep(id, 5)

			await sessions.passSecondStep(id)

			expect((await sessions.findSession(id))?.two_step).toBe(true)

			const rows = await testDb.db.many(sql`SELECT failed_steps FROM sessions WHERE id = ${id}`)

			expect(rows[0].failed_steps).toBe(0)
		})
	})

	describe('failSecondStep', () => {
		it('keeps the session until the wrong tries reach the limit', async () => {
			const id = await openSession(await insertUser())

			expect(await sessions.failSecondStep(id, 2)).toBe(false)

			expect(await sessions.findSession(id)).not.toBeNull()

			expect(await sessions.failSecondStep(id, 2)).toBe(true)

			expect(await sessions.findSession(id)).toBeNull()
		})

		it('lets concurrent wrong tries end the session only once', async () => {
			const id = await openSession(await insertUser())

			const ended = await Promise.all(
				Array.from({ length: 10 }, () => sessions.failSecondStep(id, 5)),
			)

			expect(ended.filter(Boolean)).toHaveLength(1)

			expect(await sessions.findSession(id)).toBeNull()
		})
	})

	describe('deleteUserSessions', () => {
		it('deletes every session but the one to keep', async () => {
			const userId = await insertUser()

			const keep = await openSession(userId)

			await openSession(userId)

			await sessions.deleteUserSessions(userId, { except: keep })

			expect(await sessionIds(userId)).toEqual([keep])
		})

		it('deletes all of them without an exception', async () => {
			const userId = await insertUser()

			await openSession(userId)

			await sessions.deleteUserSessions(userId)

			expect(await sessionIds(userId)).toEqual([])
		})
	})

	it('deleteExpiredSessions removes only expired rows', async () => {
		const userId = await insertUser()

		const expired = await openSession(userId)
		const live = await openSession(userId)

		await testDb.db.exec(
			sql`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE id = ${expired}`,
		)

		expect(await sessions.deleteExpiredSessions()).toBe(1)

		expect(await sessionIds(userId)).toEqual([live])
	})

	it('drops sessions when the user is deleted', async () => {
		const userId = await insertUser()

		await openSession(userId)

		await testDb.db.exec(sql`DELETE FROM users WHERE id = ${userId}`)

		expect(await sessionIds(userId)).toEqual([])
	})
})
