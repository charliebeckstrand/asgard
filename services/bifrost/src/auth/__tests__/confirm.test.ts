vi.mock('../../lib/repositories.js')

vi.mock('../../lib/breached-passwords.js')

vi.mock('../passkeys.js')

vi.mock('vidar/client')

import { hash, verify } from '@node-rs/argon2'
import type { AuthenticationResponseJSON } from '@simplewebauthn/server'
import { reportEvent } from 'vidar/client'
import { makeSession, USER_ID } from '../../__tests__/fixtures.js'
import { isBreachedPassword } from '../../lib/breached-passwords.js'
import * as repositories from '../../lib/repositories.js'
import {
	addPassword,
	changePassword,
	confirmSession,
	hasPassword,
	removePassword,
} from '../confirm.js'
import { verifyPasskey } from '../passkeys.js'

const IP = '203.0.113.1'

const session = makeSession()

const passkey = { id: 'credential-1' } as AuthenticationResponseJSON

const sessionRepository = vi.mocked(repositories.sessionRepository)

const userRepository = vi.mocked(repositories.userRepository)

let hashed: string

beforeAll(async () => {
	hashed = await hash('correct-password')
})

function storePassword(hashed_password: string | null) {
	userRepository.getCredentialsByEmail.mockResolvedValue({
		id: USER_ID,
		hashed_password,
		is_active: true,
		is_verified: true,
	})
}

beforeEach(() => {
	vi.resetAllMocks()

	storePassword(hashed)

	userRepository.replacePassword.mockResolvedValue(true)

	sessionRepository.failSecondStep.mockResolvedValue(false)

	vi.mocked(isBreachedPassword).mockResolvedValue(false)
})

describe('hasPassword', () => {
	it.each([
		['a password', () => hashed, true],
		['only GitHub or Google', () => null, false],
	])('is right for an account with %s', async (_, stored, expected) => {
		storePassword(stored())

		await expect(hasPassword(session)).resolves.toBe(expected)
	})
})

describe('confirmSession', () => {
	it('confirms the session with the password, which passes no second step', async () => {
		await confirmSession(session, { password: 'correct-password' }, IP)

		expect(sessionRepository.confirmSession).toHaveBeenCalledWith('session-hash')

		expect(sessionRepository.passSecondStep).not.toHaveBeenCalled()
	})

	it('confirms the session with a passkey, which passes the second step', async () => {
		vi.mocked(verifyPasskey).mockResolvedValue(USER_ID)

		await confirmSession(session, { passkey }, IP)

		expect(sessionRepository.passSecondStep).toHaveBeenCalledWith('session-hash')

		expect(sessionRepository.confirmSession).toHaveBeenCalledWith('session-hash')
	})

	it.each([
		['a passkey of another account', 'another-user'],
		['a passkey that does not verify', null],
	])('refuses %s', async (_, userId) => {
		vi.mocked(verifyPasskey).mockResolvedValue(userId)

		await expect(confirmSession(session, { passkey }, IP)).rejects.toMatchObject({
			code: 'passkey_rejected',
		})

		expect(sessionRepository.passSecondStep).not.toHaveBeenCalled()

		expect(sessionRepository.confirmSession).not.toHaveBeenCalled()
	})

	it.each([
		['a wrong password', () => hashed],
		['any password for an account with none', () => null],
	])('refuses %s, and counts and reports the try', async (_, stored) => {
		storePassword(stored())

		await expect(confirmSession(session, { password: 'wrong-password' }, IP)).rejects.toMatchObject(
			{ code: 'password_rejected' },
		)

		expect(sessionRepository.failSecondStep).toHaveBeenCalledWith('session-hash', 5)

		expect(reportEvent).toHaveBeenCalledWith({
			type: 'login_failed',
			ip: IP,
			details: { user_id: USER_ID },
		})

		expect(sessionRepository.confirmSession).not.toHaveBeenCalled()
	})

	it('says so when the wrong try ended the session', async () => {
		sessionRepository.failSecondStep.mockResolvedValue(true)

		await expect(confirmSession(session, { password: 'wrong-password' }, IP)).rejects.toMatchObject(
			{ code: 'sign_in_expired' },
		)
	})
})

describe('changePassword', () => {
	it('replaces the password it checked', async () => {
		await changePassword(session, 'a-new-password', 'correct-password', IP)

		const [userId, change] = userRepository.replacePassword.mock.calls[0] ?? []

		expect(userId).toBe(USER_ID)

		expect(change).toMatchObject({ current: hashed, sessionId: 'session-hash' })

		await expect(verify(change?.hashedPassword ?? '', 'a-new-password')).resolves.toBe(true)
	})

	it('changes nothing when the current password is wrong', async () => {
		await expect(
			changePassword(session, 'a-new-password', 'wrong-password', IP),
		).rejects.toMatchObject({ code: 'password_rejected' })

		expect(userRepository.replacePassword).not.toHaveBeenCalled()
	})

	it('refuses a password known from a data breach', async () => {
		vi.mocked(isBreachedPassword).mockResolvedValue(true)

		await expect(
			changePassword(session, 'a-new-password', 'correct-password', IP),
		).rejects.toMatchObject({ code: 'password_breached' })

		expect(userRepository.replacePassword).not.toHaveBeenCalled()
	})
})

describe('addPassword', () => {
	it('sets a password only where there is none', async () => {
		await addPassword(session, 'a-new-password')

		expect(userRepository.replacePassword).toHaveBeenCalledWith(
			USER_ID,
			expect.objectContaining({ current: null, sessionId: 'session-hash' }),
		)
	})

	it('asks for the current password when the account has one', async () => {
		userRepository.replacePassword.mockResolvedValue(false)

		await expect(addPassword(session, 'a-new-password')).rejects.toMatchObject({
			code: 'password_exists',
		})
	})
})

describe('removePassword', () => {
	it("removes the user's password and keeps this session", async () => {
		userRepository.removePassword.mockResolvedValue('deleted')

		await removePassword(session)

		expect(userRepository.removePassword).toHaveBeenCalledWith(USER_ID, 'session-hash')
	})

	it.each([
		['not_found', 'password_not_found'],
		['passkey_needed', 'passkey_needed'],
	] as const)('refuses when the repository answers %s', async (result, code) => {
		userRepository.removePassword.mockResolvedValue(result)

		await expect(removePassword(session)).rejects.toMatchObject({ code })
	})
})
