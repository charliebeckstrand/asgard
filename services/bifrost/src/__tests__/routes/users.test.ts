import { stubServiceEnv } from 'vali/env'

stubServiceEnv()

vi.mock('../../auth/index.js', { spy: true })

vi.mock('../../lib/repositories.js')

vi.mock('vidar/client', () => import('../vidar-client-mock.js'))

vi.mock('../../lib/db.js', () => import('../db-mock.js'))

import { createBifrostApp } from '../../app.js'
import * as auth from '../../auth/index.js'
import { activityRepository, sessionRepository, userRepository } from '../../lib/repositories.js'
import type { Activity } from '../../lib/schemas.js'
import { ADMIN_ID, makeSession, makeUser, ORIGIN, USER_ID } from '../fixtures.js'

const mockUserRepository = vi.mocked(userRepository)

const mockFindSession = vi.mocked(auth.findSession)

const mockDeleteUserSessions = vi.mocked(sessionRepository.deleteUserSessions)

const mockRecordActivity = vi.mocked(activityRepository.record)

const mockListActivity = vi.mocked(activityRepository.listActivity)

const app = createBifrostApp()

const sampleUser = makeUser({ is_verified: false })

const sampleAdmin = makeUser({
	...sampleUser,
	id: ADMIN_ID,
	email: 'admin@example.com',
	roles: ['user', 'admin'],
})

const headers = {
	'Content-Type': 'application/json',
	Cookie: '__Host-session=token',
	Origin: ORIGIN,
}

function setActive(id: string, is_active: boolean) {
	return app.request(`/api/users/${id}`, {
		method: 'PATCH',
		headers,
		body: JSON.stringify({ is_active }),
	})
}

describe('Users routes', () => {
	beforeEach(() => {
		vi.resetAllMocks()

		mockFindSession.mockResolvedValue(makeSession({ two_step: true, user: sampleAdmin }))
	})

	it.each([
		['POST', '/api/users'],
		['PUT', `/api/users/${USER_ID}`],
		['DELETE', `/api/users/${USER_ID}`],
	] as const)('offers no %s %s', async (method, path) => {
		const res = await app.request(path, {
			method,
			headers,
			body: method === 'DELETE' ? undefined : JSON.stringify({}),
		})

		expect(res.status).toBe(404)
	})

	describe('GET /api/users', () => {
		it('returns the list wrapped in toList shape', async () => {
			mockUserRepository.getUsers.mockResolvedValueOnce([sampleUser])

			const res = await app.request('/api/users', { headers })

			expect(res.status).toBe(200)

			expect(await res.json()).toEqual({ data: [sampleUser], total: 1 })
		})

		it('keeps the list out of every cache', async () => {
			mockUserRepository.getUsers.mockResolvedValueOnce([sampleUser])

			const res = await app.request('/api/users', { headers })

			expect(res.headers.get('cache-control')).toBe('private, no-store')
		})
	})

	describe('GET /api/users/:id', () => {
		it('returns the user when found', async () => {
			mockUserRepository.getUserById.mockResolvedValueOnce(sampleUser)

			const res = await app.request(`/api/users/${USER_ID}`, { headers })

			expect(res.status).toBe(200)

			expect(await res.json()).toEqual(sampleUser)
		})

		it('returns 404 when not found', async () => {
			mockUserRepository.getUserById.mockResolvedValueOnce(null)

			const res = await app.request(`/api/users/${USER_ID}`, { headers })

			expect(res.status).toBe(404)

			expect(await res.json()).toMatchObject({ code: 'user_not_found' })
		})

		it('returns 400 for a non-uuid id', async () => {
			const res = await app.request('/api/users/not-a-uuid', { headers })

			expect(res.status).toBe(400)
		})
	})

	describe('GET /api/users/:id/activity', () => {
		it("returns the user's recent activity", async () => {
			const entry: Activity = {
				id: '00000000-0000-7000-8000-000000000003',
				action: 'signed_in',
				detail: 'password',
				actor_id: USER_ID,
				ip: '203.0.113.7',
				created_at: '2026-09-27T00:00:00.000Z',
			}

			mockListActivity.mockResolvedValueOnce([entry])

			const res = await app.request(`/api/users/${USER_ID}/activity`, { headers })

			expect(res.status).toBe(200)

			expect(await res.json()).toEqual({ data: [entry], total: 1 })

			expect(mockListActivity).toHaveBeenCalledWith(USER_ID, 50)
		})
	})

	describe('PATCH /api/users/:id', () => {
		it('deactivates a user and signs them out everywhere', async () => {
			const updated = { ...sampleUser, is_active: false }

			mockUserRepository.setUserActive.mockResolvedValueOnce(updated)

			const res = await setActive(USER_ID, false)

			expect(res.status).toBe(200)

			expect(await res.json()).toEqual(updated)

			expect(mockUserRepository.setUserActive).toHaveBeenCalledWith(USER_ID, false)

			expect(mockDeleteUserSessions).toHaveBeenCalledWith(USER_ID)

			expect(mockRecordActivity).toHaveBeenCalledWith(
				expect.objectContaining({ userId: USER_ID, actorId: ADMIN_ID, action: 'deactivated' }),
			)
		})

		it('reactivates a user without touching sessions', async () => {
			mockUserRepository.setUserActive.mockResolvedValueOnce(sampleUser)

			const res = await setActive(USER_ID, true)

			expect(res.status).toBe(200)

			expect(mockDeleteUserSessions).not.toHaveBeenCalled()

			expect(mockRecordActivity).toHaveBeenCalledWith(
				expect.objectContaining({ userId: USER_ID, actorId: ADMIN_ID, action: 'reactivated' }),
			)
		})

		it('refuses to change another admin', async () => {
			mockUserRepository.setUserActive.mockResolvedValueOnce(null)

			mockUserRepository.getUserById.mockResolvedValueOnce({
				...sampleAdmin,
				id: USER_ID,
			})

			const res = await setActive(USER_ID, false)

			expect(res.status).toBe(403)

			expect(await res.json()).toMatchObject({ code: 'admin_account' })

			expect(mockDeleteUserSessions).not.toHaveBeenCalled()

			expect(mockRecordActivity).not.toHaveBeenCalled()
		})

		it('refuses to change the signed-in admin', async () => {
			mockUserRepository.setUserActive.mockResolvedValueOnce(null)

			mockUserRepository.getUserById.mockResolvedValueOnce(sampleAdmin)

			const res = await setActive(ADMIN_ID, false)

			expect(res.status).toBe(403)

			expect(await res.json()).toMatchObject({ code: 'admin_account' })

			expect(mockDeleteUserSessions).not.toHaveBeenCalled()

			expect(mockRecordActivity).not.toHaveBeenCalled()
		})

		it('returns 404 when the user is missing', async () => {
			mockUserRepository.setUserActive.mockResolvedValueOnce(null)

			mockUserRepository.getUserById.mockResolvedValueOnce(null)

			const res = await setActive(USER_ID, false)

			expect(res.status).toBe(404)

			expect(await res.json()).toMatchObject({ code: 'user_not_found' })
		})

		it.each([
			['email', { email: 'new@example.com' }],
			['roles', { roles: ['user', 'admin'] }],
			['password', { password: 'password123' }],
		])('rejects a body that only changes %s', async (_, body) => {
			const res = await app.request(`/api/users/${USER_ID}`, {
				method: 'PATCH',
				headers,
				body: JSON.stringify(body),
			})

			expect(res.status).toBe(400)

			expect(mockUserRepository.setUserActive).not.toHaveBeenCalled()
		})
	})
})
