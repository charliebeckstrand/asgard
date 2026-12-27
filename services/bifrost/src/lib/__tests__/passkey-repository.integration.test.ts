import { randomUUID } from 'node:crypto'
import { sql } from 'saga'
import { dockerAvailable } from 'vali/containers'
import { demote, promote } from '../admins.js'
import type { PasskeyRepository } from '../passkey-repository.js'
import { createPasskeyRepository } from '../passkey-repository.js'
import type { UserRepository } from '../user-repository.js'
import { createUserRepository } from '../user-repository.js'
import { startTestDb, type TestDb } from './test-db.js'

let testDb: TestDb
let users: UserRepository
let passkeys: PasskeyRepository

const inAMinute = () => new Date(Date.now() + 60_000)

const insertUser = (email?: string) => testDb.insertUser({ email })

async function addPasskey(userId: string, id = randomUUID()) {
	await passkeys.insertPasskey(userId, {
		id,
		publicKey: new Uint8Array([1, 2, 3]),
		counter: 0,
		transports: ['internal', 'hybrid'],
	})

	return id
}

async function verify(userId: string) {
	await testDb.db.exec(sql`UPDATE users SET is_verified = true WHERE id = ${userId}`)
}

async function makeAdmin(userId: string) {
	await testDb.db.exec(sql`UPDATE users SET roles = '{user,admin}' WHERE id = ${userId}`)
}

describe.skipIf(!dockerAvailable)('createPasskeyRepository (integration)', () => {
	beforeAll(async () => {
		testDb = await startTestDb()

		users = createUserRepository(testDb.db)

		passkeys = createPasskeyRepository(testDb.db)
	}, 60_000)

	afterAll(async () => {
		await testDb?.stop()
	})

	beforeEach(async () => {
		await testDb.reset()
	})

	describe('passkeys', () => {
		it('stores a passkey and reads it back whole', async () => {
			const userId = await insertUser()

			const id = await addPasskey(userId)

			const stored = await passkeys.findPasskey(id)

			expect(stored).toMatchObject({
				id,
				user_id: userId,
				counter: 0,
				transports: ['internal', 'hybrid'],
			})

			expect(stored?.public_key).toEqual(new Uint8Array([1, 2, 3]))
		})

		it('lists only the passkeys of the user', async () => {
			const userId = await insertUser()

			const mine = await addPasskey(userId)

			await addPasskey(await insertUser())

			expect((await passkeys.getPasskeys(userId)).map((p) => p.id)).toEqual([mine])
		})

		it('stores the counter as a number', async () => {
			const id = await addPasskey(await insertUser())

			await passkeys.recordUse(id, 7)

			expect((await passkeys.findPasskey(id))?.counter).toBe(7)
		})

		it('records when a passkey was last used', async () => {
			const id = await addPasskey(await insertUser())

			expect((await passkeys.findPasskey(id))?.last_used_at).toBeNull()

			await passkeys.recordUse(id, 1)

			expect((await passkeys.findPasskey(id))?.last_used_at).not.toBeNull()
		})

		it('renames only a passkey of the user', async () => {
			const userId = await insertUser()

			const id = await addPasskey(userId)

			await expect(passkeys.renamePasskey(id, await insertUser(), 'Stolen')).resolves.toBeNull()

			await expect(passkeys.renamePasskey(id, userId, 'Phone')).resolves.toMatchObject({
				id,
				name: 'Phone',
			})

			expect((await passkeys.findPasskey(id))?.name).toBe('Phone')
		})

		it('rejects a credential ID that is already registered', async () => {
			const id = await addPasskey(await insertUser())

			await expect(addPasskey(await insertUser(), id)).rejects.toThrow()
		})
	})

	describe('deletePasskey', () => {
		it("deletes the user's passkey", async () => {
			const userId = await insertUser()

			const id = await addPasskey(userId)

			expect(await passkeys.deletePasskey(id, userId)).toBe('deleted')

			expect(await passkeys.findPasskey(id)).toBeNull()
		})

		it("won't delete another user's passkey", async () => {
			const id = await addPasskey(await insertUser())

			expect(await passkeys.deletePasskey(id, await insertUser())).toBe('not_found')

			expect(await passkeys.findPasskey(id)).not.toBeNull()
		})

		it('lets an admin delete their last passkey', async () => {
			const adminId = await insertUser()

			const id = await addPasskey(adminId)

			await makeAdmin(adminId)

			expect(await passkeys.deletePasskey(id, adminId)).toBe('deleted')

			expect(await passkeys.findPasskey(id)).toBeNull()
		})

		it('keeps the last passkey of a user with no other way to sign in', async () => {
			const userId = await insertUser()

			const ids = [await addPasskey(userId), await addPasskey(userId)]

			const strangers = await addPasskey(await insertUser())

			await users.removePassword(userId, { sessionId: 'this' })

			// Both at once: only one may go.
			const results = await Promise.all(ids.map((id) => passkeys.deletePasskey(id, userId)))

			expect(results.toSorted()).toEqual(['deleted', 'last_sign_in'])

			expect(await passkeys.deletePasskey(strangers, userId)).toBe('not_found')
		})

		it('keeps a way to sign in when the password and the passkey go at once', async () => {
			const userId = await insertUser()

			const id = await addPasskey(userId)

			const results = await Promise.all([
				users.removePassword(userId, { sessionId: 'this' }),
				passkeys.deletePasskey(id, userId),
			])

			expect(results.filter((result) => result === 'deleted')).toHaveLength(1)
		})

		it('deletes the passkeys with their user', async () => {
			const userId = await insertUser()

			const id = await addPasskey(userId)

			await testDb.db.exec(sql`DELETE FROM users WHERE id = ${userId}`)

			expect(await passkeys.findPasskey(id)).toBeNull()
		})
	})

	describe('challenges', () => {
		it('uses a sign-in challenge once', async () => {
			await passkeys.createChallenge('c1', null, inAMinute())

			expect(await passkeys.useChallenge('c1', null)).toBe(true)

			expect(await passkeys.useChallenge('c1', null)).toBe(false)
		})

		it('uses a registration challenge only for its user', async () => {
			const userId = await insertUser()

			await passkeys.createChallenge('c1', userId, inAMinute())

			expect(await passkeys.useChallenge('c1', null)).toBe(false)

			expect(await passkeys.useChallenge('c1', await insertUser())).toBe(false)

			expect(await passkeys.useChallenge('c1', userId)).toBe(true)
		})

		it("won't use a registration challenge to sign in, or the reverse", async () => {
			const userId = await insertUser()

			await passkeys.createChallenge('sign-in', null, inAMinute())

			expect(await passkeys.useChallenge('sign-in', userId)).toBe(false)
		})

		it('ignores an expired challenge and sweeps it', async () => {
			await passkeys.createChallenge('old', null, new Date(Date.now() - 1000))

			await passkeys.createChallenge('live', null, inAMinute())

			expect(await passkeys.useChallenge('old', null)).toBe(false)

			expect(await passkeys.deleteExpiredChallenges()).toBe(1)

			expect(await passkeys.useChallenge('live', null)).toBe(true)
		})
	})

	describe('admins', () => {
		async function roles(userId: string) {
			return (await users.getUserById(userId))?.roles
		}

		it('promotes a user, and ends their sessions', async () => {
			const userId = await insertUser('alice@x.dev')

			await verify(userId)

			await testDb.db.exec(
				sql`INSERT INTO sessions (id, user_id, expires_at) VALUES ('s1', ${userId}, now() + interval '1 day')`,
			)

			expect(await promote(testDb.db, ' Alice@X.dev ')).toBe('promoted')

			expect(await roles(userId)).toEqual(['user', 'admin'])

			const rows = await testDb.db.many(sql`SELECT 1 FROM sessions WHERE user_id = ${userId}`)

			expect(rows).toHaveLength(0)
		})

		it('adds the admin role only once', async () => {
			const userId = await insertUser('dan@x.dev')

			await verify(userId)

			await promote(testDb.db, 'dan@x.dev')

			await promote(testDb.db, 'dan@x.dev')

			expect(await roles(userId)).toEqual(['user', 'admin'])
		})

		it("won't promote a user who hasn't verified their email", async () => {
			const userId = await insertUser('erin@x.dev')

			expect(await promote(testDb.db, 'erin@x.dev')).toBe('unverified')

			expect(await roles(userId)).toEqual(['user'])
		})

		it('reports an unknown email', async () => {
			expect(await promote(testDb.db, 'nobody@x.dev')).toBe('not_found')

			expect(await demote(testDb.db, 'nobody@x.dev')).toBe('not_found')
		})

		it('demotes an admin', async () => {
			const userId = await insertUser('carol@x.dev')

			await makeAdmin(userId)

			expect(await demote(testDb.db, 'carol@x.dev')).toBe('demoted')

			expect(await roles(userId)).toEqual(['user'])
		})

		it('deletes the recovery codes of a demoted admin with no other factor', async () => {
			const alone = await insertUser('dave@x.dev')

			const withPasskey = await insertUser('fay@x.dev')

			await addPasskey(withPasskey)

			for (const userId of [alone, withPasskey]) {
				await makeAdmin(userId)

				await testDb.db.exec(
					sql`INSERT INTO recovery_codes (user_id, code_hash) VALUES (${userId}, 'h')`,
				)
			}

			await demote(testDb.db, 'dave@x.dev')

			await demote(testDb.db, 'fay@x.dev')

			const rows = await testDb.db.many(sql`SELECT user_id FROM recovery_codes`)

			expect(rows).toEqual([{ user_id: withPasskey }])
		})
	})
})
