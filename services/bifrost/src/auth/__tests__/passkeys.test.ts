const { webauthn } = vi.hoisted(() => ({
	webauthn: {
		generateRegistrationOptions: vi.fn(),
		verifyRegistrationResponse: vi.fn(),
		generateAuthenticationOptions: vi.fn(),
		verifyAuthenticationResponse: vi.fn(),
	},
}))

vi.mock('@simplewebauthn/server', () => webauthn)

vi.mock('../../lib/env.js', () => ({
	environment: () => ({
		PASSKEY_DOMAIN: 'ivoryimage.dev',
		APP_ORIGINS: ['https://admin.ivoryimage.dev'],
	}),
}))

vi.mock('../../lib/repositories.js')

vi.mock('vidar/client')

import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import { reportEvent } from 'vidar/client'
import { makeUser, USER_ID } from '../../__tests__/fixtures.js'
import type { StoredPasskey } from '../../lib/passkey-repository.js'
import * as repositories from '../../lib/repositories.js'
import {
	authenticatePasskey,
	CHALLENGE_TTL_SECONDS,
	createRegistrationOptions,
	createSecondFactorOptions,
	createSignInOptions,
	deletePasskey,
	getPasskeys,
	registerPasskey,
	renamePasskey,
} from '../passkeys.js'

const IP = '203.0.113.1'

const user = makeUser()

const stored: StoredPasskey = {
	id: 'credential-1',
	user_id: USER_ID,
	public_key: new Uint8Array([1, 2, 3]),
	counter: 4,
	transports: ['internal'],
	name: 'Phone',
	created_at: '2026-09-26T00:00:00.000Z',
	last_used_at: null,
}

const registration = { id: 'credential-2' } as RegistrationResponseJSON

const assertion = { id: 'credential-1' } as AuthenticationResponseJSON

const passkeyRepository = vi.mocked(repositories.passkeyRepository)

const userRepository = vi.mocked(repositories.userRepository)

beforeEach(() => {
	vi.resetAllMocks()

	passkeyRepository.insertPasskey.mockResolvedValue({
		id: 'credential-2',
		name: null,
		created_at: stored.created_at,
		last_used_at: null,
	})

	passkeyRepository.findPasskey.mockResolvedValue(stored)

	passkeyRepository.getPasskeys.mockResolvedValue([stored])

	passkeyRepository.deletePasskey.mockResolvedValue('deleted')

	passkeyRepository.useChallenge.mockResolvedValue(true)

	userRepository.getUserById.mockResolvedValue(user)
})

describe('createRegistrationOptions', () => {
	beforeEach(() => {
		webauthn.generateRegistrationOptions.mockResolvedValue({ challenge: 'reg-challenge' })
	})

	it('asks for a discoverable passkey that verifies the user, and excludes existing ones', async () => {
		await createRegistrationOptions(user)

		expect(webauthn.generateRegistrationOptions).toHaveBeenCalledWith(
			expect.objectContaining({
				rpID: 'ivoryimage.dev',
				userName: user.email,
				attestationType: 'none',
				excludeCredentials: [{ id: 'credential-1', transports: ['internal'] }],
				authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
			}),
		)
	})

	it('stores the challenge for this user, with an expiry', async () => {
		const before = Date.now()

		await createRegistrationOptions(user)

		const [challenge, userId, expiresAt] = vi.mocked(passkeyRepository.createChallenge).mock
			.calls[0]

		expect(challenge).toBe('reg-challenge')

		expect(userId).toBe(USER_ID)

		expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + CHALLENGE_TTL_SECONDS * 1000)
	})
})

describe('registerPasskey', () => {
	it('stores a verified passkey', async () => {
		webauthn.verifyRegistrationResponse.mockResolvedValue({
			verified: true,
			registrationInfo: {
				credential: { id: 'credential-2', publicKey: new Uint8Array([9]), counter: 0 },
			},
		})

		await expect(registerPasskey(USER_ID, registration)).resolves.toEqual({
			id: 'credential-2',
			name: null,
			created_at: stored.created_at,
			last_used_at: null,
		})

		expect(passkeyRepository.insertPasskey).toHaveBeenCalledWith(USER_ID, {
			id: 'credential-2',
			publicKey: new Uint8Array([9]),
			counter: 0,
			transports: [],
		})
	})

	it("uses up a challenge issued to this user, from the domain's origins", async () => {
		webauthn.verifyRegistrationResponse.mockResolvedValue({ verified: false })

		await registerPasskey(USER_ID, registration).catch(() => {})

		const options = webauthn.verifyRegistrationResponse.mock.calls[0][0]

		expect(options).toEqual(
			expect.objectContaining({
				expectedOrigin: ['https://admin.ivoryimage.dev'],
				expectedRPID: 'ivoryimage.dev',
				requireUserVerification: true,
			}),
		)

		await options.expectedChallenge('reg-challenge')

		expect(passkeyRepository.useChallenge).toHaveBeenCalledWith('reg-challenge', USER_ID)
	})

	it.each([
		[
			'is not verified',
			() => webauthn.verifyRegistrationResponse.mockResolvedValue({ verified: false }),
		],
		['throws', () => webauthn.verifyRegistrationResponse.mockRejectedValue(new Error('bad'))],
	])('rejects a passkey that %s', async (_, arrange) => {
		arrange()

		await expect(registerPasskey(USER_ID, registration)).rejects.toMatchObject({
			code: 'passkey_rejected',
		})

		expect(passkeyRepository.insertPasskey).not.toHaveBeenCalled()
	})
})

describe('createSignInOptions', () => {
	it('stores a challenge with no user', async () => {
		webauthn.generateAuthenticationOptions.mockResolvedValue({ challenge: 'sign-in-challenge' })

		await createSignInOptions()

		expect(webauthn.generateAuthenticationOptions).toHaveBeenCalledWith({
			rpID: 'ivoryimage.dev',
			userVerification: 'required',
		})

		expect(passkeyRepository.createChallenge).toHaveBeenCalledWith(
			'sign-in-challenge',
			null,
			expect.any(Date),
		)
	})
})

describe('createSecondFactorOptions', () => {
	it("names the user's passkeys and stores a challenge with no user", async () => {
		webauthn.generateAuthenticationOptions.mockResolvedValue({ challenge: 'second-step' })

		await createSecondFactorOptions(USER_ID)

		expect(passkeyRepository.getPasskeys).toHaveBeenCalledWith(USER_ID)

		expect(webauthn.generateAuthenticationOptions).toHaveBeenCalledWith({
			rpID: 'ivoryimage.dev',
			userVerification: 'required',
			allowCredentials: [{ id: 'credential-1', transports: ['internal'] }],
		})

		expect(passkeyRepository.createChallenge).toHaveBeenCalledWith(
			'second-step',
			null,
			expect.any(Date),
		)
	})
})

describe('authenticatePasskey', () => {
	const verified = { verified: true, authenticationInfo: { newCounter: 5 } }

	it("returns the passkey's user and records its use", async () => {
		webauthn.verifyAuthenticationResponse.mockResolvedValue(verified)

		await expect(authenticatePasskey(assertion, IP)).resolves.toBe(USER_ID)

		expect(passkeyRepository.recordUse).toHaveBeenCalledWith('credential-1', 5)
	})

	it('verifies against the stored key and uses up a sign-in challenge', async () => {
		webauthn.verifyAuthenticationResponse.mockResolvedValue(verified)

		await authenticatePasskey(assertion, IP)

		const options = webauthn.verifyAuthenticationResponse.mock.calls[0][0]

		expect(options.credential).toEqual({
			id: 'credential-1',
			publicKey: stored.public_key,
			counter: 4,
			transports: ['internal'],
		})

		expect(options.requireUserVerification).toBe(true)

		await options.expectedChallenge('sign-in-challenge')

		expect(passkeyRepository.useChallenge).toHaveBeenCalledWith('sign-in-challenge', null)
	})

	it('rejects an unknown passkey without verifying, and reports it', async () => {
		vi.mocked(passkeyRepository.findPasskey).mockResolvedValue(null)

		await expect(authenticatePasskey(assertion, '203.0.113.7')).rejects.toMatchObject({
			code: 'invalid_credentials',
		})

		expect(webauthn.verifyAuthenticationResponse).not.toHaveBeenCalled()

		expect(reportEvent).toHaveBeenCalledWith({
			type: 'login_failed',
			ip: '203.0.113.7',
			details: { passkey: 'credential-1' },
		})
	})

	it('rejects a passkey that fails verification', async () => {
		webauthn.verifyAuthenticationResponse.mockRejectedValue(new Error('bad signature'))

		await expect(authenticatePasskey(assertion, IP)).rejects.toMatchObject({
			code: 'invalid_credentials',
		})

		expect(passkeyRepository.recordUse).not.toHaveBeenCalled()
	})

	it('refuses an inactive user', async () => {
		webauthn.verifyAuthenticationResponse.mockResolvedValue(verified)

		vi.mocked(userRepository.getUserById).mockResolvedValue({ ...user, is_active: false })

		await expect(authenticatePasskey(assertion, IP)).rejects.toMatchObject({
			code: 'account_inactive',
		})
	})
})

describe('getPasskeys', () => {
	it('leaves out the key, the counter and the transports', async () => {
		await expect(getPasskeys(USER_ID)).resolves.toEqual([
			{ id: 'credential-1', name: 'Phone', created_at: stored.created_at, last_used_at: null },
		])
	})
})

describe('renamePasskey', () => {
	it('refuses a passkey that the user does not have', async () => {
		passkeyRepository.renamePasskey.mockResolvedValue(null)

		await expect(renamePasskey(USER_ID, 'credential-9', 'Phone')).rejects.toMatchObject({
			code: 'passkey_not_found',
		})
	})
})

describe('deletePasskey', () => {
	it.each([
		['not_found', 'passkey_not_found'],
		['last_sign_in', 'last_sign_in'],
	] as const)('refuses when the repository answers %s', async (result, code) => {
		vi.mocked(passkeyRepository.deletePasskey).mockResolvedValue(result)

		await expect(deletePasskey(USER_ID, 'credential-1')).rejects.toMatchObject({ code })
	})

	it("deletes only among the user's own passkeys", async () => {
		await deletePasskey(USER_ID, 'credential-1')

		expect(passkeyRepository.deletePasskey).toHaveBeenCalledWith('credential-1', USER_ID)
	})
})
