const { mockVerifyPasskey } = vi.hoisted(() => ({
	mockVerifyPasskey: vi.fn(),
}))

vi.mock('../passkeys.js', () => ({
	verifyPasskey: (...args: unknown[]) => mockVerifyPasskey(...args),
}))

const { env } = vi.hoisted(() => ({
	env: { PASSKEY_DOMAIN: 'ivoryimage.dev' } as {
		PASSKEY_DOMAIN: string
		MFA_ENCRYPTION_KEY?: string
	},
}))

vi.mock('../../lib/env.js', () => ({ environment: () => env }))

vi.mock('../../lib/repositories.js')

vi.mock('vidar/client')

import type { AuthenticationResponseJSON } from '@simplewebauthn/server'
import { reportEvent } from 'vidar/client'
import { makeSession, makeUser, USER_ID } from '../../__tests__/fixtures.js'
import * as repositories from '../../lib/repositories.js'
import {
	checkMfaKey,
	confirmTotp,
	deleteTotp,
	FAILED_STEP_WAIT_SECONDS,
	generateRecoveryCodes,
	MAX_FAILED_STEPS,
	RECOVERY_CODE_COUNT,
	secondFactorMethods,
	startTotpSetup,
	verifySession,
} from '../mfa.js'
import { hashToken } from '../sessions.js'
import { encryptSecret, totpCode, totpStep } from '../totp.js'
import { MAX_SESSION_TRIES } from '../tries.js'

const IP = '203.0.113.1'

const KEY = 'k'.repeat(32)

const user = makeUser({ is_verified: false })

const session = makeSession({ id: 'session-1', user })

const secret = Buffer.from('12345678901234567890')

const mfaRepository = vi.mocked(repositories.mfaRepository)

const emailTokenRepository = vi.mocked(repositories.emailTokenRepository)

const sessionRepository = vi.mocked(repositories.sessionRepository)

beforeEach(() => {
	vi.resetAllMocks()

	env.MFA_ENCRYPTION_KEY = KEY

	mfaRepository.getFactors.mockResolvedValue({
		email: false,
		passkeys: 0,
		totp: true,
		recovery_codes: 10,
	})

	mfaRepository.getTotp.mockResolvedValue({
		secret: encryptSecret(secret, KEY),
		last_step: 0,
		confirmed: true,
	})

	mfaRepository.getLatestSecret.mockResolvedValue(new Uint8Array(encryptSecret(secret, KEY)))

	mfaRepository.setPendingTotp.mockResolvedValue('created')

	mfaRepository.confirmTotp.mockResolvedValue(true)

	mfaRepository.useTotpStep.mockResolvedValue(true)

	mfaRepository.deleteTotp.mockResolvedValue('deleted')

	mfaRepository.useRecoveryCode.mockResolvedValue(true)

	mfaRepository.countFailedStep.mockResolvedValue(true)

	sessionRepository.countTry.mockResolvedValue(1)
})

describe('secondFactorMethods', () => {
	it.each([
		[{ email: false, passkeys: 0, totp: false, recovery_codes: 0 }, []],
		[{ email: false, passkeys: 0, totp: false, recovery_codes: 4 }, []],
		[{ email: true, passkeys: 0, totp: false, recovery_codes: 0 }, ['email']],
		[
			{ email: true, passkeys: 1, totp: false, recovery_codes: 2 },
			['email', 'passkey', 'recovery_code'],
		],
		[{ email: false, passkeys: 2, totp: false, recovery_codes: 0 }, ['passkey']],
		[{ email: false, passkeys: 0, totp: true, recovery_codes: 1 }, ['totp', 'recovery_code']],
		[
			{ email: false, passkeys: 1, totp: true, recovery_codes: 3 },
			['passkey', 'totp', 'recovery_code'],
		],
	])('offers %o as %o', (factors, methods) => {
		expect(secondFactorMethods(factors)).toEqual(methods)
	})
})

describe('checkMfaKey', () => {
	it('accepts a key that decrypts the stored secrets', async () => {
		expect(await checkMfaKey()).toBeNull()
	})

	it('accepts any key, or none, when no secrets are stored', async () => {
		mfaRepository.getLatestSecret.mockResolvedValue(null)

		expect(await checkMfaKey()).toBeNull()

		env.MFA_ENCRYPTION_KEY = undefined

		expect(await checkMfaKey()).toBeNull()
	})

	it('refuses a different key', async () => {
		env.MFA_ENCRYPTION_KEY = 'd'.repeat(32)

		expect(await checkMfaKey()).toMatch('does not decrypt')
	})

	it('refuses a missing key when secrets are stored', async () => {
		env.MFA_ENCRYPTION_KEY = undefined

		expect(await checkMfaKey()).toMatch('is unset')
	})
})

describe('verifySession', () => {
	it('passes the session with a current authenticator code and records its step', async () => {
		await verifySession(session, { totp: totpCode(secret, totpStep()) }, IP)

		expect(mfaRepository.useTotpStep).toHaveBeenCalledWith(USER_ID, expect.any(Number))

		expect(sessionRepository.passSecondStep).toHaveBeenCalledWith('session-1')

		expect(sessionRepository.deleteSession).not.toHaveBeenCalled()

		expect(mfaRepository.clearFailedSteps).toHaveBeenCalledWith(USER_ID)
	})

	it('counts each try against the user, across sessions, before checking it', async () => {
		await verifySession(session, { totp: '000000' }, IP).catch(() => {})

		expect(mfaRepository.countFailedStep).toHaveBeenCalledWith(
			USER_ID,
			MAX_FAILED_STEPS,
			FAILED_STEP_WAIT_SECONDS,
		)

		expect(mfaRepository.clearFailedSteps).not.toHaveBeenCalled()
	})

	it('makes the user wait past their wrong tries, even with a right code', async () => {
		mfaRepository.countFailedStep.mockResolvedValueOnce(false)

		await expect(
			verifySession(session, { totp: totpCode(secret, totpStep()) }, IP),
		).rejects.toMatchObject({ code: 'too_many_steps' })

		expect(mfaRepository.useTotpStep).not.toHaveBeenCalled()

		expect(sessionRepository.passSecondStep).not.toHaveBeenCalled()
	})

	it('refuses a replayed authenticator code', async () => {
		mfaRepository.useTotpStep.mockResolvedValueOnce(false)

		await expect(
			verifySession(session, { totp: totpCode(secret, totpStep()) }, IP),
		).rejects.toMatchObject({ code: 'code_rejected' })

		expect(sessionRepository.passSecondStep).not.toHaveBeenCalled()
	})

	it('counts a wrong authenticator code against the session and reports it', async () => {
		const wrong = totpCode(secret, totpStep() + 5)

		await expect(verifySession(session, { totp: wrong }, '203.0.113.7')).rejects.toMatchObject({
			code: 'code_rejected',
		})

		expect(sessionRepository.countTry).toHaveBeenCalledWith('session-1', MAX_SESSION_TRIES)

		expect(reportEvent).toHaveBeenCalledWith({
			type: 'login_failed',
			ip: '203.0.113.7',
			details: { user_id: USER_ID, method: 'totp' },
		})
	})

	it('ends the session at the last wrong try', async () => {
		sessionRepository.countTry.mockResolvedValueOnce(MAX_SESSION_TRIES)

		await expect(verifySession(session, { totp: '000000' }, IP)).rejects.toMatchObject({
			code: 'sign_in_expired',
		})

		expect(sessionRepository.deleteSession).toHaveBeenCalledWith('session-1')
	})

	it('checks no try past the limit, even with a right code', async () => {
		sessionRepository.countTry.mockResolvedValueOnce(null)

		await expect(
			verifySession(session, { totp: totpCode(secret, totpStep()) }, IP),
		).rejects.toMatchObject({ code: 'sign_in_expired' })

		expect(mfaRepository.useTotpStep).not.toHaveBeenCalled()
	})

	it('refuses an authenticator code when the app is not confirmed', async () => {
		mfaRepository.getTotp.mockResolvedValueOnce({
			secret: encryptSecret(secret, KEY),
			last_step: 0,
			confirmed: false,
		})

		await expect(
			verifySession(session, { totp: totpCode(secret, totpStep()) }, IP),
		).rejects.toMatchObject({ code: 'code_rejected' })
	})

	it('passes the session with its emailed code', async () => {
		emailTokenRepository.useCode.mockResolvedValueOnce(true)

		await verifySession(session, { email_code: '012345' }, IP)

		expect(emailTokenRepository.useCode).toHaveBeenCalledWith('session-1', hashToken('012345'))

		expect(sessionRepository.passSecondStep).toHaveBeenCalledWith('session-1')
	})

	it('counts a wrong emailed code against the session', async () => {
		emailTokenRepository.useCode.mockResolvedValueOnce(false)

		await expect(verifySession(session, { email_code: '000000' }, IP)).rejects.toMatchObject({
			code: 'code_rejected',
		})

		expect(sessionRepository.countTry).toHaveBeenCalledWith('session-1', MAX_SESSION_TRIES)
	})

	it('uses a recovery code whatever its case and dashes', async () => {
		await verifySession(session, { recovery_code: 'ABCDE-FGHJK' }, IP)

		const [, lower] = mfaRepository.useRecoveryCode.mock.calls[0] ?? []

		await verifySession(session, { recovery_code: 'abcdefghjk' }, IP)

		expect(mfaRepository.useRecoveryCode.mock.calls[1]?.[1]).toBe(lower)
	})

	it('refuses a used or unknown recovery code', async () => {
		mfaRepository.useRecoveryCode.mockResolvedValueOnce(false)

		await expect(
			verifySession(session, { recovery_code: 'abcde-fghjk' }, IP),
		).rejects.toMatchObject({
			code: 'code_rejected',
		})
	})

	it("accepts the user's own passkey", async () => {
		mockVerifyPasskey.mockResolvedValueOnce(USER_ID)

		const passkey = { id: 'credential-1' } as AuthenticationResponseJSON

		await verifySession(session, { passkey }, IP)

		expect(sessionRepository.passSecondStep).toHaveBeenCalledWith('session-1')
	})

	it("refuses another user's passkey", async () => {
		mockVerifyPasskey.mockResolvedValueOnce('00000000-0000-4000-8000-000000000002')

		const passkey = { id: 'credential-9' } as AuthenticationResponseJSON

		await expect(verifySession(session, { passkey }, IP)).rejects.toMatchObject({
			code: 'code_rejected',
		})
	})

	it('refuses a passkey that fails to verify', async () => {
		mockVerifyPasskey.mockResolvedValueOnce(null)

		const passkey = { id: 'credential-1' } as AuthenticationResponseJSON

		await expect(verifySession(session, { passkey }, IP)).rejects.toMatchObject({
			code: 'code_rejected',
		})
	})

	it('refuses a user without a second factor', async () => {
		mfaRepository.getFactors.mockResolvedValueOnce({
			email: false,
			passkeys: 0,
			totp: false,
			recovery_codes: 0,
		})

		await expect(verifySession(session, { totp: '123456' }, IP)).rejects.toMatchObject({
			code: 'no_second_factor',
		})

		expect(sessionRepository.countTry).not.toHaveBeenCalled()

		expect(mfaRepository.countFailedStep).not.toHaveBeenCalled()
	})
})

describe('startTotpSetup', () => {
	it('stores the secret encrypted and returns it with its URI', async () => {
		const { secret: shown, uri } = await startTotpSetup(user)

		const [userId, stored] = mfaRepository.setPendingTotp.mock.calls[0] ?? []

		expect(userId).toBe(USER_ID)

		expect(Buffer.from(stored as Uint8Array).toString('latin1')).not.toContain(shown)

		expect(uri).toContain(`secret=${shown}`)

		expect(uri).toContain('issuer=ivoryimage.dev')
	})

	it('refuses while an authenticator app is on', async () => {
		mfaRepository.setPendingTotp.mockResolvedValueOnce('exists')

		await expect(startTotpSetup(user)).rejects.toMatchObject({ code: 'totp_exists' })
	})

	it('reports authenticator apps unavailable without a key', async () => {
		env.MFA_ENCRYPTION_KEY = undefined

		await expect(startTotpSetup(user)).rejects.toMatchObject({ code: 'mfa_unavailable' })

		expect(mfaRepository.setPendingTotp).not.toHaveBeenCalled()
	})
})

describe('confirmTotp', () => {
	beforeEach(() => {
		mfaRepository.getTotp.mockResolvedValue({
			secret: encryptSecret(secret, KEY),
			last_step: 0,
			confirmed: false,
		})
	})

	it('turns the app on with a current code', async () => {
		await confirmTotp(USER_ID, totpCode(secret, totpStep()))

		expect(mfaRepository.confirmTotp).toHaveBeenCalledWith(USER_ID, expect.any(Number))
	})

	it('refuses a wrong code', async () => {
		await expect(confirmTotp(USER_ID, totpCode(secret, totpStep() + 5))).rejects.toMatchObject({
			code: 'code_rejected',
		})

		expect(mfaRepository.confirmTotp).not.toHaveBeenCalled()
	})

	it('reports nothing to confirm when the app is already on', async () => {
		mfaRepository.getTotp.mockResolvedValueOnce({
			secret: encryptSecret(secret, KEY),
			last_step: 0,
			confirmed: true,
		})

		await expect(confirmTotp(USER_ID, '123456')).rejects.toMatchObject({ code: 'totp_not_found' })
	})
})

describe('deleteTotp', () => {
	it('reports an authenticator app that is not there', async () => {
		mfaRepository.deleteTotp.mockResolvedValueOnce('not_found')

		await expect(deleteTotp(USER_ID)).rejects.toMatchObject({ code: 'totp_not_found' })
	})
})

describe('generateRecoveryCodes', () => {
	it('stores the hashes of ten new codes and returns the codes', async () => {
		const codes = await generateRecoveryCodes(USER_ID)

		expect(codes).toHaveLength(RECOVERY_CODE_COUNT)

		expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT)

		for (const code of codes)
			expect(code).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/)

		const [userId, hashes] = mfaRepository.replaceRecoveryCodes.mock.calls[0] ?? []

		expect(userId).toBe(USER_ID)

		expect(hashes).toHaveLength(RECOVERY_CODE_COUNT)

		expect(hashes).not.toContain(codes[0])
	})

	it('refuses without a second factor', async () => {
		mfaRepository.getFactors.mockResolvedValueOnce({
			email: false,
			passkeys: 0,
			totp: false,
			recovery_codes: 0,
		})

		await expect(generateRecoveryCodes(USER_ID)).rejects.toMatchObject({
			code: 'no_second_factor',
		})

		expect(mfaRepository.replaceRecoveryCodes).not.toHaveBeenCalled()
	})
})
