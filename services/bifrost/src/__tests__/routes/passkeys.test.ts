import { stubServiceEnv } from 'vali/env'

stubServiceEnv()

vi.mock('../../auth/index.ts', { spy: true })

vi.mock('../../lib/repositories.ts')

vi.mock('vidar/client', () => import('../vidar-client-mock.ts'))

vi.mock('../../lib/db.ts', () => import('../db-mock.ts'))

import type { PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/server'
import { createBifrostApp } from '../../app.ts'
import * as auth from '../../auth/index.ts'
import { activityRepository, mfaRepository, sessionRepository } from '../../lib/repositories.ts'
import { makeFactors, makeSession, ORIGIN, USER_ID } from '../fixtures.ts'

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

	it('lets a user without a second factor add their first passkey, which passes the step', async () => {
		mockFindSession.mockResolvedValue({ ...session, two_step: false })

		mockGetFactors.mockResolvedValue(makeFactors())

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
