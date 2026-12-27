import { randomUUID } from 'node:crypto'
import { sql } from 'saga'
import type { User } from 'skuld'
import { dockerAvailable } from 'vali/containers'
import type { UserRepository } from '../user-repository.js'
import { createUserRepository } from '../user-repository.js'
import { startTestDb, type TestDb } from './test-db.js'

let testDb: TestDb
let repo: UserRepository

/** Inserts a user whose email must be new. */
async function insertNew(...args: Parameters<UserRepository['insertUser']>): Promise<User> {
	const user = await repo.insertUser(...args)

	if (!user) throw new Error(`${args[0]} already has an account`)

	return user
}

describe.skipIf(!dockerAvailable)('createUserRepository (integration)', () => {
	beforeAll(async () => {
		testDb = await startTestDb()

		repo = createUserRepository(testDb.db)
	}, 60_000)

	afterAll(async () => {
		await testDb?.stop()
	})

	beforeEach(async () => {
		await testDb.reset()
	})

	describe('insertUser + getUserById', () => {
		it('inserts a user with a version 7 id and retrieves it', async () => {
			const inserted = await insertNew('alice@example.com', 'hash')

			expect(inserted.id.charAt(14)).toBe('7')

			expect(inserted.email).toBe('alice@example.com')

			expect(inserted.name).toBeNull()

			expect(inserted.is_active).toBe(true)

			expect(inserted.is_verified).toBe(false)

			expect(inserted.roles).toEqual(['user'])

			const fetched = await repo.getUserById(inserted.id)

			expect(fetched).not.toBeNull()

			expect(fetched?.email).toBe('alice@example.com')
		})

		it('stores the name given at sign-up', async () => {
			const { id } = await insertNew('ada@example.com', 'hash', 'Ada Lovelace')

			expect((await repo.getUserById(id))?.name).toBe('Ada Lovelace')
		})

		it('returns null for an unknown id', async () => {
			expect(await repo.getUserById(randomUUID())).toBeNull()
		})

		it('inserts nothing for an email that has an account', async () => {
			await insertNew('dup@example.com', 'hash')

			expect(await repo.insertUser('dup@example.com', 'hash')).toBeNull()
		})
	})

	describe('getCredentialsByEmail', () => {
		it('returns credentials for an existing user', async () => {
			const { id } = await insertNew('creds@example.com', 'hashed-pw')

			const creds = await repo.getCredentialsByEmail('creds@example.com')

			expect(creds).toEqual({
				id,
				hashed_password: 'hashed-pw',
				is_active: true,
				is_verified: false,
			})
		})

		it('returns null when the email is unknown', async () => {
			expect(await repo.getCredentialsByEmail('nobody@example.com')).toBeNull()
		})
	})

	describe('getPasswordState', () => {
		/** Moves the time of the password into the past, which no write of a password does. */
		const age = (id: string) =>
			testDb.db.exec(sql`UPDATE users SET password_changed_at = '2026-01-02' WHERE id = ${id}`)

		it('follows each password that the user sets, and no other change', async () => {
			const id = await testDb.insertUser({ email: 'alice@x.dev', hashedPassword: 'old' })

			const first = await repo.getPasswordState(id)

			expect(first).toEqual({ has_password: true, password_changed_at: expect.any(String) })

			await age(id)

			await repo.setUserName(id, 'Alice')

			const aged = await repo.getPasswordState(id)

			expect(aged.password_changed_at).toContain('2026-01-0')

			await repo.replacePassword(id, { current: 'old', hashedPassword: 'new', sessionId: 'this' })

			const changed = (await repo.getPasswordState(id)).password_changed_at as string

			expect(Date.parse(changed)).toBeGreaterThanOrEqual(
				Date.parse(first.password_changed_at as string),
			)
		})

		it('has no time without a password', async () => {
			const id = await testDb.insertUser()

			await testDb.db.exec(sql`UPDATE users SET hashed_password = NULL WHERE id = ${id}`)

			expect(await repo.getPasswordState(id)).toEqual({
				has_password: false,
				password_changed_at: null,
			})
		})
	})

	describe('getUsers', () => {
		it('returns all users ordered by created_at', async () => {
			await insertNew('a@example.com', 'h')

			await new Promise((r) => setTimeout(r, 5))

			await insertNew('b@example.com', 'h')

			await new Promise((r) => setTimeout(r, 5))

			await insertNew('c@example.com', 'h')

			const users = await repo.getUsers()

			expect(users.map((u) => u.email)).toEqual(['a@example.com', 'b@example.com', 'c@example.com'])
		})

		it('returns an empty array when no users exist', async () => {
			expect(await repo.getUsers()).toEqual([])
		})
	})

	describe('setUserName', () => {
		it('sets and clears the name', async () => {
			const id = await testDb.insertUser()

			expect(await repo.setUserName(id, 'Alice')).toMatchObject({ id, name: 'Alice' })

			expect(await repo.setUserName(id, null)).toMatchObject({ id, name: null })
		})

		it('returns null for an unknown id', async () => {
			expect(await repo.setUserName(randomUUID(), 'Alice')).toBeNull()
		})
	})

	describe('passwords', () => {
		/** Two sessions, a reset link and a verification link of the user. */
		async function addSignIns(userId: string) {
			for (const id of ['this', 'other']) {
				await testDb.db.exec(
					sql`INSERT INTO sessions (id, user_id, expires_at) VALUES (${id}, ${userId}, now() + interval '1 day')`,
				)

				await testDb.db.exec(
					sql`INSERT INTO known_devices (id, user_id, expires_at) VALUES (${`d-${id}`}, ${userId}, now() + interval '1 year')`,
				)
			}

			for (const purpose of ['reset_password', 'verify_email']) {
				await testDb.db.exec(
					sql`INSERT INTO email_tokens (id, user_id, purpose, expires_at) VALUES (${purpose}, ${userId}, ${purpose}, now() + interval '1 hour')`,
				)
			}
		}

		const ids = async (rows: Promise<{ id: string }[]>) => (await rows).map(({ id }) => id)

		const sessionIds = () => ids(testDb.db.many(sql`SELECT id FROM sessions ORDER BY id`))

		const deviceIds = () => ids(testDb.db.many(sql`SELECT id FROM known_devices ORDER BY id`))

		it('replaces the password, and ends the other sessions and the reset links', async () => {
			const userId = await testDb.insertUser({ email: 'alice@x.dev', hashedPassword: 'old' })

			await addSignIns(userId)

			const change = {
				current: 'old',
				hashedPassword: 'new',
				sessionId: 'this',
				deviceId: 'd-this',
			}

			expect(await repo.replacePassword(userId, change)).toBe(true)

			expect((await repo.getCredentialsByEmail('alice@x.dev'))?.hashed_password).toBe('new')

			expect(await sessionIds()).toEqual(['this'])

			expect(await deviceIds()).toEqual(['d-this'])

			expect(await ids(testDb.db.many(sql`SELECT id FROM email_tokens`))).toEqual(['verify_email'])
		})

		it.each([null, 'stale'])('changes nothing when the password is not %s', async (current) => {
			const userId = await testDb.insertUser({ email: 'alice@x.dev', hashedPassword: 'old' })

			await addSignIns(userId)

			const change = { current, hashedPassword: 'new', sessionId: 'this' }

			expect(await repo.replacePassword(userId, change)).toBe(false)

			expect((await repo.getCredentialsByEmail('alice@x.dev'))?.hashed_password).toBe('old')

			expect(await sessionIds()).toEqual(['other', 'this'])
		})

		it('removes the password of a user with a passkey, and ends the other sign-ins', async () => {
			const userId = await testDb.insertUser({ email: 'alice@x.dev' })

			await addSignIns(userId)

			await testDb.db.exec(
				sql`INSERT INTO passkeys (id, user_id, public_key) VALUES ('p1', ${userId}, '\\x01')`,
			)

			expect(await repo.removePassword(userId, { sessionId: 'this', deviceId: 'd-this' })).toBe(
				'deleted',
			)

			expect((await repo.getCredentialsByEmail('alice@x.dev'))?.hashed_password).toBeNull()

			expect(await sessionIds()).toEqual(['this'])

			expect(await deviceIds()).toEqual(['d-this'])

			expect(await ids(testDb.db.many(sql`SELECT id FROM email_tokens`))).toEqual(['verify_email'])

			expect(await repo.removePassword(userId, { sessionId: 'this' })).toBe('not_found')
		})

		it('keeps the password of a user with only a connected account', async () => {
			const userId = await testDb.insertUser({ email: 'alice@x.dev', hashedPassword: 'old' })

			await addSignIns(userId)

			await testDb.db.exec(
				sql`INSERT INTO identities (user_id, provider, subject) VALUES (${userId}, 'github', 'gh-1')`,
			)

			expect(await repo.removePassword(userId, { sessionId: 'this' })).toBe('passkey_needed')

			expect((await repo.getCredentialsByEmail('alice@x.dev'))?.hashed_password).toBe('old')

			expect(await sessionIds()).toEqual(['other', 'this'])
		})

		it('sets the first password of an account made with GitHub or Google', async () => {
			const userId = await testDb.insertUser({ email: 'alice@x.dev' })

			await testDb.db.exec(sql`UPDATE users SET hashed_password = NULL WHERE id = ${userId}`)

			const change = { current: null, hashedPassword: 'new', sessionId: 'this' }

			expect(await repo.replacePassword(userId, change)).toBe(true)

			expect((await repo.getCredentialsByEmail('alice@x.dev'))?.hashed_password).toBe('new')
		})
	})

	describe('setUserActive', () => {
		it('updates is_active and refreshes updated_at', async () => {
			// Set on insert, because a trigger overwrites updated_at on every update.
			const before = await testDb.db.one<Pick<User, 'id' | 'updated_at'>>(
				sql`
					INSERT INTO users (email, updated_at)
					VALUES ('flip@example.com', now() - interval '1 minute')
					RETURNING id, updated_at
				`,
			)

			const after = await repo.setUserActive(before.id, false)

			expect(after?.is_active).toBe(false)

			expect(new Date(after?.updated_at as string).getTime()).toBeGreaterThan(
				new Date(before.updated_at).getTime(),
			)
		})

		it('leaves admins alone', async () => {
			const { id } = await insertNew('admin@example.com', 'h')

			await testDb.db.exec(sql`UPDATE users SET roles = '{user,admin}' WHERE id = ${id}`)

			expect(await repo.setUserActive(id, false)).toBeNull()

			expect((await repo.getUserById(id))?.is_active).toBe(true)
		})

		it('returns null for a missing user', async () => {
			expect(await repo.setUserActive(randomUUID(), false)).toBeNull()
		})
	})

	describe('deleteUser', () => {
		it('deletes the user and everything that names them', async () => {
			const { id } = await insertNew('gone@example.com', 'h')

			await testDb.db.exec(
				sql`INSERT INTO sessions (id, user_id, expires_at) VALUES ('s', ${id}, now() + interval '1 day')`,
			)

			expect((await repo.deleteUser(id))?.email).toBe('gone@example.com')

			expect(await repo.getUserById(id)).toBeNull()

			const rowCount = await testDb.db.exec(sql`SELECT 1 FROM sessions WHERE user_id = ${id}`)

			expect(rowCount).toBe(0)
		})

		it('leaves admins alone', async () => {
			const { id } = await insertNew('admin@example.com', 'h')

			await testDb.db.exec(sql`UPDATE users SET roles = '{user,admin}' WHERE id = ${id}`)

			expect(await repo.deleteUser(id)).toBeNull()

			expect(await repo.getUserById(id)).not.toBeNull()
		})
	})

	describe('countFailedLogin', () => {
		it('counts tries up to the limit, then makes the next one wait', async () => {
			for (let i = 0; i < 3; i++) {
				expect(await repo.countFailedLogin('guess@example.com', 3, 60)).toBe(true)
			}

			expect(await repo.countFailedLogin('guess@example.com', 3, 60)).toBe(false)

			const rows = await testDb.db.many(
				sql`SELECT count FROM failed_logins WHERE email = 'guess@example.com'`,
			)

			expect(rows[0].count).toBe(3)
		})

		it('lets a try through once the wait is over', async () => {
			await repo.countFailedLogin('guess@example.com', 1, 60)

			await testDb.db.exec(
				sql`UPDATE failed_logins SET last_failed_at = now() - interval '61 seconds' WHERE email = 'guess@example.com'`,
			)

			expect(await repo.countFailedLogin('guess@example.com', 1, 60)).toBe(true)

			expect(await repo.countFailedLogin('guess@example.com', 1, 60)).toBe(false)
		})

		it('counts each email apart', async () => {
			await repo.countFailedLogin('one@example.com', 1, 60)

			expect(await repo.countFailedLogin('two@example.com', 1, 60)).toBe(true)
		})

		it('starts over after clearFailedLogins', async () => {
			await repo.countFailedLogin('guess@example.com', 1, 60)

			await repo.clearFailedLogins('guess@example.com')

			expect(await repo.countFailedLogin('guess@example.com', 1, 60)).toBe(true)
		})
	})

	describe('deleteStaleFailedLogins', () => {
		it('deletes only counts older than the given age', async () => {
			await repo.countFailedLogin('old@example.com', 5, 60)

			await repo.countFailedLogin('new@example.com', 5, 60)

			await testDb.db.exec(
				sql`UPDATE failed_logins SET last_failed_at = now() - interval '2 days' WHERE email = 'old@example.com'`,
			)

			expect(await repo.deleteStaleFailedLogins(24 * 60 * 60)).toBe(1)

			const rows = await testDb.db.many(sql`SELECT email FROM failed_logins`)

			expect(rows).toEqual([{ email: 'new@example.com' }])
		})
	})
	describe('known devices', () => {
		const inAYear = () => new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)

		it("knows a browser for its user's email only", async () => {
			const alice = await testDb.insertUser({ email: 'alice@example.com' })

			await testDb.insertUser({ email: 'bob@example.com' })

			expect(await repo.rememberDevice('d1', alice, inAYear(), 20)).toBe(true)

			expect(await repo.isKnownDevice('d1', 'alice@example.com')).toBe(true)

			expect(await repo.isKnownDevice('d1', 'bob@example.com')).toBe(false)

			expect(await repo.isKnownDevice('nope', 'alice@example.com')).toBe(false)
		})

		it("refreshes a user's own browser and won't take another user's", async () => {
			const alice = await testDb.insertUser({ email: 'alice@example.com' })

			const bob = await testDb.insertUser({ email: 'bob@example.com' })

			await repo.rememberDevice('d1', alice, inAYear(), 20)

			expect(await repo.rememberDevice('d1', alice, inAYear(), 20)).toBe(true)

			expect(await repo.rememberDevice('d1', bob, inAYear(), 20)).toBe(false)

			expect(await repo.isKnownDevice('d1', 'bob@example.com')).toBe(false)
		})

		it('keeps only the browsers of a user that signed in last', async () => {
			const alice = await testDb.insertUser({ email: 'alice@example.com' })

			// The first browser signs in again after the second.
			for (const [minute, id] of ['d1', 'd2', 'd1', 'd3'].entries()) {
				await repo.rememberDevice(id, alice, new Date(inAYear().getTime() + minute * 60_000), 2)
			}

			expect(await repo.isKnownDevice('d1', 'alice@example.com')).toBe(true)

			expect(await repo.isKnownDevice('d2', 'alice@example.com')).toBe(false)

			expect(await repo.isKnownDevice('d3', 'alice@example.com')).toBe(true)
		})

		it('forgets an expired browser, and sweeps it', async () => {
			const alice = await testDb.insertUser({ email: 'alice@example.com' })

			await repo.rememberDevice('d1', alice, new Date(Date.now() - 1000), 20)

			expect(await repo.isKnownDevice('d1', 'alice@example.com')).toBe(false)

			expect(await repo.deleteExpiredDevices()).toBe(1)
		})
	})

	describe('countSignUp', () => {
		it('counts sign-ups up to the limit, then refuses the next', async () => {
			for (let i = 0; i < 3; i++) {
				expect(await repo.countSignUp('1.2.3.4', 3)).toBe(true)
			}

			expect(await repo.countSignUp('1.2.3.4', 3)).toBe(false)

			const rows = await testDb.db.many(sql`SELECT count(*)::int AS count FROM sign_ups`)

			expect(rows[0].count).toBe(3)
		})

		it('counts each IPv4 address apart', async () => {
			await repo.countSignUp('1.2.3.4', 1)

			expect(await repo.countSignUp('1.2.3.5', 1)).toBe(true)
		})

		it('counts IPv6 addresses in one /64 together', async () => {
			await repo.countSignUp('2001:db8:1:2::1', 1)

			expect(await repo.countSignUp('2001:db8:1:2:ffff::9', 1)).toBe(false)

			expect(await repo.countSignUp('2001:db8:1:3::1', 1)).toBe(true)
		})

		it('lets a sign-up through once the oldest is a day old', async () => {
			await repo.countSignUp('1.2.3.4', 1)

			await testDb.db.exec(sql`UPDATE sign_ups SET created_at = now() - interval '1 day'`)

			expect(await repo.countSignUp('1.2.3.4', 1)).toBe(true)
		})
	})

	describe('deleteOldSignUps', () => {
		it('deletes only counts a day old', async () => {
			await repo.countSignUp('1.2.3.4', 5)

			await repo.countSignUp('5.6.7.8', 5)

			await testDb.db.exec(
				sql`UPDATE sign_ups SET created_at = now() - interval '2 days' WHERE network = '1.2.3.4'`,
			)

			expect(await repo.deleteOldSignUps()).toBe(1)

			const rows = await testDb.db.many(sql`SELECT network FROM sign_ups`)

			expect(rows).toEqual([{ network: '5.6.7.8/32' }])
		})
	})
})
