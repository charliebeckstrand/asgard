import { stubServiceEnv } from 'vali/env'
import { createMimirApp } from '../app.ts'

// Requests to Mimir as bifrost sends them, for the tests of its routes. A test
// mocks the functions behind the routes it calls.

const API_KEY = 'test-mimir-api-key-that-is-at-least-32-chars'

stubServiceEnv({ MIMIR_API_KEY: API_KEY })

export const USER_ID = '00000000-0000-4000-8000-000000000001'

/** A verified user with the `user` role. */
export const member = { id: USER_ID, roles: ['user'], is_verified: true }

/** The headers of a request that bifrost forwards for `user`, or for no user with `null`. */
export function headers(user: object | null = member) {
	return {
		Authorization: `Bearer ${API_KEY}`,
		'Content-Type': 'application/json',
		...(user ? { 'x-mimir-user': JSON.stringify(user) } : {}),
	}
}

/** Sends one request to a new Mimir, so no request counts toward another's rate limit. */
export function send(method: string, path: string, body?: unknown, user: object | null = member) {
	return createMimirApp().request(path, {
		method,
		headers: headers(user),
		body: body === undefined ? undefined : JSON.stringify(body),
	})
}
