import { stubServiceEnv } from 'vali/env'

stubServiceEnv()

vi.mock('../../auth/index.js', { spy: true })

vi.mock('../../lib/repositories.js')

vi.mock('vidar/client', () => import('../vidar-client-mock.js'))

vi.mock('../../lib/db.js', () => import('../db-mock.js'))

import { createBifrostApp } from '../../app.js'
import * as auth from '../../auth/index.js'
import { activityRepository, sessionRepository } from '../../lib/repositories.js'
import type { Activity } from '../../lib/schemas.js'
import { makeSession, makeUser, ORIGIN, USER_ID } from '../fixtures.js'

const session = makeSession({ user: makeUser({ is_verified: false }) })

const app = createBifrostApp()

const cookie = { Cookie: '__Host-session=token' }

describe('Session routes', () => {
	beforeEach(() => {
		vi.resetAllMocks()

		vi.mocked(auth.findSession).mockResolvedValue(session)
	})

	describe('GET /auth/session', () => {
		it('returns 401 without a cookie and never looks one up', async () => {
			const res = await app.request('/auth/session')

			expect(res.status).toBe(401)

			expect(await res.json()).toMatchObject({ code: 'not_authenticated' })

			expect(auth.findSession).not.toHaveBeenCalled()
		})

		it('returns the live session with its user', async () => {
			const res = await app.request('/auth/session', { headers: cookie })

			expect(res.status).toBe(200)

			expect(await res.json()).toEqual(session)

			expect(res.headers.get('cache-control')).toBe('private, no-store')

			expect(auth.findSession).toHaveBeenCalledWith('token')
		})

		it('returns 401 and clears the cookie when the session is gone', async () => {
			vi.mocked(auth.findSession).mockResolvedValueOnce(null)

			const res = await app.request('/auth/session', { headers: cookie })

			expect(res.status).toBe(401)

			expect(res.headers.get('set-cookie')).toContain('__Host-session=;')
		})
	})

	describe('POST /auth/logout', () => {
		it('deletes the current session and clears the cookie', async () => {
			const res = await app.request('/auth/logout', {
				method: 'POST',
				headers: { ...cookie, Origin: ORIGIN },
			})

			expect(res.status).toBe(200)

			expect(sessionRepository.deleteSession).toHaveBeenCalledWith(session.id)

			expect(res.headers.get('set-cookie')).toContain('__Host-session=;')
		})

		it('clears the cookie even without a session', async () => {
			const res = await app.request('/auth/logout', {
				method: 'POST',
				headers: { Origin: ORIGIN },
			})

			expect(res.status).toBe(200)

			expect(sessionRepository.deleteSession).not.toHaveBeenCalled()
		})
	})

	describe('DELETE /auth/sessions', () => {
		it('returns 401 without a session', async () => {
			const res = await app.request('/auth/sessions', {
				method: 'DELETE',
				headers: { Origin: ORIGIN },
			})

			expect(res.status).toBe(401)

			expect(sessionRepository.deleteUserSessions).not.toHaveBeenCalled()
		})

		it("deletes the user's other sessions and keeps this one", async () => {
			const res = await app.request('/auth/sessions', {
				method: 'DELETE',
				headers: { ...cookie, Origin: ORIGIN },
			})

			expect(res.status).toBe(204)

			expect(sessionRepository.deleteUserSessions).toHaveBeenCalledWith(USER_ID, {
				except: session.id,
			})

			expect(activityRepository.record).toHaveBeenCalledWith(
				expect.objectContaining({ userId: USER_ID, action: 'signed_out_elsewhere' }),
			)
		})
	})

	describe('POST /auth/session/confirm', () => {
		const confirm = (body: object) =>
			app.request('/auth/session/confirm', {
				method: 'POST',
				headers: { ...cookie, 'Content-Type': 'application/json', Origin: ORIGIN },
				body: JSON.stringify(body),
			})

		it('confirms the session it came with, and starts no other', async () => {
			vi.mocked(auth.confirmSession).mockResolvedValue()

			const res = await confirm({ password: 'correct-password' })

			expect(res.status).toBe(204)

			expect(res.headers.get('set-cookie')).toBeNull()

			expect(auth.confirmSession).toHaveBeenCalledWith(
				session,
				{ password: 'correct-password' },
				expect.any(String),
			)
		})

		it('clears the cookie when the last wrong try ended the session', async () => {
			vi.mocked(auth.confirmSession).mockRejectedValue(
				new auth.AuthError('sign_in_expired', 'Too many tries. Sign in again'),
			)

			const res = await confirm({ password: 'wrong-password' })

			expect(res.status).toBe(410)

			expect(res.headers.get('set-cookie')).toContain('__Host-session=;')
		})

		it('refuses a body with no proof', async () => {
			const res = await confirm({})

			expect(res.status).toBe(400)

			expect(auth.confirmSession).not.toHaveBeenCalled()
		})
	})

	describe('GET /auth/activity', () => {
		it("returns the signed-in user's recent activity", async () => {
			const entry: Activity = {
				id: '00000000-0000-7000-8000-000000000002',
				action: 'signed_in',
				detail: 'password',
				actor_id: USER_ID,
				ip: '203.0.113.9',
				created_at: '2026-09-27T00:00:00.000Z',
			}

			vi.mocked(activityRepository.listActivity).mockResolvedValueOnce([entry])

			const res = await app.request('/auth/activity', { headers: cookie })

			expect(res.status).toBe(200)

			expect(await res.json()).toEqual({ data: [entry], total: 1 })

			expect(activityRepository.listActivity).toHaveBeenCalledWith(USER_ID, 50)

			expect(res.headers.get('cache-control')).toBe('private, no-store')
		})

		it('returns 401 without a session', async () => {
			const res = await app.request('/auth/activity')

			expect(res.status).toBe(401)

			expect(activityRepository.listActivity).not.toHaveBeenCalled()
		})
	})
})
