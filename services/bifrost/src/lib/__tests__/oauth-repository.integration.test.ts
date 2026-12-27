import { randomUUID } from 'node:crypto'
import { dockerAvailable } from 'vali/containers'
import type { EmailTokenRepository } from '../email-token-repository.js'
import { createEmailTokenRepository } from '../email-token-repository.js'
import type { OAuthRepository, StoredOAuthState } from '../oauth-repository.js'
import { createOAuthRepository } from '../oauth-repository.js'
import type { PasskeyRepository } from '../passkey-repository.js'
import { createPasskeyRepository } from '../passkey-repository.js'
import type { SessionRepository } from '../session-repository.js'
import { createSessionRepository } from '../session-repository.js'
import type { UserRepository } from '../user-repository.js'
import { createUserRepository } from '../user-repository.js'
import { startTestDb, type TestDb } from './test-db.js'

let testDb: TestDb
let users: UserRepository
let passkeys: PasskeyRepository
let sessions: SessionRepository
let emailTokens: EmailTokenRepository
let oauth: OAuthRepository

const state: StoredOAuthState = {
	provider: 'github',
	verifier: 'verifier',
	origin: 'https://admin.ivoryimage.dev',
	return_to: '/users',
	user_id: null,
	session_id: null,
}

const inAMinute = () => new Date(Date.now() + 60_000)

/** Signs the user in, and returns the owner of a connect. */
async function signIn(userId: string) {
	const sessionId = randomUUID()

	await sessions.createSession(sessionId, userId, inAMinute(), { limit: 10, twoStep: true })

	return { userId, sessionId }
}

const insertUser = (email?: string) => testDb.insertUser({ email })

async function makeSsoUser(email = `${randomUUID()}@x.dev`, subject: string = randomUUID()) {
	const created = await oauth.createUserWithIdentity({ provider: 'github', subject, email })

	if (created === 'email_exists') throw new Error('email exists')

	return created.userId
}

describe.skipIf(!dockerAvailable)('createOAuthRepository (integration)', () => {
	beforeAll(async () => {
		testDb = await startTestDb()

		users = createUserRepository(testDb.db)

		passkeys = createPasskeyRepository(testDb.db)

		sessions = createSessionRepository(testDb.db)

		emailTokens = createEmailTokenRepository(testDb.db)

		oauth = createOAuthRepository(testDb.db)
	}, 60_000)

	afterAll(async () => {
		await testDb?.stop()
	})

	beforeEach(async () => {
		await testDb.reset()
	})

	describe('states', () => {
		it('returns a live state once', async () => {
			await oauth.createState('s1', state, inAMinute())

			expect(await oauth.useState('s1')).toEqual(state)

			expect(await oauth.useState('s1')).toBeNull()
		})

		it('ignores and sweeps an expired state', async () => {
			await oauth.createState('s1', state, new Date(Date.now() - 1000))

			expect(await oauth.useState('s1')).toBeNull()

			await oauth.createState('s2', state, new Date(Date.now() - 1000))

			await oauth.createState('s3', state, inAMinute())

			expect(await oauth.deleteExpiredStates()).toBe(2)

			expect(await oauth.useState('s3')).toEqual(state)
		})
	})

	describe('createUserWithIdentity', () => {
		it('makes a verified user with no password and the identity', async () => {
			const userId = await makeSsoUser('carol@x.dev', 'gh-1')

			expect(await oauth.findIdentityUser('github', 'gh-1')).toBe(userId)

			expect(await users.getUserById(userId)).toMatchObject({
				email: 'carol@x.dev',
				is_verified: true,
				roles: ['user'],
			})

			expect(await users.getCredentialsByEmail('carol@x.dev')).toMatchObject({
				hashed_password: null,
			})
		})

		it('refuses an email that a user has, and adds nothing', async () => {
			await insertUser('dave@x.dev')

			expect(
				await oauth.createUserWithIdentity({
					provider: 'google',
					subject: 'g-1',
					email: 'dave@x.dev',
				}),
			).toBe('email_exists')

			expect(await oauth.findIdentityUser('google', 'g-1')).toBeNull()
		})
	})

	describe('linkIdentity', () => {
		const identity = { provider: 'google' as const, subject: 'g-1', email: 'erin@x.dev' }

		it('gives the identity to the user, and again is a no-op', async () => {
			const owner = await signIn(await insertUser())

			expect(await oauth.linkIdentity(owner, identity)).toBe('linked')

			expect(await oauth.linkIdentity(owner, identity)).toBe('linked')

			expect(await oauth.getIdentities(owner.userId)).toEqual([
				{ provider: 'google', email: 'erin@x.dev', created_at: expect.anything() },
			])
		})

		it('refuses an identity that another user has', async () => {
			await oauth.linkIdentity(await signIn(await insertUser()), identity)

			expect(await oauth.linkIdentity(await signIn(await insertUser()), identity)).toBe('in_use')
		})

		it('refuses a second account of the same provider', async () => {
			const owner = await signIn(await insertUser())

			await oauth.linkIdentity(owner, identity)

			expect(await oauth.linkIdentity(owner, { ...identity, subject: 'g-2' })).toBe(
				'provider_linked',
			)
		})

		it('refuses a session that ended, and one of another user', async () => {
			const { userId, sessionId } = await signIn(await insertUser())

			const other = await signIn(await insertUser())

			await sessions.deleteSession(sessionId)

			for (const id of [sessionId, other.sessionId, null]) {
				expect(await oauth.linkIdentity({ userId, sessionId: id }, identity)).toBe('session_ended')
			}

			expect(await oauth.findIdentityUser('google', 'g-1')).toBeNull()
		})

		it('lets no connect outlive a password reset', async () => {
			const owner = await signIn(await insertUser())

			await oauth.createState(
				's1',
				{ ...state, user_id: owner.userId, session_id: owner.sessionId },
				inAMinute(),
			)

			await emailTokens.createToken('reset', owner.userId, 'reset_password', inAMinute(), {
				interval: 60,
				email: { to: 'erin@x.dev', verified: true },
				limits: { kind: 'link', total: 10, unverified: 10, recipient: 10 },
			})

			await emailTokens.resetPassword('reset', 'new-hash', { removeSignIns: true })

			expect(await oauth.useState('s1')).toBeNull()

			expect(await oauth.linkIdentity(owner, identity)).toBe('session_ended')
		})
	})

	describe('unlinkIdentity', () => {
		it('removes an identity from a user with a password', async () => {
			const userId = await insertUser()

			await oauth.linkIdentity(await signIn(userId), {
				provider: 'github',
				subject: 'gh-1',
				email: null,
			})

			expect(await oauth.unlinkIdentity(userId, 'github')).toBe('deleted')

			expect(await oauth.findIdentityUser('github', 'gh-1')).toBeNull()
		})

		it('reports an identity the user does not have', async () => {
			expect(await oauth.unlinkIdentity(await insertUser(), 'google')).toBe('not_found')
		})

		it('keeps the only way to sign in', async () => {
			const userId = await makeSsoUser()

			expect(await oauth.unlinkIdentity(userId, 'github')).toBe('last_sign_in')
		})

		it('lets a user without a password go when another identity or a passkey is left', async () => {
			const userId = await makeSsoUser()

			await oauth.linkIdentity(await signIn(userId), {
				provider: 'google',
				subject: 'g-1',
				email: null,
			})

			expect(await oauth.unlinkIdentity(userId, 'github')).toBe('deleted')

			await passkeys.insertPasskey(userId, {
				id: 'p1',
				publicKey: new Uint8Array([1]),
				counter: 0,
				transports: [],
			})

			expect(await oauth.unlinkIdentity(userId, 'google')).toBe('deleted')
		})
	})
})
