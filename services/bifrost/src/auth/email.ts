import { randomInt } from 'node:crypto'
import type { User } from 'skuld'
import type { EmailLimits, EmailPurpose } from '../lib/email-token-repository.js'
import { type Email, sendEmail } from '../lib/mailer.js'
import { emailTokenRepository, mfaRepository, userRepository } from '../lib/repositories.js'
import { normalizeEmail, type Session } from '../lib/schemas.js'
import { hashNewPassword } from './credentials.js'
import { AuthError } from './errors.js'
import { secondFactorMethods } from './mfa.js'
import { expiresIn, hashToken, randomToken } from './sessions.js'

export const VERIFY_EMAIL_TTL_SECONDS = 24 * 60 * 60

export const RESET_PASSWORD_TTL_SECONDS = 60 * 60

export const EMAIL_CODE_TTL_SECONDS = 10 * 60

/** The least time between two emails of one purpose to one user. */
export const EMAIL_INTERVAL_SECONDS = 60

/**
 * The most emails in a day. The total is the quota of Resend's free plan.
 * Links (verification, reset, the account-exists notice) may spend only 80 of
 * it, so no one who asks for links again and again can leave nothing for the
 * notices that tell an owner their sign-in changed. Anyone can sign up with
 * made-up addresses, so unverified ones get only half. No one address gets
 * more than five links, so no one can spend the rest on a few accounts.
 */
export const LINK_LIMITS: EmailLimits = { kind: 'link', total: 80, unverified: 50, recipient: 5 }

/**
 * The limits of notices about an account (a sign-in change, a deletion),
 * which only its signed-in owner can set off. They may use the whole quota.
 */
export const NOTICE_LIMITS: EmailLimits = {
	kind: 'notice',
	total: 100,
	unverified: 100,
	recipient: 10,
}

/**
 * The limits of an admin's second-step codes. Only someone who signed in to the
 * account can ask for one, and an admin may have no other second step, so their
 * codes may use the whole quota. Twenty to one address is more than anyone signs in.
 */
export const ADMIN_CODE_LIMITS: EmailLimits = {
	kind: 'code',
	total: 100,
	unverified: 100,
	recipient: 20,
}

/** Codes to other users leave the same room as links, for notices and admins. */
export const CODE_LIMITS: EmailLimits = { ...ADMIN_CODE_LIMITS, total: LINK_LIMITS.total }

function tooManyEmails(): AuthError {
	return new AuthError(
		'too_many_emails',
		'We have sent all the email we can today. Try again tomorrow',
	)
}

/** Sends a notice when the last day's limits leave room for it. */
async function send(email: Email, verified: boolean): Promise<void> {
	if (!(await emailTokenRepository.countSentEmail(email.to, verified, NOTICE_LIMITS))) {
		throw tooManyEmails()
	}

	await sendEmail(email)
}

interface LinkEmail {
	purpose: EmailPurpose
	path: string
	ttlSeconds: number
	subject: string
	/** The email's paragraphs, with the link among them. */
	text: (link: string) => string[]
}

/**
 * Stores a new link for the user and emails it to `to`, with the link on
 * `origin`, the app it opens. Like a session, the link holds 32 random bytes
 * and the database only their SHA-256. Returns false, and sends nothing, when
 * the user was sent one less than a minute ago. When the day's limits leave no
 * room, nothing is stored, so the link already in the inbox keeps working.
 */
async function sendLink(
	user: { id: string; to: string; verified: boolean },
	origin: string,
	email: LinkEmail,
): Promise<boolean> {
	const token = randomToken()

	const created = await emailTokenRepository.createToken(
		hashToken(token),
		user.id,
		email.purpose,
		expiresIn(email.ttlSeconds),
		{
			interval: EMAIL_INTERVAL_SECONDS,
			email: { to: user.to, verified: user.verified },
			limits: LINK_LIMITS,
		},
	)

	if (created === 'recently_sent') return false

	if (created === 'over_budget') throw tooManyEmails()

	const link = `${origin}${email.path}?token=${token}`

	await sendEmail({
		to: user.to,
		subject: email.subject,
		text: email.text(link).join('\n\n'),
	})

	return true
}

/** Emails the user a link that verifies their address. */
export async function sendVerificationEmail(
	user: { id: string; email: string },
	origin: string,
): Promise<void> {
	const sent = await sendLink({ id: user.id, to: user.email, verified: false }, origin, {
		purpose: 'verify_email',
		path: '/verify-email',
		ttlSeconds: VERIFY_EMAIL_TTL_SECONDS,
		subject: 'Verify your email',
		text: (link) => [
			'Open this link to verify your email:',
			link,
			'The link works for 24 hours. If you did not create an account, you can ignore this email.',
		],
	})

	if (!sent) {
		throw new AuthError('email_recently_sent', 'We just sent you an email. Try again in a minute.')
	}
}

/** Marks the email of the link's user as verified. Returns the user's id. */
export async function verifyEmail(token: string): Promise<string> {
	const userId = await emailTokenRepository.verifyEmail(hashToken(token))

	if (!userId) {
		throw new AuthError('link_expired', 'This link has expired or was already used')
	}

	return userId
}

/**
 * Emails a link that sets a new password to the active user with `email`, with
 * `subject` and `text`. Sends nothing when there is none, or when they were sent
 * one less than a minute ago.
 */
async function sendResetLink(
	email: string,
	origin: string,
	content: Pick<LinkEmail, 'subject' | 'text'>,
): Promise<void> {
	const creds = await userRepository.getCredentialsByEmail(email)

	if (!creds?.is_active) return

	await sendLink({ id: creds.id, to: email, verified: creds.is_verified }, origin, {
		purpose: 'reset_password',
		path: '/reset-password',
		ttlSeconds: RESET_PASSWORD_TTL_SECONDS,
		...content,
	})
}

/**
 * Emails a link that sets a new password, when an active user has the email.
 * Says nothing either way, so no one can learn who has an account.
 */
export async function requestPasswordReset(email: string, origin: string): Promise<void> {
	await sendResetLink(normalizeEmail(email), origin, {
		subject: 'Reset your password',
		text: (link) => [
			'Someone asked to reset the password of your account. Open this link to choose a new one:',
			link,
			'The link works for one hour. If it was not you, ignore this email and your password stays the same.',
		],
	})
}

/**
 * Tells the owner of `email` that someone tried to sign up with it, in place of
 * telling the one who tried. Carries a reset link in case the owner forgot
 * their password, and like a reset, sends nothing to an inactive account or
 * within a minute of the last link.
 */
export async function sendAccountExistsEmail(email: string, origin: string): Promise<void> {
	await sendResetLink(normalizeEmail(email), origin, {
		subject: 'You already have an account',
		text: (link) => [
			`Someone tried to sign up with this email, but it already has an account. Sign in at ${origin}/login.`,
			'If you forgot your password, open this link to choose a new one:',
			link,
			'The link works for one hour. If it was not you, ignore this email and nothing changes.',
		],
	})
}

/**
 * Sets a new password with a reset link, and signs the user out everywhere. The
 * link reached their inbox, so their email counts as verified. With
 * `removeSignIns`, it also removes every other way to sign in, for an owner who
 * thinks someone else got in. Returns the user's id.
 */
export async function resetPassword(
	token: string,
	password: string,
	{ removeSignIns = false }: { removeSignIns?: boolean } = {},
): Promise<string> {
	const hashedPassword = await hashNewPassword(password)

	const userId = await emailTokenRepository.resetPassword(hashToken(token), hashedPassword, {
		removeSignIns,
	})

	if (!userId) {
		throw new AuthError('link_expired', 'This link has expired or was already used')
	}

	return userId
}

/**
 * Tells the user that `change` happened to how they sign in, such as "A passkey
 * was added to your account", so a change they did not make never goes unseen.
 * With `origin`, it links to the page that resets the password.
 */
export async function sendSecurityNotice(
	userId: string,
	change: string,
	origin?: string,
): Promise<void> {
	const user = await userRepository.getUserById(userId)

	if (!user) return

	const reset = origin ? ` at ${origin}/forgot-password` : ''

	await send(
		{
			to: user.email,
			subject: change,
			text: [
				`${change}.`,
				`If it was you, there is nothing to do. If it was not, reset your password${reset} and remove anything you do not recognize from your account.`,
			].join('\n\n'),
		},
		user.is_verified,
	)
}

/**
 * Tells a user their account was deleted, so a deletion they did not make never
 * goes unseen. Takes the user as they were, since their row is gone.
 */
export async function sendAccountDeletedEmail(user: User): Promise<void> {
	await send(
		{
			to: user.email,
			subject: 'Your account was deleted',
			text: [
				'Your account and all of its data were deleted.',
				'If it was not you, someone else could sign in to your account. You can sign up again with this email, with a new password.',
			].join('\n\n'),
		},
		user.is_verified,
	)
}

/**
 * Emails the session's user a code that passes its second step. It works once,
 * for ten minutes, on this session alone, and a new one replaces it.
 */
export async function sendEmailCode(session: Session): Promise<void> {
	const { id, user } = session

	if (!secondFactorMethods(await mfaRepository.getFactors(user.id)).includes('email')) {
		throw new AuthError('no_second_factor', 'Email codes are not on for your account')
	}

	const code = randomInt(1_000_000).toString().padStart(6, '0')

	const created = await emailTokenRepository.createCode(
		id,
		hashToken(code),
		expiresIn(EMAIL_CODE_TTL_SECONDS),
		{
			interval: EMAIL_INTERVAL_SECONDS,
			email: { to: user.email, verified: user.is_verified },
			limits: user.roles.includes('admin') ? ADMIN_CODE_LIMITS : CODE_LIMITS,
		},
	)

	if (created === 'recently_sent') {
		throw new AuthError('email_recently_sent', 'We just sent you an email. Try again in a minute.')
	}

	if (created === 'over_budget') throw tooManyEmails()

	try {
		await sendEmail({
			to: user.email,
			subject: 'Your sign-in code',
			text: [
				`Your sign-in code is ${code}.`,
				'The code works for 10 minutes. If you did not try to sign in, someone else may have your password, so reset it.',
			].join('\n\n'),
		})
	} catch (err) {
		await emailTokenRepository.deleteCode(id)

		throw err
	}
}

export function deleteExpiredEmailCodes(): Promise<number> {
	return emailTokenRepository.deleteExpiredCodes()
}

export function deleteExpiredEmailTokens(): Promise<number> {
	return emailTokenRepository.deleteExpiredTokens()
}

export function deleteOldSentEmails(): Promise<number> {
	return emailTokenRepository.deleteOldSentEmails()
}
