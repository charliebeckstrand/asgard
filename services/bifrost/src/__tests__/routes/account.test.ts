import { stubServiceEnv } from 'vali/env'

const MIMIR_URL = 'http://mimir.internal:8000'

const MIMIR_API_KEY = 'test-mimir-api-key-that-is-at-least-32-chars'

stubServiceEnv({ MIMIR_URL, MIMIR_API_KEY })

vi.mock('../../auth/index.js', { spy: true })

vi.mock('../../lib/repositories.js')

vi.mock('vidar/client', () => import('../vidar-client-mock.js'))

vi.mock('../../lib/db.js', () => import('../db-mock.js'))

import { createBifrostApp } from '../../app.js'
import * as auth from '../../auth/index.js'
import {
	activityRepository,
	mfaRepository,
	oauthRepository,
	sessionRepository,
	userRepository,
} from '../../lib/repositories.js'
import { makeSession, makeUser, ORIGIN } from '../fixtures.js'

const mockFindSession = vi.mocked(auth.findSession)

const mockGetFactors = vi.mocked(mfaRepository.getFactors)

const mockGetPasskeys = vi.mocked(auth.getPasskeys)

const mockGetIdentities = vi.mocked(oauthRepository.getIdentities)

const mockListActivity = vi.mocked(activityRepository.listActivity)

const mockDeleteUserSessions = vi.mocked(sessionRepository.deleteUserSessions)

const mockSetUserName = vi.mocked(userRepository.setUserName)

const mockGetUserById = vi.mocked(userRepository.getUserById)

const mockStartEmailChange = vi.mocked(auth.startEmailChange)

const mockConfirmEmailChange = vi.mocked(auth.confirmEmailChange)

const mockRecordActivity = vi.mocked(activityRepository.record)

const mockDeleteUser = vi.mocked(userRepository.deleteUser)

const mockSendAccountDeletedEmail = vi.mocked(auth.sendAccountDeletedEmail)

const app = createBifrostApp()

const user = makeUser()

const session = makeSession({ created_at: new Date().toISOString(), user })

const headers = {
	'Content-Type': 'application/json',
	Cookie: '__Host-session=token; __Host-device=device-token',
	Origin: ORIGIN,
}

const noFactors = { email: false, passkeys: 0, totp: false, recovery_codes: 0 }

const appData = { places: [], visits: { states: ['Ohio'], countries: [] } }

const fetchMock = vi.fn()

beforeEach(() => {
	vi.resetAllMocks()

	vi.stubGlobal('fetch', fetchMock)

	mockFindSession.mockResolvedValue(session)

	mockGetFactors.mockResolvedValue(noFactors)

	mockGetPasskeys.mockResolvedValue([])

	mockGetIdentities.mockResolvedValue([])

	mockListActivity.mockResolvedValue([])

	mockDeleteUser.mockResolvedValue(user)

	mockSendAccountDeletedEmail.mockResolvedValue(undefined)

	mockRecordActivity.mockResolvedValue(undefined)
})

afterEach(() => {
	vi.unstubAllGlobals()
})

function deleteAccount() {
	return app.request('/auth/account', { method: 'DELETE', headers })
}

describe('GET /auth/account', () => {
	it('returns the user and the state of their password', async () => {
		const state = { has_password: true, password_changed_at: '2026-01-02T00:00:00.000Z' }

		vi.mocked(userRepository.getPasswordState).mockResolvedValue(state)

		const res = await app.request('/auth/account', { headers })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ user, ...state })

		expect(userRepository.getPasswordState).toHaveBeenCalledWith(user.id)
	})
})

describe('PUT /auth/account/password', () => {
	const setPassword = (body: object) =>
		app.request('/auth/account/password', { method: 'PUT', headers, body: JSON.stringify(body) })

	const change = { password: 'a-new-password', current_password: 'correct-password' }

	const old = makeSession({ created_at: '2026-01-01T00:00:00.000Z', user })

	beforeEach(() => {
		vi.mocked(auth.changePassword).mockResolvedValue()

		vi.mocked(auth.addPassword).mockResolvedValue()

		vi.mocked(auth.sendSecurityNotice).mockResolvedValue()
	})

	it('changes the password on an old sign-in, since the current password is the proof', async () => {
		mockFindSession.mockResolvedValue(old)

		const res = await setPassword(change)

		expect(res.status).toBe(204)

		expect(auth.changePassword).toHaveBeenCalledWith(
			old,
			'a-new-password',
			'correct-password',
			expect.any(String),
			'device-token',
		)

		expect(mockRecordActivity).toHaveBeenCalledWith(
			expect.objectContaining({ action: 'password_changed' }),
		)

		expect(auth.sendSecurityNotice).toHaveBeenCalledWith(
			user.id,
			'Your password was changed',
			undefined,
		)
	})

	it('still asks for the second step to change it', async () => {
		mockGetFactors.mockResolvedValue({ ...noFactors, passkeys: 1 })

		const res = await setPassword(change)

		expect(res.status).toBe(403)

		expect(await res.json()).toMatchObject({ code: 'second_step_required' })

		expect(auth.changePassword).not.toHaveBeenCalled()
	})

	it('clears the cookie when the last wrong try ended the session', async () => {
		vi.mocked(auth.changePassword).mockRejectedValue(
			new auth.AuthError('sign_in_expired', 'Too many tries. Sign in again'),
		)

		const res = await setPassword(change)

		expect(res.status).toBe(410)

		expect(res.headers.get('set-cookie')).toContain('__Host-session=;')

		expect(mockRecordActivity).not.toHaveBeenCalled()
	})

	it('sets a first password after a recent sign-in', async () => {
		const res = await setPassword({ password: 'a-new-password' })

		expect(res.status).toBe(204)

		expect(auth.addPassword).toHaveBeenCalledWith(session, 'a-new-password', 'device-token')

		expect(mockRecordActivity).toHaveBeenCalledWith(
			expect.objectContaining({ action: 'password_added' }),
		)
	})

	it('refuses a short password', async () => {
		const res = await setPassword({ ...change, password: 'short' })

		expect(res.status).toBe(400)

		expect(auth.changePassword).not.toHaveBeenCalled()
	})
})

describe('DELETE /auth/account/password', () => {
	it('removes the password and tells the owner', async () => {
		vi.mocked(auth.removePassword).mockResolvedValue(undefined)

		const res = await app.request('/auth/account/password', { method: 'DELETE', headers })

		expect(res.status).toBe(204)

		expect(auth.removePassword).toHaveBeenCalledWith(session, 'device-token')

		expect(mockRecordActivity).toHaveBeenCalledWith(
			expect.objectContaining({ action: 'password_removed' }),
		)
	})

	it('records nothing when the user has no passkey', async () => {
		vi.mocked(auth.removePassword).mockRejectedValue(
			new auth.AuthError('passkey_needed', 'Add a passkey first'),
		)

		const res = await app.request('/auth/account/password', { method: 'DELETE', headers })

		expect(res.status).toBe(409)

		expect(await res.json()).toMatchObject({ code: 'passkey_needed' })

		expect(mockRecordActivity).not.toHaveBeenCalled()
	})
})

describe('GET /auth/account/export', () => {
	it('returns everything kept about the user', async () => {
		mockGetPasskeys.mockResolvedValue([
			{ id: 'pk', name: null, created_at: '2026-01-02T00:00:00.000Z', last_used_at: null },
		])

		mockGetIdentities.mockResolvedValue([])

		const activity = Array.from({ length: 60 }, (_, i) => ({
			id: `activity-${i}`,
			action: 'signed_in' as const,
			detail: 'password',
			actor_id: user.id,
			ip: '203.0.113.7',
			created_at: '2026-01-02T00:00:00.000Z',
		}))

		mockListActivity.mockResolvedValue(activity)

		mockGetFactors.mockResolvedValue({ ...noFactors, email: true })

		fetchMock.mockResolvedValue(Response.json(appData))

		const res = await app.request('/auth/account/export', { headers })

		expect(res.status).toBe(200)

		expect(await res.json()).toMatchObject({
			user,
			passkeys: [{ id: 'pk' }],
			connected_accounts: [],
			authenticator_app: false,
			email_codes: true,
			activity,
			app_data: appData,
		})

		// With no limit, unlike the activity page.
		expect(mockListActivity).toHaveBeenCalledWith(user.id)

		expect(res.headers.get('cache-control')).toBe('private, no-store')

		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]

		expect(url).toBe(`${MIMIR_URL}/api/account`)

		expect((init.headers as Record<string, string>)['x-mimir-user']).toContain(user.id)
	})

	it('returns 401 without a session', async () => {
		const res = await app.request('/auth/account/export', { headers: { Origin: ORIGIN } })

		expect(res.status).toBe(401)
	})

	it('answers 503 when Mimir is down', async () => {
		fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED'))

		const res = await app.request('/auth/account/export', { headers })

		expect(res.status).toBe(503)
	})
})

describe('DELETE /auth/account', () => {
	it('deletes the app data, then the account, and emails the owner', async () => {
		fetchMock.mockResolvedValue(new Response(null, { status: 204 }))

		const res = await deleteAccount()

		expect(res.status).toBe(204)

		expect(mockDeleteUserSessions).toHaveBeenCalledWith(user.id, { except: session.id })

		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]

		expect(url).toBe(`${MIMIR_URL}/api/account`)

		expect(init.method).toBe('DELETE')

		expect(mockDeleteUser).toHaveBeenCalledWith(user.id)

		expect(res.headers.get('set-cookie')).toContain('__Host-session=;')

		await vi.waitFor(() => {
			expect(mockSendAccountDeletedEmail).toHaveBeenCalledWith(user)
		})
	})

	it('keeps the account when Mimir fails', async () => {
		fetchMock.mockResolvedValue(new Response(null, { status: 500 }))

		const res = await deleteAccount()

		expect(res.status).toBe(503)

		expect(mockDeleteUser).not.toHaveBeenCalled()
	})

	it('asks for the second step when the user has a second factor', async () => {
		mockGetFactors.mockResolvedValue({ ...noFactors, passkeys: 1 })

		const res = await deleteAccount()

		expect(res.status).toBe(403)

		expect(await res.json()).toMatchObject({ code: 'second_step_required' })

		expect(fetchMock).not.toHaveBeenCalled()
	})

	it('asks for a recent sign-in', async () => {
		mockFindSession.mockResolvedValue({ ...session, created_at: '2026-01-01T00:00:00.000Z' })

		const res = await deleteAccount()

		expect(res.status).toBe(403)

		expect(await res.json()).toMatchObject({
			code: 'sign_in_again',
			message: 'Sign in again to delete your account',
		})

		expect(fetchMock).not.toHaveBeenCalled()
	})

	it('lets an unverified user delete their account', async () => {
		mockFindSession.mockResolvedValue({ ...session, user: { ...user, is_verified: false } })

		fetchMock.mockResolvedValue(new Response(null, { status: 204 }))

		const res = await deleteAccount()

		expect(res.status).toBe(204)
	})

	it('keeps the account when Mimir refuses', async () => {
		fetchMock.mockResolvedValue(Response.json({ message: 'Too many requests' }, { status: 429 }))

		const res = await deleteAccount()

		expect(res.status).toBe(503)

		expect(mockDeleteUser).not.toHaveBeenCalled()
	})

	it('refuses an admin and touches nothing', async () => {
		mockFindSession.mockResolvedValue({
			...session,
			two_step: true,
			user: { ...user, roles: ['user', 'admin'] },
		})

		const res = await deleteAccount()

		expect(res.status).toBe(403)

		expect(await res.json()).toMatchObject({ code: 'admin_account' })

		expect(mockDeleteUserSessions).not.toHaveBeenCalled()

		expect(fetchMock).not.toHaveBeenCalled()
	})
})

function sendJson(method: string, path: string, body: unknown) {
	return app.request(path, {
		method,
		headers: { ...headers, 'x-forwarded-host': new URL(ORIGIN).host },
		body: JSON.stringify(body),
	})
}

describe('PATCH /auth/account', () => {
	it.each([
		[' Alice ', 'Alice'],
		[null, null],
	])('sets the name %j to %j', async (name, stored) => {
		mockSetUserName.mockResolvedValue({ ...user, name: stored })

		const res = await sendJson('PATCH', '/auth/account', { name })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ ...user, name: stored })

		expect(mockSetUserName).toHaveBeenCalledWith(user.id, stored)
	})

	it.each([{ name: ' ' }, { name: 'a'.repeat(256) }, { name: 'a\0' }, {}])(
		'refuses %j',
		async (body) => {
			const res = await sendJson('PATCH', '/auth/account', body)

			expect(res.status).toBe(400)

			expect(mockSetUserName).not.toHaveBeenCalled()
		},
	)

	it('changes nothing but the name', async () => {
		mockSetUserName.mockResolvedValue(user)

		await sendJson('PATCH', '/auth/account', { name: 'Alice', roles: ['admin'], email: 'b@x.dev' })

		expect(mockSetUserName).toHaveBeenCalledExactlyOnceWith(user.id, 'Alice')
	})
})

describe('POST /auth/account/email', () => {
	it('starts the change', async () => {
		const res = await sendJson('POST', '/auth/account/email', { email: 'new@example.com' })

		expect(res.status).toBe(204)

		expect(mockStartEmailChange).toHaveBeenCalledWith(session, 'new@example.com', ORIGIN)
	})

	it('lets a user with an unverified email correct it', async () => {
		mockFindSession.mockResolvedValue({ ...session, user: { ...user, is_verified: false } })

		const res = await sendJson('POST', '/auth/account/email', { email: 'new@example.com' })

		expect(res.status).toBe(204)
	})
})

describe('POST /auth/account/email/confirm', () => {
	const changed = { ...user, email: 'new@example.com' }

	beforeEach(() => {
		mockConfirmEmailChange.mockResolvedValue()

		mockGetUserById.mockResolvedValue(changed)
	})

	it('returns the changed account and records it', async () => {
		const res = await sendJson('POST', '/auth/account/email/confirm', { code: '123456' })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual(changed)

		expect(mockConfirmEmailChange).toHaveBeenCalledWith(session, '123456', ORIGIN)

		expect(mockRecordActivity).toHaveBeenCalledWith(
			expect.objectContaining({ userId: user.id, action: 'email_changed' }),
		)
	})

	it('records nothing when the code is wrong', async () => {
		mockConfirmEmailChange.mockRejectedValue(new auth.AuthError('code_rejected', 'No'))

		const res = await sendJson('POST', '/auth/account/email/confirm', { code: '000000' })

		expect(res.status).toBe(400)

		expect(mockRecordActivity).not.toHaveBeenCalled()
	})
})
