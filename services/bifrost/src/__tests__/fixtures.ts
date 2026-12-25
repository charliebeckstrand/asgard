import type { User } from 'skuld'
import { TEST_APP_ORIGINS } from 'vali/env'
import type { Session } from '../lib/schemas.js'

/** The origin the test environment allows, as Midgard sends it. */
export const ORIGIN = TEST_APP_ORIGINS

export const USER_ID = '00000000-0000-4000-8000-000000000001'

export const ADMIN_ID = '00000000-0000-4000-8000-000000000002'

/** A verified user with the `user` role. */
export function makeUser(overrides: Partial<User> = {}): User {
	return {
		id: USER_ID,
		email: 'alice@example.com',
		name: null,
		is_active: true,
		is_verified: true,
		roles: ['user'],
		created_at: '2026-01-01T00:00:00.000Z',
		updated_at: '2026-01-01T00:00:00.000Z',
		...overrides,
	}
}

/** A session of `makeUser()` that has not passed a second step. */
export function makeSession(overrides: Partial<Session> = {}): Session {
	return {
		id: 'session-hash',
		created_at: '2026-09-26T00:00:00.000Z',
		confirmed_at: null,
		expires_at: '2026-10-26T00:00:00.000Z',
		two_step: false,
		pending: false,
		user: makeUser(),
		...overrides,
	}
}
