vi.mock('../../lib/repositories.js')

vi.mock('../../lib/mailer.js')

vi.mock('../../lib/breached-passwords.js')

import { verify } from '@node-rs/argon2'
import { makeSession, makeUser, USER_ID } from '../../__tests__/fixtures.js'
import { isBreachedPassword } from '../../lib/breached-passwords.js'
import type { EmailTokenRepository } from '../../lib/email-token-repository.js'
import { type Email, sendEmail as send } from '../../lib/mailer.js'
import * as repositories from '../../lib/repositories.js'
import {
	ADMIN_CODE_LIMITS,
	CODE_LIMITS,
	confirmEmailChange,
	EMAIL_CHANGE_LIMITS,
	EMAIL_CODE_TTL_SECONDS,
	EMAIL_INTERVAL_SECONDS,
	LINK_LIMITS,
	MAX_EMAIL_CHANGE_TRIES,
	NOTICE_LIMITS,
	RESET_PASSWORD_TTL_SECONDS,
	requestPasswordReset,
	resetPassword,
	sendAccountDeletedEmail,
	sendAccountExistsEmail,
	sendEmailCode,
	sendSecurityNotice,
	sendVerificationEmail,
	startEmailChange,
	UNDO_EMAIL_CHANGE_TTL_SECONDS,
	VERIFY_EMAIL_TTL_SECONDS,
	verifyEmail,
} from '../email.js'
import { AuthError } from '../errors.js'
import { hashToken } from '../sessions.js'

const ORIGIN = 'https://places.example.com'

const emailTokenRepository = vi.mocked(repositories.emailTokenRepository)

const mfaRepository = vi.mocked(repositories.mfaRepository)

const userRepository = vi.mocked(repositories.userRepository)

const sendEmail = vi.mocked(send)

beforeEach(() => {
	vi.resetAllMocks()

	emailTokenRepository.createToken.mockResolvedValue('created')

	emailTokenRepository.createCode.mockResolvedValue('created')

	emailTokenRepository.createEmailChange.mockResolvedValue('created')

	mfaRepository.getFactors.mockResolvedValue({
		email: true,
		passkeys: 0,
		totp: false,
		recovery_codes: 0,
	})

	emailTokenRepository.verifyEmail.mockResolvedValue('user-1')

	emailTokenRepository.resetPassword.mockResolvedValue({
		userId: 'user-1',
		emailRestored: false,
	})

	emailTokenRepository.countSentEmail.mockResolvedValue(true)

	userRepository.getCredentialsByEmail.mockResolvedValue({
		id: USER_ID,
		hashed_password: 'h',
		is_active: true,
		is_verified: true,
	})

	userRepository.getUserById.mockResolvedValue({
		id: USER_ID,
		email: 'alice@example.com',
		name: null,
		is_active: true,
		is_verified: true,
		roles: ['user'],
		created_at: '2026-01-01T00:00:00.000Z',
		updated_at: '2026-01-01T00:00:00.000Z',
	})

	sendEmail.mockResolvedValue()

	vi.mocked(isBreachedPassword).mockResolvedValue(false)
})

/** The token in the link of the one email sent. */
function sentToken(path: string): string {
	const email = sendEmail.mock.calls[0]?.[0] as Email
	const { text } = email

	const link = text.split('\n').find((line) => line.startsWith(`${ORIGIN}${path}?token=`))

	return new URL(link as string).searchParams.get('token') as string
}

describe('sendVerificationEmail', () => {
	it('stores the hash of a new token and emails its link', async () => {
		await sendVerificationEmail({ id: USER_ID, email: 'alice@example.com' }, ORIGIN)

		expect(sendEmail).toHaveBeenCalledWith(
			expect.objectContaining({ to: 'alice@example.com', subject: 'Verify your email' }),
		)

		const token = sentToken('/verify-email')

		expect(token).toHaveLength(43)

		const [id, userId, purpose, expiresAt, { interval }] = emailTokenRepository.createToken.mock
			.calls[0] as Parameters<EmailTokenRepository['createToken']>

		expect([id, userId, purpose, interval]).toEqual([
			hashToken(token),
			USER_ID,
			'verify_email',
			EMAIL_INTERVAL_SECONDS,
		])

		expect(expiresAt.getTime()).toBeCloseTo(Date.now() + VERIFY_EMAIL_TTL_SECONDS * 1000, -4)
	})

	it('counts the email as one to an unverified address, with the link', async () => {
		await sendVerificationEmail({ id: USER_ID, email: 'alice@example.com' }, ORIGIN)

		expect(emailTokenRepository.createToken).toHaveBeenCalledWith(
			expect.any(String),
			USER_ID,
			'verify_email',
			expect.any(Date),
			{
				interval: EMAIL_INTERVAL_SECONDS,
				email: { to: 'alice@example.com', verified: false },
				limits: LINK_LIMITS,
			},
		)

		expect(emailTokenRepository.countSentEmail).not.toHaveBeenCalled()
	})

	it("refuses to send past the day's limits", async () => {
		emailTokenRepository.createToken.mockResolvedValue('over_budget')

		const sending = sendVerificationEmail({ id: USER_ID, email: 'alice@example.com' }, ORIGIN)

		await expect(sending).rejects.toMatchObject({ code: 'too_many_emails', status: 429 })

		expect(sendEmail).not.toHaveBeenCalled()
	})

	it('refuses to send another link within a minute', async () => {
		emailTokenRepository.createToken.mockResolvedValue('recently_sent')

		const sending = sendVerificationEmail({ id: USER_ID, email: 'alice@example.com' }, ORIGIN)

		await expect(sending).rejects.toMatchObject({ code: 'email_recently_sent', status: 429 })

		expect(sendEmail).not.toHaveBeenCalled()
	})

	it('forgets the link when the email fails, so another can go at once', async () => {
		sendEmail.mockRejectedValue(new Error('mail down'))

		const sending = sendVerificationEmail({ id: USER_ID, email: 'alice@example.com' }, ORIGIN)

		await expect(sending).rejects.toThrow('mail down')

		const [id] = emailTokenRepository.createToken.mock.calls[0] ?? []

		expect(emailTokenRepository.deleteToken).toHaveBeenCalledWith(id)
	})
})

describe('verifyEmail', () => {
	it('uses the hash of the token', async () => {
		await verifyEmail('token')

		expect(emailTokenRepository.verifyEmail).toHaveBeenCalledWith(hashToken('token'))
	})

	it('rejects an unknown, used or expired link', async () => {
		emailTokenRepository.verifyEmail.mockResolvedValue(null)

		await expect(verifyEmail('token')).rejects.toBeInstanceOf(AuthError)

		await expect(verifyEmail('token')).rejects.toMatchObject({ code: 'link_expired' })
	})
})

describe('requestPasswordReset', () => {
	it('emails a reset link to an active user', async () => {
		await requestPasswordReset(' Alice@Example.com ', ORIGIN)

		expect(userRepository.getCredentialsByEmail).toHaveBeenCalledWith('alice@example.com')

		expect(sendEmail).toHaveBeenCalledWith(
			expect.objectContaining({ to: 'alice@example.com', subject: 'Reset your password' }),
		)

		const [id, userId, purpose, expiresAt] = emailTokenRepository.createToken.mock
			.calls[0] as Parameters<EmailTokenRepository['createToken']>

		expect([id, userId, purpose]).toEqual([
			hashToken(sentToken('/reset-password')),
			USER_ID,
			'reset_password',
		])

		expect(expiresAt.getTime()).toBeCloseTo(Date.now() + RESET_PASSWORD_TTL_SECONDS * 1000, -4)
	})

	it.each([
		['no user has the email', null],
		[
			'the user is inactive',
			{ id: USER_ID, hashed_password: 'h', is_active: false, is_verified: true },
		],
	])('sends nothing when %s', async (_, creds) => {
		userRepository.getCredentialsByEmail.mockResolvedValue(creds)

		await requestPasswordReset('alice@example.com', ORIGIN)

		expect(emailTokenRepository.createToken).not.toHaveBeenCalled()

		expect(sendEmail).not.toHaveBeenCalled()
	})

	it('sends nothing within a minute of the last link', async () => {
		emailTokenRepository.createToken.mockResolvedValue('recently_sent')

		await requestPasswordReset('alice@example.com', ORIGIN)

		expect(sendEmail).not.toHaveBeenCalled()
	})

	it.each([true, false])(
		'counts the email by whether the address is verified (%s)',
		async (isVerified) => {
			userRepository.getCredentialsByEmail.mockResolvedValue({
				id: USER_ID,
				hashed_password: 'h',
				is_active: true,
				is_verified: isVerified,
			})

			await requestPasswordReset('alice@example.com', ORIGIN)

			const [, , , , { email }] = emailTokenRepository.createToken.mock.calls[0] as Parameters<
				EmailTokenRepository['createToken']
			>

			expect(email).toEqual({ to: 'alice@example.com', verified: isVerified })
		},
	)

	it("sends nothing past the day's limits", async () => {
		emailTokenRepository.createToken.mockResolvedValue('over_budget')

		await expect(requestPasswordReset('alice@example.com', ORIGIN)).rejects.toMatchObject({
			code: 'too_many_emails',
		})

		expect(sendEmail).not.toHaveBeenCalled()
	})
})

describe('sendAccountExistsEmail', () => {
	it('tells the owner, with a sign-in link and a reset link', async () => {
		await sendAccountExistsEmail(' Alice@Example.com ', ORIGIN)

		expect(sendEmail).toHaveBeenCalledWith(
			expect.objectContaining({ to: 'alice@example.com', subject: 'You already have an account' }),
		)

		const email = sendEmail.mock.calls[0]?.[0] as Email

		expect(email.text).toContain(`${ORIGIN}/login`)

		const [id, userId, purpose] = emailTokenRepository.createToken.mock.calls[0] as Parameters<
			EmailTokenRepository['createToken']
		>

		expect([id, userId, purpose]).toEqual([
			hashToken(sentToken('/reset-password')),
			USER_ID,
			'reset_password',
		])
	})

	it.each([
		['the user is inactive', false, 'created'],
		['a link went out less than a minute ago', true, 'recently_sent'],
	] as const)('sends nothing when %s', async (_, isActive, created) => {
		userRepository.getCredentialsByEmail.mockResolvedValue({
			id: USER_ID,
			hashed_password: 'h',
			is_active: isActive,
			is_verified: true,
		})

		emailTokenRepository.createToken.mockResolvedValue(created)

		await sendAccountExistsEmail('alice@example.com', ORIGIN)

		expect(sendEmail).not.toHaveBeenCalled()
	})
})

describe('the daily email limits', () => {
	it('keep room for notices that links can never spend', () => {
		expect(NOTICE_LIMITS.total).toBeGreaterThan(LINK_LIMITS.total)
	})

	it('keep room for the codes of an admin that the codes of others can never spend', () => {
		expect(ADMIN_CODE_LIMITS.total).toBeGreaterThan(CODE_LIMITS.total)
	})
})

describe('sendEmailCode', () => {
	const session = makeSession()

	it('emails a six-digit code and stores its hash for the session', async () => {
		await sendEmailCode(session)

		const [email] = sendEmail.mock.calls[0] as [Email]

		expect(email).toMatchObject({ to: 'alice@example.com', subject: 'Your sign-in code' })

		const code = email.text.match(/\b\d{6}\b/)?.[0] as string

		const [sessionId, hash, expiresAt, options] = emailTokenRepository.createCode.mock
			.calls[0] as Parameters<EmailTokenRepository['createCode']>

		expect([sessionId, hash]).toEqual([session.id, hashToken(code)])

		expect(expiresAt.getTime()).toBeCloseTo(Date.now() + EMAIL_CODE_TTL_SECONDS * 1000, -4)

		expect(options).toEqual({
			interval: EMAIL_INTERVAL_SECONDS,
			email: { to: 'alice@example.com', verified: true },
			limits: CODE_LIMITS,
		})
	})

	it('counts the code of an admin against the limits of an admin', async () => {
		await sendEmailCode(makeSession({ user: makeUser({ roles: ['user', 'admin'] }) }))

		expect(emailTokenRepository.createCode.mock.calls[0]?.[3]).toMatchObject({
			limits: ADMIN_CODE_LIMITS,
		})
	})

	it('refuses a user whose second step is not email', async () => {
		mfaRepository.getFactors.mockResolvedValue({
			email: false,
			passkeys: 0,
			totp: true,
			recovery_codes: 0,
		})

		await expect(sendEmailCode(session)).rejects.toMatchObject({ code: 'no_second_factor' })

		expect(emailTokenRepository.createCode).not.toHaveBeenCalled()

		expect(sendEmail).not.toHaveBeenCalled()
	})

	it.each([
		['recently_sent', 'email_recently_sent'],
		['over_budget', 'too_many_emails'],
	] as const)('sends nothing when the code is %s', async (created, code) => {
		emailTokenRepository.createCode.mockResolvedValue(created)

		await expect(sendEmailCode(session)).rejects.toMatchObject({ code, status: 429 })

		expect(sendEmail).not.toHaveBeenCalled()
	})

	it('forgets the code when the email fails, so another can go at once', async () => {
		sendEmail.mockRejectedValue(new Error('mail down'))

		await expect(sendEmailCode(session)).rejects.toThrow('mail down')

		expect(emailTokenRepository.deleteCode).toHaveBeenCalledWith(session.id)
	})
})

describe('sendSecurityNotice', () => {
	it('tells the user what changed and where to reset the password', async () => {
		await sendSecurityNotice(USER_ID, 'A passkey was added to your account', ORIGIN)

		const [email] = sendEmail.mock.calls[0] as [Email]

		expect(email.to).toBe('alice@example.com')

		expect(email.subject).toBe('A passkey was added to your account')

		expect(email.text).toContain(`${ORIGIN}/forgot-password`)

		expect(emailTokenRepository.countSentEmail).toHaveBeenCalledWith(
			'alice@example.com',
			true,
			NOTICE_LIMITS,
		)
	})

	it('sends nothing for an unknown user', async () => {
		userRepository.getUserById.mockResolvedValueOnce(null)

		await sendSecurityNotice(USER_ID, 'A passkey was added to your account')

		expect(sendEmail).not.toHaveBeenCalled()
	})
})

describe('sendAccountDeletedEmail', () => {
	it('tells the user their account was deleted, within the budget of an unverified address', async () => {
		await sendAccountDeletedEmail(makeUser({ is_verified: false }))

		const [email] = sendEmail.mock.calls[0] as [Email]

		expect(email.to).toBe('alice@example.com')

		expect(email.subject).toBe('Your account was deleted')

		expect(emailTokenRepository.countSentEmail).toHaveBeenCalledWith(
			'alice@example.com',
			false,
			NOTICE_LIMITS,
		)
	})

	it('refuses once the day has used its emails', async () => {
		emailTokenRepository.countSentEmail.mockResolvedValue(false)

		await expect(sendAccountDeletedEmail(makeUser())).rejects.toMatchObject({
			code: 'too_many_emails',
		})

		expect(sendEmail).not.toHaveBeenCalled()
	})
})

describe('resetPassword', () => {
	it('stores an argon2 hash of the new password', async () => {
		await resetPassword('token', 'new password')

		const [id, hashedPassword] = emailTokenRepository.resetPassword.mock.calls[0] as [
			string,
			string,
		]

		expect(id).toBe(hashToken('token'))

		expect(await verify(hashedPassword, 'new password')).toBe(true)
	})

	it('keeps the other ways to sign in unless asked to remove them', async () => {
		await resetPassword('token', 'new password')

		await resetPassword('token', 'new password', { removeSignIns: true, device: 'device-token' })

		expect(emailTokenRepository.resetPassword.mock.calls.map((call) => call[2])).toEqual([
			{ removeSignIns: false },
			{ removeSignIns: true, deviceId: hashToken('device-token') },
		])
	})

	it('refuses a password known from a data breach before using the link', async () => {
		vi.mocked(isBreachedPassword).mockResolvedValue(true)

		await expect(resetPassword('token', 'new password')).rejects.toMatchObject({
			code: 'password_breached',
			status: 400,
		})

		expect(emailTokenRepository.resetPassword).not.toHaveBeenCalled()
	})

	it('rejects an unknown, used or expired link', async () => {
		emailTokenRepository.resetPassword.mockResolvedValue(null)

		await expect(resetPassword('token', 'new password')).rejects.toMatchObject({
			code: 'link_expired',
			status: 400,
		})
	})
})

describe('startEmailChange', () => {
	const NEW = 'new@example.com'

	beforeEach(() => {
		userRepository.getCredentialsByEmail.mockResolvedValue(null)
	})

	it('emails a code to the new email alone', async () => {
		const session = makeSession()

		await startEmailChange(session, ' New@Example.com ', ORIGIN)

		const [change, options] = emailTokenRepository.createEmailChange.mock.calls[0] as Parameters<
			EmailTokenRepository['createEmailChange']
		>

		expect(sendEmail).toHaveBeenCalledOnce()

		const [{ to, text }] = sendEmail.mock.calls[0] as [Email]

		expect(to).toBe(NEW)

		expect(change).toMatchObject({
			userId: USER_ID,
			sessionId: session.id,
			email: NEW,
			codeHash: hashToken(text.match(/\b\d{6}\b/)?.[0] as string),
		})

		expect(options).toEqual({
			interval: EMAIL_INTERVAL_SECONDS,
			email: { to: NEW, verified: false },
			limits: EMAIL_CHANGE_LIMITS,
		})
	})

	it('tells the owner of a taken email, with a code to no one', async () => {
		userRepository.getCredentialsByEmail.mockResolvedValue({
			id: 'other',
			hashed_password: 'h',
			is_active: true,
			is_verified: true,
		})

		await startEmailChange(makeSession(), NEW, ORIGIN)

		const [email] = sendEmail.mock.calls[0] as [Email]

		expect(email).toMatchObject({ to: NEW, subject: 'You already have an account' })

		expect(email.text).not.toMatch(/\b\d{6}\b/)
	})

	it('refuses the email that the user has', async () => {
		await expect(
			startEmailChange(makeSession(), 'ALICE@example.com', ORIGIN),
		).rejects.toMatchObject({ code: 'email_unchanged', status: 409 })

		expect(sendEmail).not.toHaveBeenCalled()
	})

	it.each([
		['recently_sent', 'email_recently_sent'],
		['over_budget', 'too_many_emails'],
	] as const)('sends nothing when the change is %s', async (created, code) => {
		emailTokenRepository.createEmailChange.mockResolvedValue(created)

		await expect(startEmailChange(makeSession(), NEW, ORIGIN)).rejects.toMatchObject({ code })

		expect(sendEmail).not.toHaveBeenCalled()
	})

	it('forgets the change when an email fails, so the user can ask again at once', async () => {
		sendEmail.mockRejectedValue(new Error('mail down'))

		await expect(startEmailChange(makeSession(), NEW, ORIGIN)).rejects.toThrow('mail down')

		expect(emailTokenRepository.deleteEmailChange).toHaveBeenCalledWith(USER_ID)
	})
})

describe('confirmEmailChange', () => {
	const NEW = 'new@example.com'

	const session = makeSession()

	const change = { userId: USER_ID, sessionId: session.id }

	beforeEach(() => {
		emailTokenRepository.checkEmailChange.mockResolvedValue(NEW)

		emailTokenRepository.applyEmailChange.mockResolvedValue(true)
	})

	it('changes the email, after the old one got a link that undoes it', async () => {
		await confirmEmailChange(session, '123456', ORIGIN)

		expect(emailTokenRepository.checkEmailChange).toHaveBeenCalledWith(
			{ ...change, codeHash: hashToken('123456') },
			MAX_EMAIL_CHANGE_TRIES,
		)

		expect(emailTokenRepository.countSentEmail).toHaveBeenCalledWith(
			'alice@example.com',
			true,
			NOTICE_LIMITS,
		)

		expect(sendEmail).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				to: 'alice@example.com',
				text: expect.stringContaining(NEW),
			}),
		)

		const [applied, reversal] = emailTokenRepository.applyEmailChange.mock.calls[0] as Parameters<
			EmailTokenRepository['applyEmailChange']
		>

		expect(applied).toEqual({ ...change, email: NEW })

		expect(reversal?.id).toBe(hashToken(sentToken('/reset-password')))

		expect(reversal?.expiresAt.getTime()).toBeCloseTo(
			Date.now() + UNDO_EMAIL_CHANGE_TTL_SECONDS * 1000,
			-4,
		)
	})

	it('tells an old email that was never verified nothing', async () => {
		const unverified = makeSession({ user: makeUser({ is_verified: false }) })

		await confirmEmailChange(unverified, '123456', ORIGIN)

		expect(sendEmail).not.toHaveBeenCalled()

		expect(emailTokenRepository.applyEmailChange).toHaveBeenCalledWith(
			{ ...change, email: NEW },
			null,
		)
	})

	it.each([
		[
			'has no room today',
			() => emailTokenRepository.countSentEmail.mockResolvedValue(false),
			'We have sent all the email we can today',
		],
		['fails', () => sendEmail.mockRejectedValue(new Error('mail down')), 'mail down'],
	])('changes nothing when the email to the old address %s', async (_, arrange, message) => {
		arrange()

		await expect(confirmEmailChange(session, '123456', ORIGIN)).rejects.toThrow(message)

		expect(emailTokenRepository.applyEmailChange).not.toHaveBeenCalled()
	})

	it('refuses a wrong code, and tells no one', async () => {
		emailTokenRepository.checkEmailChange.mockResolvedValue(null)

		await expect(confirmEmailChange(session, '000000', ORIGIN)).rejects.toMatchObject({
			code: 'code_rejected',
			status: 400,
		})

		expect(sendEmail).not.toHaveBeenCalled()

		expect(emailTokenRepository.applyEmailChange).not.toHaveBeenCalled()
	})

	it('refuses a change that is gone, or whose email someone else took', async () => {
		emailTokenRepository.applyEmailChange.mockResolvedValue(false)

		await expect(confirmEmailChange(session, '123456', ORIGIN)).rejects.toMatchObject({
			code: 'code_rejected',
		})
	})
})
