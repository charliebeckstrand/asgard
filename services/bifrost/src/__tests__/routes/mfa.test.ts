import { stubServiceEnv } from 'vali/env'

stubServiceEnv()

vi.mock('../../auth/index.js', { spy: true })

vi.mock('../../lib/repositories.js')

vi.mock('vidar/client', () => import('../vidar-client-mock.js'))

vi.mock('../../lib/db.js', () => import('../db-mock.js'))

import { createBifrostApp } from '../../app.js'
import { AuthError } from '../../auth/errors.js'
import * as auth from '../../auth/index.js'
import { activityRepository, mfaRepository, sessionRepository } from '../../lib/repositories.js'
import { makeSession, ORIGIN, USER_ID } from '../fixtures.js'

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

	it.each([
		['GET', '/auth/mfa'],
		['POST', '/auth/mfa/totp/setup'],
		['POST', '/auth/mfa/totp'],
		['DELETE', '/auth/mfa/totp'],
		['PUT', '/auth/mfa/email'],
		['DELETE', '/auth/mfa/email'],
		['POST', '/auth/mfa/recovery-codes'],
	] as const)('returns 401 for %s %s without a session', async (method, path) => {
		const res = await app.request(path, {
			method,
			headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
			body: method === 'POST' ? JSON.stringify({}) : undefined,
		})

		expect(res.status).toBe(401)
	})

	it.each([
		['POST', '/auth/mfa/totp/setup', undefined],
		['POST', '/auth/mfa/totp', { code: '123456' }],
		['DELETE', '/auth/mfa/totp', undefined],
		['PUT', '/auth/mfa/email', undefined],
		['DELETE', '/auth/mfa/email', undefined],
		['POST', '/auth/mfa/recovery-codes', undefined],
	] as const)('asks for a recent sign-in on %s %s', async (method, path, body) => {
		mockFindSession.mockResolvedValue({ ...session, created_at: '2026-01-01T00:00:00.000Z' })

		const res = await app.request(path, {
			method,
			headers,
			body: body ? JSON.stringify(body) : undefined,
		})

		expect(res.status).toBe(403)

		expect(await res.json()).toMatchObject({ code: 'sign_in_again' })

		expect(mockStartTotpSetup).not.toHaveBeenCalled()

		expect(mockConfirmTotp).not.toHaveBeenCalled()

		expect(mockDeleteTotp).not.toHaveBeenCalled()

		expect(mockSetEmailCodes).not.toHaveBeenCalled()

		expect(mockGenerateRecoveryCodes).not.toHaveBeenCalled()
	})

	it.each([
		['POST', '/auth/mfa/totp/setup', undefined],
		['POST', '/auth/mfa/totp', { code: '123456' }],
		['DELETE', '/auth/mfa/totp', undefined],
		['PUT', '/auth/mfa/email', undefined],
		['DELETE', '/auth/mfa/email', undefined],
		['POST', '/auth/mfa/recovery-codes', undefined],
	] as const)('asks for the second step on %s %s', async (method, path, body) => {
		mockFindSession.mockResolvedValue({ ...session, two_step: false })

		mockGetFactors.mockResolvedValue({ email: false, passkeys: 1, totp: false, recovery_codes: 0 })

		const res = await app.request(path, {
			method,
			headers,
			body: body ? JSON.stringify(body) : undefined,
		})

		expect(res.status).toBe(403)

		expect(await res.json()).toMatchObject({ code: 'second_step_required' })

		expect(mockStartTotpSetup).not.toHaveBeenCalled()

		expect(mockConfirmTotp).not.toHaveBeenCalled()

		expect(mockDeleteTotp).not.toHaveBeenCalled()

		expect(mockSetEmailCodes).not.toHaveBeenCalled()

		expect(mockGenerateRecoveryCodes).not.toHaveBeenCalled()
	})

	it('shows your second factors and whether two-step sign-in is on', async () => {
		mockFindSession.mockResolvedValue({ ...session, created_at: '2026-01-01T00:00:00.000Z' })

		mockGetFactors.mockResolvedValueOnce({
			email: false,
			passkeys: 0,
			totp: true,
			recovery_codes: 8,
		})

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
		mockGetFactors.mockResolvedValueOnce({
			email: false,
			passkeys: 0,
			totp: false,
			recovery_codes: 2,
		})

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

		mockGetFactors.mockResolvedValue({ email: false, passkeys: 0, totp: false, recovery_codes: 0 })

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

		mockGetFactors.mockResolvedValue({ email: true, passkeys: 0, totp: false, recovery_codes: 0 })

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
