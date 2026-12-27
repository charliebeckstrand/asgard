import { stubServiceEnv } from 'vali/env'

stubServiceEnv()

vi.mock('../../auth/index.ts', { spy: true })

vi.mock('../../lib/repositories.ts')

vi.mock('vidar/client', () => import('../vidar-client-mock.ts'))

vi.mock('../../lib/db.ts', () => import('../db-mock.ts'))

import { createBifrostApp } from '../../app.ts'
import { AuthError } from '../../auth/errors.ts'
import * as auth from '../../auth/index.ts'
import { activityRepository, mfaRepository, sessionRepository } from '../../lib/repositories.ts'
import { makeFactors, makeSession, ORIGIN, USER_ID } from '../fixtures.ts'

const mockFindSession = vi.mocked(auth.findSession)

const mockGetFactors = vi.mocked(mfaRepository.getFactors)

const mockStartTotpSetup = vi.mocked(auth.startTotpSetup)

const mockConfirmTotp = vi.mocked(auth.confirmTotp)

const mockDeleteTotp = vi.mocked(auth.deleteTotp)

const mockSetEmailCodes = vi.mocked(mfaRepository.setEmailCodes)

const mockGenerateRecoveryCodes = vi.mocked(auth.generateRecoveryCodes)

const mockPassSecondStep = vi.mocked(sessionRepository.passSecondStep)

const mockSendSecurityNotice = vi.mocked(auth.sendSecurityNotice)

const mockRecordActivity = vi.mocked(activityRepository.record)

const session = makeSession({ created_at: new Date().toISOString(), two_step: true })

const app = createBifrostApp()

const headers = {
	'Content-Type': 'application/json',
	Cookie: '__Host-session=token',
	Origin: ORIGIN,
}

describe('MFA routes', () => {
	beforeEach(() => {
		vi.resetAllMocks()

		mockFindSession.mockResolvedValue(session)

		mockConfirmTotp.mockResolvedValue()
	})

	it('shows your second factors and whether two-step sign-in is on', async () => {
		mockFindSession.mockResolvedValue({ ...session, created_at: '2026-01-01T00:00:00.000Z' })

		mockGetFactors.mockResolvedValueOnce(makeFactors({ totp: true, recovery_codes: 8 }))

		const res = await app.request('/auth/mfa', { headers })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({
			enabled: true,
			email: false,
			passkeys: 0,
			totp: true,
			recovery_codes: 8,
		})

		expect(res.headers.get('cache-control')).toBe('private, no-store')
	})

	it('reports two-step sign-in off when only recovery codes are left', async () => {
		mockGetFactors.mockResolvedValueOnce(makeFactors({ recovery_codes: 2 }))

		const res = await app.request('/auth/mfa', { headers })

		expect(await res.json()).toMatchObject({ enabled: false })
	})

	it('starts an authenticator app setup for your account', async () => {
		mockStartTotpSetup.mockResolvedValueOnce({ secret: 'ABC', uri: 'otpauth://totp/x' })

		const res = await app.request('/auth/mfa/totp/setup', { method: 'POST', headers })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ secret: 'ABC', uri: 'otpauth://totp/x' })

		expect(mockStartTotpSetup).toHaveBeenCalledWith(session.user)
	})

	it('returns 409 when an authenticator app is already on', async () => {
		mockStartTotpSetup.mockRejectedValueOnce(
			new AuthError('totp_exists', 'Remove the authenticator app before adding another'),
		)

		const res = await app.request('/auth/mfa/totp/setup', { method: 'POST', headers })

		expect(res.status).toBe(409)
	})

	it('confirms the authenticator app with a code', async () => {
		const res = await app.request('/auth/mfa/totp', {
			method: 'POST',
			headers,
			body: JSON.stringify({ code: '123456' }),
		})

		expect(res.status).toBe(204)

		expect(mockConfirmTotp).toHaveBeenCalledWith(USER_ID, '123456')

		expect(mockPassSecondStep).toHaveBeenCalledWith('session-hash')
	})

	it('lets a user without a second factor turn on their first authenticator app', async () => {
		mockFindSession.mockResolvedValue({ ...session, two_step: false })

		mockGetFactors.mockResolvedValue(makeFactors())

		const res = await app.request('/auth/mfa/totp', {
			method: 'POST',
			headers,
			body: JSON.stringify({ code: '123456' }),
		})

		expect(res.status).toBe(204)

		expect(mockPassSecondStep).toHaveBeenCalledWith('session-hash')
	})

	it('returns 400 for a wrong confirmation code', async () => {
		mockConfirmTotp.mockRejectedValueOnce(
			new AuthError('code_rejected', 'That code is not correct'),
		)

		const res = await app.request('/auth/mfa/totp', {
			method: 'POST',
			headers,
			body: JSON.stringify({ code: '000000' }),
		})

		expect(res.status).toBe(400)
	})

	it('removes the authenticator app', async () => {
		const res = await app.request('/auth/mfa/totp', { method: 'DELETE', headers })

		expect(res.status).toBe(204)

		expect(mockDeleteTotp).toHaveBeenCalledWith(USER_ID)

		expect(mockSendSecurityNotice).toHaveBeenCalledWith(
			USER_ID,
			'The authenticator app was removed from your account',
			undefined,
		)

		expect(mockRecordActivity).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: USER_ID,
				actorId: USER_ID,
				action: 'authenticator_removed',
			}),
		)
	})

	it.each([
		['PUT', true, 'email_codes_on', 'Email codes were turned on for your account'],
		['DELETE', false, 'email_codes_off', 'Email codes were turned off for your account'],
	] as const)('sets emailed codes with %s', async (method, on, action, notice) => {
		const res = await app.request('/auth/mfa/email', { method, headers })

		expect(res.status).toBe(204)

		expect(mockSetEmailCodes).toHaveBeenCalledWith(USER_ID, on)

		expect(mockSendSecurityNotice).toHaveBeenCalledWith(USER_ID, notice, undefined)

		expect(mockRecordActivity).toHaveBeenCalledWith(
			expect.objectContaining({ userId: USER_ID, actorId: USER_ID, action }),
		)
	})

	it('shows the second factors of a session that waits for its second step', async () => {
		mockFindSession.mockResolvedValue({ ...session, two_step: false, pending: true })

		mockGetFactors.mockResolvedValue(makeFactors({ email: true }))

		const res = await app.request('/auth/mfa', { headers })

		expect(res.status).toBe(200)

		expect(await res.json()).toMatchObject({ enabled: true, email: true })
	})

	it('returns new recovery codes, uncached', async () => {
		mockGenerateRecoveryCodes.mockResolvedValueOnce(['abcde-fghjk'])

		const res = await app.request('/auth/mfa/recovery-codes', { method: 'POST', headers })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ codes: ['abcde-fghjk'] })

		expect(res.headers.get('cache-control')).toBe('private, no-store')

		expect(mockGenerateRecoveryCodes).toHaveBeenCalledWith(USER_ID)
	})
})
