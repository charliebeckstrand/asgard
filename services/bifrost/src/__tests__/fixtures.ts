import type { User } from 'skuld'
import { TEST_APP_ORIGINS } from 'vali/env'
import type { Factors } from '../lib/mfa-repository.js'
import type { Session } from '../lib/schemas.js'
import type { CredentialsRow } from '../lib/user-repository.js'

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

/** What a sign-in reads about `makeUser()`. */
export function makeCredentials(overrides: Partial<CredentialsRow> = {}): CredentialsRow {
	return { id: USER_ID, hashed_password: 'hash', is_active: true, is_verified: true, ...overrides }
}

/** The second factors of a user who has none, plus `overrides`. */
export function makeFactors(overrides: Partial<Factors> = {}): Factors {
	return { email: false, passkeys: 0, totp: false, recovery_codes: 0, ...overrides }
}
