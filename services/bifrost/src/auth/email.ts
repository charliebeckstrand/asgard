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
 * The limits of the code that goes to a new email. No one has proven that the
 * address is theirs, so it counts as a link does, but apart from them: an email
 * change must not use up the owner's reset links, or show how many went out.
 */
export const EMAIL_CHANGE_LIMITS: EmailLimits = { ...LINK_LIMITS, kind: 'email_change' }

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
 * room, nothing is stored, so the link already in the inbox keeps working. A
 * link whose email fails is forgotten, so the user can ask again at once.
 */
async function sendLink(
	user: { id: string; to: string; verified: boolean },
	origin: string,
	email: LinkEmail,
): Promise<boolean> {
	const token = randomToken()

	const id = hashToken(token)

	const created = await emailTokenRepository.createToken(
		id,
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

	try {
		await sendEmail({
			to: user.to,
			subject: email.subject,
			text: email.text(link).join('\n\n'),
		})
	} catch (err) {
		await emailTokenRepository.deleteToken(id)

		throw err
	}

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
 * link reached their inbox, so their email counts as verified. Their known
 * browsers are forgotten, except the one that resets (`device`, the token of its
 * `__Host-device` cookie). With `removeSignIns`, it also removes every other way
 * to sign in, for an owner who thinks someone else got in. The link that undoes
 * an email change also gives the old email back.
 */
export async function resetPassword(
	token: string,
	password: string,
	{ removeSignIns = false, device }: { removeSignIns?: boolean; device?: string } = {},
): Promise<{ userId: string; emailRestored: boolean }> {
	const hashedPassword = await hashNewPassword(password)

	const reset = await emailTokenRepository.resetPassword(hashToken(token), hashedPassword, {
		removeSignIns,
		deviceId: device && hashToken(device),
	})

	if (!reset) {
		throw new AuthError('link_expired', 'This link has expired or was already used')
	}

	return reset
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

/** A new six-digit code. */
function randomCode(): string {
	return randomInt(1_000_000).toString().padStart(6, '0')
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

	const code = randomCode()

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

/**
 * Starts changing the email of the session's user to `email`, which gets a code.
 *
 * When another account has `email`, its owner is told instead, and the code
 * that is stored goes to no one. The answer is the same, so no one can learn who
 * has an account.
 */
export async function startEmailChange(
	session: Session,
	email: string,
	origin: string,
): Promise<void> {
	const { user } = session

	const to = normalizeEmail(email)

	if (to === user.email) {
		throw new AuthError('email_unchanged', 'That is already your email')
	}

	const taken = (await userRepository.getCredentialsByEmail(to)) !== null

	const code = randomCode()

	const created = await emailTokenRepository.createEmailChange(
		{
			userId: user.id,
			sessionId: session.id,
			email: to,
			codeHash: hashToken(taken ? randomToken() : code),
			expiresAt: expiresIn(EMAIL_CODE_TTL_SECONDS),
		},
		{
			interval: EMAIL_INTERVAL_SECONDS,
			email: { to, verified: false },
			limits: EMAIL_CHANGE_LIMITS,
		},
	)

	if (created === 'recently_sent') {
		throw new AuthError('email_recently_sent', 'We just sent you an email. Try again in a minute.')
	}

	if (created === 'over_budget') throw tooManyEmails()

	try {
		await sendEmail(
			taken
				? {
						to,
						subject: 'You already have an account',
						text: [
							'Someone tried to change the email of another account to this one, but this email already has an account.',
							`If it was you, sign in with this email at ${origin}/login. If it was not you, ignore this email and nothing changes.`,
						].join('\n\n'),
					}
				: {
						to,
						subject: 'Confirm your new email',
						text: [
							`Your code is ${code}.`,
							'Type it in the app to use this email for your account. The code works for 10 minutes. If it was not you, ignore this email and nothing changes.',
						].join('\n\n'),
					},
		)
	} catch (err) {
		await emailTokenRepository.deleteEmailChange(user.id)

		throw err
	}
}

/** How many wrong codes an email change takes before the user must ask again. */
export const MAX_EMAIL_CHANGE_TRIES = 5

/** How long the old email of an account can undo a change of its email. */
export const UNDO_EMAIL_CHANGE_TTL_SECONDS = 7 * 24 * 60 * 60

/**
 * Finishes the email change of the session with the code of
 * {@link startEmailChange}, and signs the user out everywhere else.
 *
 * A verified old email first gets a link on `origin` that undoes the change. It
 * is what lets one code be enough, so the change waits for it: with no room for
 * the email, or with the mail out, nothing changes and the code still works. An
 * unverified old email may be a stranger's, so it learns nothing.
 */
export async function confirmEmailChange(
	session: Session,
	code: string,
	origin: string,
): Promise<void> {
	const { id: sessionId, user } = session

	const change = { userId: user.id, sessionId }

	const email = await emailTokenRepository.checkEmailChange(
		{ ...change, codeHash: hashToken(code) },
		MAX_EMAIL_CHANGE_TRIES,
	)

	if (!email) throw codeRejected()

	const token = user.is_verified ? randomToken() : null

	if (token) {
		await send(
			{
				to: user.email,
				subject: 'The email of your account was changed',
				text: [
					`Your account now uses ${email}. This email no longer signs in.`,
					'If it was you, there is nothing to do. If it was not you, open this link to take your account back:',
					`${origin}/reset-password?token=${token}`,
					'The link works for 7 days. It gives your account this email again, asks for a new password, signs out every device, and removes the passkeys, authenticator app and connected accounts.',
				].join('\n\n'),
			},
			true,
		)
	}

	const applied = await emailTokenRepository.applyEmailChange(
		{ ...change, email },
		token ? { id: hashToken(token), expiresAt: expiresIn(UNDO_EMAIL_CHANGE_TTL_SECONDS) } : null,
	)

	if (!applied) throw codeRejected()
}

function codeRejected(): AuthError {
	return new AuthError(
		'code_rejected',
		'That code is not correct, or it has expired. Check it, or ask for a new one',
	)
}

export function deleteExpiredEmailReversals(): Promise<number> {
	return emailTokenRepository.deleteExpiredEmailReversals()
}

export function deleteExpiredEmailChanges(): Promise<number> {
	return emailTokenRepository.deleteExpiredEmailChanges()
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
