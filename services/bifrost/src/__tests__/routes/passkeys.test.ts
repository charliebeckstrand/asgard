import { stubServiceEnv } from 'vali/env'

stubServiceEnv()

vi.mock('../../auth/index.js', { spy: true })

vi.mock('../../lib/repositories.js')

vi.mock('vidar/client', () => import('../vidar-client-mock.js'))

vi.mock('../../lib/db.js', () => import('../db-mock.js'))

import type { PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/server'
import { createBifrostApp } from '../../app.js'
import * as auth from '../../auth/index.js'
import { activityRepository, mfaRepository, sessionRepository } from '../../lib/repositories.js'
import { makeSession, ORIGIN, USER_ID } from '../fixtures.js'

const mockFindSession = vi.mocked(auth.findSession)

const mockGetPasskeys = vi.mocked(auth.getPasskeys)

const mockRenamePasskey = vi.mocked(auth.renamePasskey)

const mockCreateRegistrationOptions = vi.mocked(auth.createRegistrationOptions)

const mockRegisterPasskey = vi.mocked(auth.registerPasskey)

const mockDeletePasskey = vi.mocked(auth.deletePasskey)

const mockGetFactors = vi.mocked(mfaRepository.getFactors)

const mockPassSecondStep = vi.mocked(sessionRepository.passSecondStep)

const mockSendSecurityNotice = vi.mocked(auth.sendSecurityNotice)

const mockRecordActivity = vi.mocked(activityRepository.record)

const session = makeSession({ created_at: new Date().toISOString(), two_step: true })

const passkey = {
	id: 'credential-1',
	created_at: '2026-09-26T00:00:00.000Z',
	name: null,
	last_used_at: null,
}

const credential = {
	id: 'credential-1',
	rawId: 'credential-1',
	type: 'public-key',
	response: { clientDataJSON: 'x', attestationObject: 'y' },
	clientExtensionResults: {},
}

const app = createBifrostApp()

const headers = {
	'Content-Type': 'application/json',
	Cookie: '__Host-session=token',
	Origin: ORIGIN,
}

describe('Passkeys routes', () => {
	beforeEach(() => {
		vi.resetAllMocks()

		mockFindSession.mockResolvedValue(session)
	})

	it.each([
		['GET', '/auth/passkeys'],
		['POST', '/auth/passkeys/options'],
		['POST', '/auth/passkeys'],
		['DELETE', '/auth/passkeys/credential-1'],
	] as const)('returns 401 for %s %s without a session', async (method, path) => {
		const res = await app.request(path, {
			method,
			headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
			body: method === 'POST' ? JSON.stringify({}) : undefined,
		})

		expect(res.status).toBe(401)
	})

	it.each([
		['POST', '/auth/passkeys/options', undefined],
		['POST', '/auth/passkeys', credential],
		['DELETE', '/auth/passkeys/credential-1', undefined],
	] as const)('asks for a recent sign-in on %s %s', async (method, path, body) => {
		mockFindSession.mockResolvedValue({ ...session, created_at: '2026-01-01T00:00:00.000Z' })

		const res = await app.request(path, {
			method,
			headers,
			body: body ? JSON.stringify(body) : undefined,
		})

		expect(res.status).toBe(403)

		expect(await res.json()).toMatchObject({ code: 'sign_in_again' })

		expect(mockCreateRegistrationOptions).not.toHaveBeenCalled()

		expect(mockRegisterPasskey).not.toHaveBeenCalled()

		expect(mockDeletePasskey).not.toHaveBeenCalled()
	})

	it.each([
		['POST', '/auth/passkeys/options', undefined],
		['POST', '/auth/passkeys', credential],
		['DELETE', '/auth/passkeys/credential-1', undefined],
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

		expect(mockCreateRegistrationOptions).not.toHaveBeenCalled()

		expect(mockRegisterPasskey).not.toHaveBeenCalled()

		expect(mockDeletePasskey).not.toHaveBeenCalled()
	})

	it.each([
		['POST', '/auth/passkeys/options', undefined],
		['POST', '/auth/passkeys', credential],
		['DELETE', '/auth/passkeys/credential-1', undefined],
	] as const)('asks for a verified email on %s %s', async (method, path, body) => {
		mockFindSession.mockResolvedValue({
			...session,
			user: { ...session.user, is_verified: false },
		})

		mockGetFactors.mockResolvedValue({ email: false, passkeys: 0, totp: false, recovery_codes: 0 })

		const res = await app.request(path, {
			method,
			headers,
			body: body ? JSON.stringify(body) : undefined,
		})

		expect(res.status).toBe(403)

		expect(await res.json()).toMatchObject({ code: 'email_unverified' })

		expect(mockCreateRegistrationOptions).not.toHaveBeenCalled()

		expect(mockRegisterPasskey).not.toHaveBeenCalled()

		expect(mockDeletePasskey).not.toHaveBeenCalled()
	})

	it('lets a user without a second factor add their first passkey, which passes the step', async () => {
		mockFindSession.mockResolvedValue({ ...session, two_step: false })

		mockGetFactors.mockResolvedValue({ email: false, passkeys: 0, totp: false, recovery_codes: 0 })

		mockRegisterPasskey.mockResolvedValueOnce(passkey)

		const res = await app.request('/auth/passkeys', {
			method: 'POST',
			headers,
			body: JSON.stringify(credential),
		})

		expect(res.status).toBe(201)

		expect(mockPassSecondStep).toHaveBeenCalledWith('session-hash')
	})

	it('lists your passkeys without asking for a recent sign-in', async () => {
		mockFindSession.mockResolvedValue({ ...session, created_at: '2026-01-01T00:00:00.000Z' })

		mockGetPasskeys.mockResolvedValueOnce([passkey])

		const res = await app.request('/auth/passkeys', { headers })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ data: [passkey], total: 1 })

		expect(mockGetPasskeys).toHaveBeenCalledWith(USER_ID)
	})

	it('returns registration options for your account', async () => {
		mockCreateRegistrationOptions.mockResolvedValueOnce({
			challenge: 'abc',
		} as PublicKeyCredentialCreationOptionsJSON)

		const res = await app.request('/auth/passkeys/options', { method: 'POST', headers })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ challenge: 'abc' })

		expect(mockCreateRegistrationOptions).toHaveBeenCalledWith(session.user)
	})

	it('adds a passkey to your account', async () => {
		mockRegisterPasskey.mockResolvedValueOnce(passkey)

		const res = await app.request('/auth/passkeys', {
			method: 'POST',
			headers,
			body: JSON.stringify(credential),
		})

		expect(res.status).toBe(201)

		expect(await res.json()).toEqual(passkey)

		expect(mockRegisterPasskey).toHaveBeenCalledWith(
			USER_ID,
			expect.objectContaining({ id: 'credential-1' }),
		)

		expect(mockSendSecurityNotice).toHaveBeenCalledWith(
			USER_ID,
			'A passkey was added to your account',
			undefined,
		)

		expect(mockRecordActivity).toHaveBeenCalledWith(
			expect.objectContaining({ userId: USER_ID, actorId: USER_ID, action: 'passkey_added' }),
		)
	})

	it('returns 400 for a body that is not a WebAuthn credential', async () => {
		const res = await app.request('/auth/passkeys', {
			method: 'POST',
			headers,
			body: JSON.stringify({ id: 'credential-1' }),
		})

		expect(res.status).toBe(400)

		expect(mockRegisterPasskey).not.toHaveBeenCalled()
	})

	it('renames one of your passkeys without asking for a recent sign-in', async () => {
		mockFindSession.mockResolvedValue({ ...session, created_at: '2026-01-01T00:00:00.000Z' })

		mockRenamePasskey.mockResolvedValueOnce({ ...passkey, name: 'Work laptop' })

		const res = await app.request('/auth/passkeys/credential-1', {
			method: 'PATCH',
			headers,
			body: JSON.stringify({ name: ' Work laptop ' }),
		})

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ ...passkey, name: 'Work laptop' })

		expect(mockRenamePasskey).toHaveBeenCalledWith(USER_ID, 'credential-1', 'Work laptop')
	})

	it.each(['', '  ', 'a'.repeat(65), 'a\0'])('refuses the name "%s"', async (name) => {
		const res = await app.request('/auth/passkeys/credential-1', {
			method: 'PATCH',
			headers,
			body: JSON.stringify({ name }),
		})

		expect(res.status).toBe(400)

		expect(mockRenamePasskey).not.toHaveBeenCalled()
	})

	it('refuses an ID that no passkey can have', async () => {
		const res = await app.request('/auth/passkeys/a%00', { method: 'DELETE', headers })

		expect(res.status).toBe(400)

		expect(mockDeletePasskey).not.toHaveBeenCalled()
	})

	it('removes one of your passkeys, and names its domain for the browser', async () => {
		const res = await app.request('/auth/passkeys/credential-1', { method: 'DELETE', headers })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ rp_id: 'localhost' })

		expect(mockDeletePasskey).toHaveBeenCalledWith(USER_ID, 'credential-1')
	})
})
