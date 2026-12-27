import { sql } from 'saga'
import { dockerAvailable } from 'vali/containers'
import type { EmailLimits, EmailTokenRepository } from '../email-token-repository.js'
import { createEmailTokenRepository } from '../email-token-repository.js'
import { createOAuthRepository } from '../oauth-repository.js'
import type { UserRepository } from '../user-repository.js'
import { createUserRepository } from '../user-repository.js'
import { startTestDb, type TestDb } from './test-db.js'

let testDb: TestDb
let users: UserRepository
let tokens: EmailTokenRepository

const inAnHour = () => new Date(Date.now() + 60 * 60 * 1000)

const insertUser = () => testDb.insertUser({ hashedPassword: 'old-hash' })

async function getUser(userId: string) {
	const rows = await testDb.db.many(
		sql`SELECT hashed_password, is_verified FROM users WHERE id = ${userId}`,
	)

	return rows[0]
}

async function tokenIds(userId: string) {
	const rows = await testDb.db.many(sql`SELECT id FROM email_tokens WHERE user_id = ${userId}`)

	return rows.map((row) => row.id)
}

const link = {
	interval: 60,
	email: { to: 'alice@example.com', verified: true },
	limits: { kind: 'link', total: 100, unverified: 50, recipient: 10 },
} as const

describe.skipIf(!dockerAvailable)('createEmailTokenRepository (integration)', () => {
	beforeAll(async () => {
		testDb = await startTestDb()

		users = createUserRepository(testDb.db)

		tokens = createEmailTokenRepository(testDb.db)
	}, 60_000)

	afterAll(async () => {
		await testDb?.stop()
	})

	beforeEach(async () => {
		await testDb.reset()
	})

	describe('createToken', () => {
		it('stores a link', async () => {
			const userId = await insertUser()

			expect(await tokens.createToken('t1', userId, 'verify_email', inAnHour(), link)).toBe(
				'created',
			)

			expect(await tokenIds(userId)).toEqual(['t1'])
		})

		it('refuses a second link of one purpose within the interval', async () => {
			const userId = await insertUser()

			await tokens.createToken('t1', userId, 'verify_email', inAnHour(), link)

			expect(await tokens.createToken('t2', userId, 'verify_email', inAnHour(), link)).toBe(
				'recently_sent',
			)

			expect(await tokenIds(userId)).toEqual(['t1'])
		})

		it('replaces the last link once the interval passed', async () => {
			const userId = await insertUser()

			await tokens.createToken('t1', userId, 'verify_email', inAnHour(), link)

			await testDb.db.exec(sql`UPDATE email_tokens SET created_at = now() - interval '2 minutes'`)

			expect(await tokens.createToken('t2', userId, 'verify_email', inAnHour(), link)).toBe(
				'created',
			)

			expect(await tokenIds(userId)).toEqual(['t2'])
		})

		it('sends another at once when the last one was forgotten', async () => {
			const userId = await insertUser()

			await tokens.createToken('t1', userId, 'verify_email', inAnHour(), link)

			await tokens.deleteToken('t1')

			expect(await tokens.createToken('t2', userId, 'verify_email', inAnHour(), link)).toBe(
				'created',
			)

			expect(await tokenIds(userId)).toEqual(['t2'])
		})

		it('keeps one link of each purpose', async () => {
			const userId = await insertUser()

			await tokens.createToken('t1', userId, 'verify_email', inAnHour(), link)

			expect(await tokens.createToken('t2', userId, 'reset_password', inAnHour(), link)).toBe(
				'created',
			)

			expect((await tokenIds(userId)).sort()).toEqual(['t1', 't2'])
		})

		it('counts the email that carries the link', async () => {
			const userId = await insertUser()

			await tokens.createToken('t1', userId, 'verify_email', inAnHour(), link)

			const rows = await testDb.db.many(sql`SELECT recipient, verified FROM sent_emails`)

			expect(rows).toEqual([{ recipient: 'alice@example.com', verified: true }])
		})

		it('counts nothing within the interval', async () => {
			const userId = await insertUser()

			await tokens.createToken('t1', userId, 'verify_email', inAnHour(), link)

			await tokens.createToken('t2', userId, 'verify_email', inAnHour(), link)

			const rows = await testDb.db.many(sql`SELECT count(*)::int AS count FROM sent_emails`)

			expect(rows[0].count).toBe(1)
		})

		it('keeps the live link when the email has no room', async () => {
			const userId = await insertUser()

			await tokens.createToken('t1', userId, 'verify_email', inAnHour(), link)

			await testDb.db.exec(sql`UPDATE email_tokens SET created_at = now() - interval '2 minutes'`)

			const full = { ...link, limits: { ...link.limits, recipient: 1 } }

			expect(await tokens.createToken('t2', userId, 'verify_email', inAnHour(), full)).toBe(
				'over_budget',
			)

			expect(await tokenIds(userId)).toEqual(['t1'])
		})
	})

	describe('verifyEmail', () => {
		it('verifies the email once', async () => {
			const userId = await insertUser()

			await tokens.createToken('t1', userId, 'verify_email', inAnHour(), link)

			expect(await tokens.verifyEmail('t1')).toBe(userId)

			expect((await getUser(userId)).is_verified).toBe(true)

			expect(await tokens.verifyEmail('t1')).toBeNull()
		})

		it('ignores an expired link', async () => {
			const userId = await insertUser()

			await tokens.createToken('t1', userId, 'verify_email', new Date(Date.now() - 1000), link)

			expect(await tokens.verifyEmail('t1')).toBeNull()

			expect((await getUser(userId)).is_verified).toBe(false)
		})

		it("won't use a reset link", async () => {
			const userId = await insertUser()

			await tokens.createToken('t1', userId, 'reset_password', inAnHour(), link)

			expect(await tokens.verifyEmail('t1')).toBeNull()

			expect(await tokenIds(userId)).toEqual(['t1'])
		})
	})

	describe('resetPassword', () => {
		it('sets the password, verifies the email and ends every session and link', async () => {
			const userId = await insertUser()

			const { email } = (await users.getUserById(userId)) as { email: string }

			await testDb.db.exec(sql`INSERT INTO failed_logins (email, count) VALUES (${email}, 5)`)

			await tokens.createToken('t1', userId, 'reset_password', inAnHour(), link)

			await tokens.createToken('t2', userId, 'verify_email', inAnHour(), link)

			await testDb.db.exec(
				sql`INSERT INTO sessions (id, user_id, expires_at) VALUES ('s1', ${userId}, now() + interval '1 day')`,
			)

			expect(await tokens.resetPassword('t1', 'new-hash')).toEqual({
				userId,
				emailRestored: false,
			})

			expect(await getUser(userId)).toEqual({ hashed_password: 'new-hash', is_verified: true })

			expect(await tokenIds(userId)).toEqual([])

			const rows = await testDb.db.many(sql`SELECT 1 FROM sessions WHERE user_id = ${userId}`)

			expect(rows).toHaveLength(0)

			const failed = await testDb.db.many(sql`SELECT 1 FROM failed_logins WHERE email = ${email}`)

			expect(failed).toHaveLength(0)
		})

		it.each([
			['the one that resets', 'd1', ['d1']],
			['none when a new browser resets', undefined, []],
		])('keeps %s of the known browsers', async (_, deviceId, kept) => {
			const userId = await insertUser()

			const inAYear = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)

			for (const id of ['d1', 'd2']) await users.rememberDevice(id, userId, inAYear, 20)

			await tokens.createToken('t1', userId, 'reset_password', inAnHour(), link)

			await tokens.resetPassword('t1', 'new-hash', { deviceId })

			const rows = await testDb.db.many(sql`SELECT id FROM known_devices WHERE user_id = ${userId}`)

			expect(rows.map((row) => row.id)).toEqual(kept)
		})

		it('keeps the other ways to sign in, or removes them all when asked', async () => {
			const kept = await insertUser()

			const removed = await insertUser()

			for (const userId of [kept, removed]) {
				await testDb.db.exec(sql`
					INSERT INTO passkeys (id, user_id, public_key, counter, transports)
					VALUES (${`pk-${userId}`}, ${userId}, ${Buffer.from([1])}, 0, '{}')
				`)

				await testDb.db.exec(
					sql`INSERT INTO totp_secrets (user_id, secret, confirmed_at) VALUES (${userId}, ${Buffer.from([1])}, now())`,
				)

				await testDb.db.exec(
					sql`INSERT INTO recovery_codes (user_id, code_hash) VALUES (${userId}, 'c')`,
				)

				await testDb.db.exec(
					sql`INSERT INTO identities (user_id, provider, subject) VALUES (${userId}, 'github', ${userId})`,
				)
			}

			await tokens.createToken('t1', kept, 'reset_password', inAnHour(), link)

			await tokens.createToken('t2', removed, 'reset_password', inAnHour(), link)

			await tokens.resetPassword('t1', 'new-hash')

			await tokens.resetPassword('t2', 'new-hash', { removeSignIns: true })

			const count = (userId: string) =>
				testDb.db.val<number>(sql`
					SELECT (SELECT count(*) FROM passkeys WHERE user_id = ${userId})
						+ (SELECT count(*) FROM totp_secrets WHERE user_id = ${userId})
						+ (SELECT count(*) FROM recovery_codes WHERE user_id = ${userId})
						+ (SELECT count(*) FROM identities WHERE user_id = ${userId})
				`)

			expect(Number(await count(kept))).toBe(4)

			expect(Number(await count(removed))).toBe(0)
		})

		it('changes nothing with an unknown or expired link', async () => {
			const userId = await insertUser()

			await tokens.createToken('t1', userId, 'reset_password', new Date(Date.now() - 1000), link)

			expect(await tokens.resetPassword('t1', 'new-hash')).toBeNull()

			expect(await tokens.resetPassword('nope', 'new-hash')).toBeNull()

			expect(await getUser(userId)).toEqual({ hashed_password: 'old-hash', is_verified: false })
		})

		it("won't use a verification link", async () => {
			const userId = await insertUser()

			await tokens.createToken('t1', userId, 'verify_email', inAnHour(), link)

			expect(await tokens.resetPassword('t1', 'new-hash')).toBeNull()

			expect((await getUser(userId)).hashed_password).toBe('old-hash')
		})
	})

	it('sweeps expired links', async () => {
		const userId = await insertUser()

		await tokens.createToken('t1', userId, 'verify_email', new Date(Date.now() - 1000), link)

		await tokens.createToken('t2', userId, 'reset_password', inAnHour(), link)

		expect(await tokens.deleteExpiredTokens()).toBe(1)

		expect(await tokenIds(userId)).toEqual(['t2'])
	})

	describe('codes', () => {
		const code = { ...link, limits: { ...link.limits, kind: 'code' } } as const

		beforeEach(async () => {
			const userId = await insertUser()

			for (const id of ['s1', 's2']) {
				await testDb.db.exec(
					sql`INSERT INTO sessions (id, user_id, expires_at) VALUES (${id}, ${userId}, now() + interval '1 day')`,
				)
			}
		})

		it('work once, on their own session', async () => {
			expect(await tokens.createCode('s1', 'h1', inAnHour(), code)).toBe('created')

			expect(await tokens.useCode('s2', 'h1')).toBe(false)

			expect(await tokens.useCode('s1', 'wrong')).toBe(false)

			expect(await tokens.useCode('s1', 'h1')).toBe(true)

			expect(await tokens.useCode('s1', 'h1')).toBe(false)
		})

		it('stop working when they expire', async () => {
			await tokens.createCode('s1', 'h1', new Date(Date.now() - 1000), code)

			expect(await tokens.useCode('s1', 'h1')).toBe(false)

			expect(await tokens.deleteExpiredCodes()).toBe(1)
		})

		it('are replaced by a new one after the interval, and not before', async () => {
			await tokens.createCode('s1', 'h1', inAnHour(), code)

			expect(await tokens.createCode('s1', 'h2', inAnHour(), code)).toBe('recently_sent')

			await testDb.db.exec(sql`UPDATE email_codes SET created_at = now() - interval '2 minutes'`)

			expect(await tokens.createCode('s1', 'h3', inAnHour(), code)).toBe('created')

			expect(await tokens.useCode('s1', 'h1')).toBe(false)

			expect(await tokens.useCode('s1', 'h3')).toBe(true)
		})

		it('can be sent again at once after a delete', async () => {
			await tokens.createCode('s1', 'h1', inAnHour(), code)

			await tokens.deleteCode('s1')

			expect(await tokens.createCode('s1', 'h2', inAnHour(), code)).toBe('created')
		})

		it('go with their session', async () => {
			await tokens.createCode('s1', 'h1', inAnHour(), code)

			await testDb.db.exec(sql`DELETE FROM sessions WHERE id = 's1'`)

			expect(await tokens.useCode('s1', 'h1')).toBe(false)
		})
	})

	describe('email changes', () => {
		const LIMIT = 3

		let userId: string

		const insertSession = (id: string, owner: string) =>
			testDb.db.exec(
				sql`INSERT INTO sessions (id, user_id, expires_at) VALUES (${id}, ${owner}, now() + interval '1 day')`,
			)

		const ask = (overrides: Partial<Parameters<typeof tokens.createEmailChange>[0]> = {}) =>
			tokens.createEmailChange(
				{
					userId,
					sessionId: 's1',
					email: 'new@x.dev',
					codeHash: 'new-code',
					expiresAt: inAnHour(),
					...overrides,
				},
				link,
			)

		/** Checks the code and applies the change, with the undo link `undo`. */
		const confirm = async (codeHash = 'new-code', undo: string | null = null) => {
			const change = { userId, sessionId: 's1' }

			const email = await tokens.checkEmailChange({ ...change, codeHash }, LIMIT)

			if (!email) return false

			return tokens.applyEmailChange(
				{ ...change, email },
				undo ? { id: undo, expiresAt: inAnHour() } : null,
			)
		}

		const emailOf = (id: string) =>
			testDb.db.val<string>(sql`SELECT email FROM users WHERE id = ${id}`)

		beforeEach(async () => {
			userId = await testDb.insertUser({ email: 'old@x.dev' })

			await insertSession('s1', userId)
		})

		it('set the email as verified, and end the other sessions, links and codes', async () => {
			await insertSession('s2', userId)

			await tokens.createToken('t1', userId, 'reset_password', inAnHour(), link)

			await tokens.createCode('s1', 'h1', inAnHour(), link)

			await ask()

			expect(await confirm()).toBe(true)

			expect(await emailOf(userId)).toBe('new@x.dev')

			expect(await getUser(userId)).toMatchObject({ is_verified: true })

			expect(await tokenIds(userId)).toEqual([])

			expect(await tokens.useCode('s1', 'h1')).toBe(false)

			expect(await testDb.db.many(sql`SELECT id FROM sessions`)).toEqual([{ id: 's1' }])

			expect(await confirm()).toBe(false)
		})

		it('end after too many wrong codes', async () => {
			await ask()

			for (let i = 0; i < LIMIT; i++) expect(await confirm('wrong')).toBe(false)

			expect(await confirm()).toBe(false)

			expect(await emailOf(userId)).toBe('old@x.dev')
		})

		it('work only on the session that asked', async () => {
			await insertSession('s2', userId)

			await ask({ sessionId: 's2' })

			expect(await confirm()).toBe(false)

			expect(await emailOf(userId)).toBe('old@x.dev')
		})

		it('stop working when they expire', async () => {
			await ask({ expiresAt: new Date(Date.now() - 1000) })

			expect(await confirm()).toBe(false)

			expect(await tokens.deleteExpiredEmailChanges()).toBe(1)
		})

		it('never take the email of another user', async () => {
			await ask()

			const other = await testDb.insertUser({ email: 'new@x.dev' })

			expect(await confirm()).toBe(false)

			expect([await emailOf(userId), await emailOf(other)]).toEqual(['old@x.dev', 'new@x.dev'])
		})

		it('are refused before the owner of the old email hears of them, when the email is taken', async () => {
			await ask()

			await testDb.insertUser({ email: 'new@x.dev' })

			const change = { userId, sessionId: 's1', codeHash: 'new-code' }

			expect(await tokens.checkEmailChange(change, LIMIT)).toBeNull()
		})

		it('leave the reset links of the new email alone', async () => {
			const owner = await testDb.insertUser({ email: 'new@x.dev' })

			const limits = { ...link.limits, recipient: 1 }

			await tokens.createEmailChange(
				{ userId, sessionId: 's1', email: 'new@x.dev', codeHash: 'h', expiresAt: inAnHour() },
				{
					...link,
					email: { to: 'new@x.dev', verified: false },
					limits: { ...limits, kind: 'email_change' },
				},
			)

			expect(
				await tokens.createToken('t1', owner, 'reset_password', inAnHour(), {
					...link,
					email: { to: 'new@x.dev', verified: true },
					limits,
				}),
			).toBe('created')
		})

		it('are replaced after the interval, and not before', async () => {
			await ask()

			await confirm('wrong')

			expect(await ask({ codeHash: 'second' })).toBe('recently_sent')

			await testDb.db.exec(sql`UPDATE email_changes SET created_at = now() - interval '2 minutes'`)

			expect(await ask({ codeHash: 'second' })).toBe('created')

			expect(await testDb.db.val(sql`SELECT failed_tries FROM email_changes`)).toBe(0)

			expect(await confirm()).toBe(false)

			expect(await confirm('second')).toBe(true)
		})

		it('can be asked for again at once after a delete', async () => {
			await ask()

			await tokens.deleteEmailChange(userId)

			expect(await ask()).toBe('created')
		})

		it('change nothing when the change is not the one that was checked', async () => {
			await ask()

			const change = { userId, sessionId: 's1', email: 'else@x.dev' }

			expect(await tokens.applyEmailChange(change, null)).toBe(false)

			expect(await emailOf(userId)).toBe('old@x.dev')
		})

		describe('with an undo link', () => {
			/** Changes the email to `email`, with the undo link `undo`. */
			async function changeTo(email: string, undo: string) {
				await tokens.deleteEmailChange(userId)

				await ask({ email })

				expect(await confirm('new-code', undo)).toBe(true)
			}

			it('give the old email back, with a new password and no other way in', async () => {
				await changeTo('new@x.dev', 'undo')

				await testDb.db.exec(sql`
					INSERT INTO passkeys (id, user_id, public_key, counter, transports)
					VALUES ('pk', ${userId}, ${Buffer.from([1])}, 0, '{}')
				`)

				expect(await tokens.resetPassword('undo', 'new-hash')).toEqual({
					userId,
					emailRestored: true,
				})

				expect(await emailOf(userId)).toBe('old@x.dev')

				expect(await getUser(userId)).toEqual({ hashed_password: 'new-hash', is_verified: true })

				expect(await testDb.db.many(sql`SELECT 1 FROM sessions`)).toEqual([])

				expect(await testDb.db.many(sql`SELECT 1 FROM passkeys`)).toEqual([])

				expect(await tokens.resetPassword('undo', 'again')).toBeNull()
			})

			it('undo the changes that came after, whose links then stop working', async () => {
				await changeTo('thief@x.dev', 'first')

				await changeTo('thief-2@x.dev', 'second')

				await tokens.resetPassword('first', 'new-hash')

				expect(await emailOf(userId)).toBe('old@x.dev')

				expect(await tokens.resetPassword('second', 'thief-hash')).toBeNull()
			})

			it('keep the first link when a later one was used', async () => {
				await changeTo('thief@x.dev', 'first')

				await changeTo('thief-2@x.dev', 'second')

				await tokens.resetPassword('second', 'thief-hash')

				expect(await tokens.resetPassword('first', 'new-hash')).not.toBeNull()

				expect(await emailOf(userId)).toBe('old@x.dev')
			})

			it('hold the old email, so no one else can take it', async () => {
				await changeTo('new@x.dev', 'undo')

				expect(await users.insertUser('old@x.dev', 'h')).toBeNull()

				const identity = { provider: 'github', subject: '1', email: 'old@x.dev' } as const

				expect(await createOAuthRepository(testDb.db).createUserWithIdentity(identity)).toBe(
					'email_exists',
				)

				const other = await testDb.insertUser({ email: 'other@x.dev' })

				await insertSession('s-other', other)

				const change = { userId: other, sessionId: 's-other', email: 'old@x.dev' }

				await ask(change)

				expect(await tokens.applyEmailChange(change, null)).toBe(false)
			})

			it('hold the old email from a sign-up that comes in while the change commits', async () => {
				let signUp: Promise<unknown> | undefined

				await testDb.db.tx(async (tx) => {
					await tx.exec(sql`UPDATE users SET email = 'new@x.dev' WHERE id = ${userId}`)

					await tx.exec(sql`
						INSERT INTO email_reversals (id, user_id, email, expires_at)
						VALUES ('undo', ${userId}, 'old@x.dev', now() + interval '1 day')
					`)

					signUp = users.insertUser('old@x.dev', 'h')

					await vi.waitFor(async () => {
						expect(
							await testDb.db.val(sql`SELECT count(*)::int FROM pg_locks WHERE NOT granted`),
						).toBe(1)
					})
				})

				expect(await signUp).toBeNull()
			})

			it('let the user take the old email again', async () => {
				await changeTo('new@x.dev', 'undo')

				await changeTo('old@x.dev', 'undo-2')

				expect(await emailOf(userId)).toBe('old@x.dev')
			})

			it('stop working when they expire, and free the old email', async () => {
				await changeTo('new@x.dev', 'undo')

				await testDb.db.exec(sql`UPDATE email_reversals SET expires_at = now()`)

				expect(await tokens.resetPassword('undo', 'new-hash')).toBeNull()

				expect(await users.insertUser('old@x.dev', 'h')).not.toBeNull()

				expect(await tokens.deleteExpiredEmailReversals()).toBe(1)
			})
		})
	})

	describe('countSentEmail', () => {
		const limits: EmailLimits = { kind: 'notice', total: 3, unverified: 2, recipient: 2 }

		it('counts emails until the total is reached', async () => {
			expect(await tokens.countSentEmail('a@x.dev', true, limits)).toBe(true)

			expect(await tokens.countSentEmail('b@x.dev', true, limits)).toBe(true)

			expect(await tokens.countSentEmail('c@x.dev', true, limits)).toBe(true)

			expect(await tokens.countSentEmail('d@x.dev', true, limits)).toBe(false)
		})

		it('keeps the rest of the total for verified addresses', async () => {
			await tokens.countSentEmail('a@x.dev', false, limits)

			await tokens.countSentEmail('b@x.dev', false, limits)

			expect(await tokens.countSentEmail('c@x.dev', false, limits)).toBe(false)

			expect(await tokens.countSentEmail('c@x.dev', true, limits)).toBe(true)
		})

		it('limits the emails to one address', async () => {
			await tokens.countSentEmail('a@x.dev', true, limits)

			await tokens.countSentEmail('a@x.dev', true, limits)

			expect(await tokens.countSentEmail('a@x.dev', true, limits)).toBe(false)

			expect(await tokens.countSentEmail('b@x.dev', true, limits)).toBe(true)
		})

		it('limits each kind of email to one address on its own', async () => {
			const roomy = { ...limits, total: 10 }

			await tokens.countSentEmail('a@x.dev', true, { ...roomy, kind: 'code' })

			await tokens.countSentEmail('a@x.dev', true, { ...roomy, kind: 'code' })

			expect(await tokens.countSentEmail('a@x.dev', true, { ...roomy, kind: 'code' })).toBe(false)

			expect(await tokens.countSentEmail('a@x.dev', true, roomy)).toBe(true)
		})

		it('lets only as many through at once as there is room for', async () => {
			const counted = await Promise.all(
				Array.from({ length: 10 }, (_, i) => tokens.countSentEmail(`${i}@x.dev`, true, limits)),
			)

			expect(counted.filter(Boolean)).toHaveLength(3)
		})

		it('forgets emails sent more than a day ago', async () => {
			await testDb.db.exec(
				sql`INSERT INTO sent_emails (recipient, verified, sent_at) VALUES ('a@x.dev', true, now() - interval '25 hours'), ('a@x.dev', true, now() - interval '25 hours')`,
			)

			expect(await tokens.countSentEmail('a@x.dev', true, limits)).toBe(true)

			expect(await tokens.deleteOldSentEmails()).toBe(2)
		})
	})
})
