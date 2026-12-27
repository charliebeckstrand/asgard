import { createRoute, z } from '@hono/zod-openapi'
import type { AuthenticationResponseJSON } from '@simplewebauthn/server'
import { createRouter, errorResponse, jsonRequest, jsonResponse } from 'grid'
import { getIpAddress } from 'grid/middleware'
import { EmailSchema, MessageSchema, toList } from 'skuld'
import {
	AuthError,
	authenticatePasskey,
	authenticateUser,
	checkTurnstile,
	confirmSession,
	createSecondFactorOptions,
	createSignInOptions,
	getActivity,
	registerUser,
	requestPasswordReset,
	resetPassword,
	type SecondFactorProof,
	type SignInProof,
	sendAccountExistsEmail,
	sendEmailCode,
	sendVerificationEmail,
	turnstileSiteKey,
	verifyEmail,
	verifySession,
} from '../auth/index.js'
import { record } from '../lib/activity.js'
import { requireAppOrigin } from '../lib/app-origin.js'
import { logger } from '../lib/log.js'
import { sessionRepository } from '../lib/repositories.js'
import {
	ActivityListSchema,
	LoginPasswordSchema,
	NameSchema,
	PasswordSchema,
	SessionSchema,
} from '../lib/schemas.js'
import {
	clearSessionCookie,
	endingSession,
	getDeviceToken,
	requireAnySession,
	requireSession,
	type SessionEnv,
	signIn,
} from '../middleware/session.js'
import { PasskeyCredentialSchema, PasskeyOptionsSchema } from './passkeys.js'

const LoginRequestSchema = z
	.object({
		email: EmailSchema,
		password: LoginPasswordSchema,
	})
	.openapi('LoginRequest')

const RegisterRequestSchema = z
	.object({
		email: EmailSchema,
		password: PasswordSchema,
		name: NameSchema.optional(),
		turnstile_token: z
			.string()
			.max(2048)
			.optional()
			.openapi({ description: 'The token of the Turnstile widget, when sign-up has one' }),
	})
	.openapi('RegisterRequest')

const RegisterOptionsSchema = z
	.object({
		turnstile_site_key: z.string().nullable().openapi({
			description: 'The key to show Turnstile with, or null when sign-up has no check',
		}),
	})
	.openapi('RegisterOptions')

const TokenSchema = z.string().max(64).openapi({ description: 'The token from the emailed link' })

const VerifyEmailRequestSchema = z.object({ token: TokenSchema }).openapi('VerifyEmailRequest')

const ResetPasswordRequestSchema = z.object({ email: EmailSchema }).openapi('ResetPasswordRequest')

const NewPasswordRequestSchema = z
	.object({
		token: TokenSchema,
		password: PasswordSchema,
		remove_sign_ins: z.boolean().optional().openapi({
			description:
				'Also remove every passkey, authenticator app, recovery code and connected account, for an owner who thinks someone else got in',
		}),
	})
	.openapi('NewPasswordRequest')

const SecondFactorRequestSchema = z
	.union([
		z.object({
			email_code: z.string().max(16).openapi({ description: 'Code from the email' }),
		}),
		z.object({
			totp: z.string().max(16).openapi({ description: 'Code from the authenticator app' }),
		}),
		z.object({
			recovery_code: z.string().max(64).openapi({ description: 'An unused recovery code' }),
		}),
		z.object({ passkey: PasskeyCredentialSchema }),
	])
	.openapi('SecondFactorRequest')

const ConfirmRequestSchema = z
	.union([
		z.object({ password: LoginPasswordSchema }),
		z.object({ passkey: PasskeyCredentialSchema }),
	])
	.openapi('ConfirmRequest')

const loginRoute = createRoute({
	method: 'post',
	path: '/login',
	tags: ['Auth'],
	summary: 'Login with email and password',
	description:
		'Authenticates credentials, starts a one-step session and sets its cookie. A session the browser still holds is replaced. `/session/verify` takes the session past its second step. For a user who turned on emailed codes, the session is `pending` until then.',
	request: {
		body: jsonRequest(LoginRequestSchema),
	},
	responses: {
		200: jsonResponse(SessionSchema, 'Login successful'),
		401: errorResponse('Invalid credentials'),
		403: errorResponse('Account inactive'),
		429: errorResponse('Too many wrong passwords for this email; try again in a minute'),
	},
})

const signInOptionsRoute = createRoute({
	method: 'post',
	path: '/login/options',
	tags: ['Auth'],
	summary: 'Start a passkey sign-in',
	responses: {
		200: jsonResponse(PasskeyOptionsSchema, 'Authentication options'),
	},
})

const passkeyLoginRoute = createRoute({
	method: 'post',
	path: '/login/passkey',
	tags: ['Auth'],
	summary: 'Login with a passkey',
	description:
		'Verifies the passkey against the challenge from `/login/options`, then starts a session like `/login`. A passkey is a second step in itself, so the session starts past it.',
	request: {
		body: jsonRequest(PasskeyCredentialSchema),
	},
	responses: {
		200: jsonResponse(SessionSchema, 'Login successful'),
		401: errorResponse('Passkey not recognized'),
		403: errorResponse('Account inactive'),
	},
})

const logoutRoute = createRoute({
	method: 'post',
	path: '/logout',
	tags: ['Auth'],
	summary: 'Logout',
	description: 'Deletes the current session and clears its cookie.',
	responses: {
		200: jsonResponse(MessageSchema, 'Logged out'),
	},
})

const sessionRoute = createRoute({
	method: 'get',
	path: '/session',
	tags: ['Auth'],
	summary: 'Get current session',
	description:
		'Returns the current session and its user, or 401. A session that waits for its second step has `pending: true`.',
	responses: {
		200: jsonResponse(SessionSchema, 'Active session'),
		401: errorResponse('Not authenticated'),
	},
})

const activityRoute = createRoute({
	method: 'get',
	path: '/activity',
	tags: ['Auth'],
	summary: 'Get recent activity',
	description:
		"Returns the latest activity on the signed-in user's account, newest first: sign-ins, changes to how they sign in, and what admins did.",
	responses: {
		200: jsonResponse(ActivityListSchema, 'Recent activity'),
		401: errorResponse('Not authenticated'),
	},
})

const deleteOtherSessionsRoute = createRoute({
	method: 'delete',
	path: '/sessions',
	tags: ['Auth'],
	summary: 'Sign out other devices',
	description: 'Deletes every session of the current user except this one.',
	responses: {
		204: { description: 'Other sessions deleted' },
		401: errorResponse('Not authenticated'),
	},
})

const verifyOptionsRoute = createRoute({
	method: 'post',
	path: '/session/verify/options',
	tags: ['Auth'],
	summary: 'Start a passkey second step',
	description: 'Returns passkey options that name the passkeys of the signed-in user.',
	responses: {
		200: jsonResponse(PasskeyOptionsSchema, 'Authentication options'),
		401: errorResponse('Not authenticated'),
	},
})

const verifyEmailCodeRoute = createRoute({
	method: 'post',
	path: '/session/verify/email',
	tags: ['Auth'],
	summary: 'Email a second-step code',
	description:
		'Emails the signed-in user a code for `/session/verify`. It works once, for ten minutes, on this session. A new code replaces the last one, at most once a minute.',
	responses: {
		204: { description: 'Code sent' },
		401: errorResponse('Not authenticated'),
		409: errorResponse('Email codes are not on'),
		429: errorResponse('A code was sent less than a minute ago, or too many emails today'),
	},
})

const verifyRoute = createRoute({
	method: 'post',
	path: '/session/verify',
	tags: ['Auth'],
	summary: 'Pass the second step',
	description:
		'Checks an emailed code, passkey, authenticator code or recovery code of the signed-in user and marks the session as past its second step. The fifth wrong try ends the session. Past five wrong tries across all their sessions, a user gets one try every fifteen minutes.',
	request: {
		body: jsonRequest(SecondFactorRequestSchema),
	},
	responses: {
		200: jsonResponse(SessionSchema, 'Session verified'),
		400: errorResponse('Code or passkey not accepted'),
		401: errorResponse('Not authenticated'),
		409: errorResponse('No second factor'),
		410: errorResponse('Too many tries; the session ended'),
		429: errorResponse('Too many wrong tries for this user; try again in 15 minutes'),
	},
})

const confirmRoute = createRoute({
	method: 'post',
	path: '/session/confirm',
	tags: ['Auth'],
	summary: 'Confirm that it is still you',
	description:
		'Checks the password or a passkey of the signed-in user, so that this session may make the changes that need a sign-in from the last ten minutes. The session stays the same. Passkey options come from `/session/verify/options`. A passkey also passes the second step. The fifth wrong try ends the session.',
	request: {
		body: jsonRequest(ConfirmRequestSchema),
	},
	responses: {
		204: { description: 'Confirmed' },
		400: errorResponse('Password or passkey not accepted'),
		401: errorResponse('Not authenticated'),
		410: errorResponse('Too many tries; the session ended'),
	},
})

const registerOptionsRoute = createRoute({
	method: 'get',
	path: '/register/options',
	tags: ['Auth'],
	summary: 'Get what the sign-up page needs',
	responses: {
		200: jsonResponse(RegisterOptionsSchema, 'Sign-up options'),
	},
})

const registerRoute = createRoute({
	method: 'post',
	path: '/register',
	tags: ['Auth'],
	summary: 'Register a new account',
	description:
		'Creates an account and emails a link that verifies its address. When the email already has an account, emails its owner instead. Answers the same either way, so no one can learn who has an account. A network gets three sign-ups a day, counted either way.',
	request: {
		body: jsonRequest(RegisterRequestSchema),
	},
	responses: {
		202: jsonResponse(MessageSchema, 'Check your email'),
		400: errorResponse(
			'Validation error, an unknown app origin, a failed Turnstile check, or a password known from a data breach',
		),
		429: errorResponse('Too many sign-ups from this network today'),
	},
})

const sendVerificationRoute = createRoute({
	method: 'post',
	path: '/verify-email',
	tags: ['Auth'],
	summary: 'Email a verification link',
	description:
		'Emails the signed-in user a link that verifies their address, for 24 hours. A new link replaces the last one, at most once a minute.',
	responses: {
		204: { description: 'Link sent' },
		400: errorResponse('Unknown app origin'),
		401: errorResponse('Not authenticated'),
		409: errorResponse('Email already verified'),
		429: errorResponse('A link was sent less than a minute ago'),
	},
})

const verifyEmailRoute = createRoute({
	method: 'post',
	path: '/verify-email/confirm',
	tags: ['Auth'],
	summary: 'Verify an email',
	description: 'Uses the token of a verification link and marks the email verified.',
	request: {
		body: jsonRequest(VerifyEmailRequestSchema),
	},
	responses: {
		204: { description: 'Email verified' },
		400: errorResponse('Link expired or already used'),
	},
})

const requestPasswordResetRoute = createRoute({
	method: 'post',
	path: '/reset-password',
	tags: ['Auth'],
	summary: 'Email a password reset link',
	description:
		'Emails a link that sets a new password, for one hour, when an active account has the email. Answers the same either way.',
	request: {
		body: jsonRequest(ResetPasswordRequestSchema),
	},
	responses: {
		202: jsonResponse(MessageSchema, 'Link sent if the account exists'),
		400: errorResponse('Unknown app origin'),
	},
})

const resetPasswordRoute = createRoute({
	method: 'post',
	path: '/reset-password/confirm',
	tags: ['Auth'],
	summary: 'Set a new password',
	description:
		'Uses the token of a reset link to set a new password, marks the email verified, and ends every session of the user. With `remove_sign_ins`, also removes every other way to sign in. The token that undoes an email change also gives the old email back, and always removes the other ways to sign in.',
	request: {
		body: jsonRequest(NewPasswordRequestSchema),
	},
	responses: {
		204: { description: 'Password set' },
		400: errorResponse('Link expired or already used, or a password known from a data breach'),
	},
})

export const authRoutes = createRouter<SessionEnv>()
	.openapi(loginRoute, async (c) => {
		const { email, password } = c.req.valid('json')

		const userId = await authenticateUser(email, password, getIpAddress(c), getDeviceToken(c))

		return c.json(await signIn(c, userId, 'password'), 200)
	})
	.openapi(signInOptionsRoute, async (c) => {
		return c.json(await createSignInOptions(), 200)
	})
	.openapi(passkeyLoginRoute, async (c) => {
		const credential = c.req.valid('json') as AuthenticationResponseJSON

		const userId = await authenticatePasskey(credential, getIpAddress(c))

		return c.json(await signIn(c, userId, 'passkey'), 200)
	})
	.openapi(logoutRoute, async (c) => {
		const current = c.get('session')

		if (current) {
			await sessionRepository.deleteSession(current.id)
		}

		clearSessionCookie(c)

		return c.json({ message: 'Logged out' }, 200)
	})
	.openapi(sessionRoute, async (c) => {
		const current = requireAnySession(c)

		return c.json(current, 200)
	})
	.openapi(activityRoute, async (c) => {
		const current = requireSession(c)

		return c.json(toList(await getActivity(current.user.id)), 200)
	})
	.openapi(deleteOtherSessionsRoute, async (c) => {
		const current = requireSession(c)

		await sessionRepository.deleteUserSessions(current.user.id, { except: current.id })

		await record(c, {
			userId: current.user.id,
			actorId: current.user.id,
			action: 'signed_out_elsewhere',
		})

		return c.body(null, 204)
	})
	.openapi(verifyOptionsRoute, async (c) => {
		const current = requireAnySession(c)

		return c.json(await createSecondFactorOptions(current.user.id), 200)
	})
	.openapi(verifyEmailCodeRoute, async (c) => {
		await sendEmailCode(requireAnySession(c))

		return c.body(null, 204)
	})
	.openapi(verifyRoute, async (c) => {
		const current = requireAnySession(c)

		const proof = c.req.valid('json') as SecondFactorProof

		await endingSession(c, verifySession(current, proof, getIpAddress(c)))

		return c.json({ ...current, two_step: true, pending: false }, 200)
	})
	.openapi(confirmRoute, async (c) => {
		const current = requireSession(c)

		const proof = c.req.valid('json') as SignInProof

		await endingSession(c, confirmSession(current, proof, getIpAddress(c)))

		return c.body(null, 204)
	})
	.openapi(registerOptionsRoute, (c) => c.json({ turnstile_site_key: turnstileSiteKey() }, 200))
	.openapi(registerRoute, async (c) => {
		const { email, password, name, turnstile_token } = c.req.valid('json')

		// Checked first, so an account is never made without its email.
		const origin = requireAppOrigin(c)

		const ip = getIpAddress(c)

		await checkTurnstile(turnstile_token, ip)

		const user = await registerUser(email, password, ip, name)

		// Sent in the background, so a mail outage never fails a sign-up and both
		// answers take the same time. The account page can send another link.
		const sending = user
			? sendVerificationEmail(user, origin)
			: sendAccountExistsEmail(email, origin)

		sending.catch((err: unknown) => {
			logger().error({ err }, 'failed to send a sign-up email')
		})

		return c.json({ message: 'Check your email to finish signing up' }, 202)
	})
	.openapi(sendVerificationRoute, async (c) => {
		const current = requireSession(c)

		if (current.user.is_verified) {
			throw new AuthError('email_verified', 'Your email is already verified')
		}

		await sendVerificationEmail(current.user, requireAppOrigin(c))

		return c.body(null, 204)
	})
	.openapi(verifyEmailRoute, async (c) => {
		const userId = await verifyEmail(c.req.valid('json').token)

		await record(c, { userId, actorId: userId, action: 'email_verified' })

		return c.body(null, 204)
	})
	.openapi(requestPasswordResetRoute, async (c) => {
		const origin = requireAppOrigin(c)

		// Runs in the background, so the answer takes as long whether or not the
		// account exists.
		requestPasswordReset(c.req.valid('json').email, origin).catch((err: unknown) => {
			logger().error({ err }, 'failed to send a password reset email')
		})

		return c.json({ message: 'If an account has that email, a link is on its way' }, 202)
	})
	.openapi(resetPasswordRoute, async (c) => {
		const { token, password, remove_sign_ins } = c.req.valid('json')

		const { userId, emailRestored } = await resetPassword(token, password, {
			removeSignIns: remove_sign_ins,
			device: getDeviceToken(c),
		})

		if (emailRestored) {
			await record(c, { userId, actorId: userId, action: 'email_restored' })
		}

		await record(c, { userId, actorId: userId, action: 'password_reset' })

		if (remove_sign_ins || emailRestored) {
			await record(c, { userId, actorId: userId, action: 'second_factors_reset' })
		}

		return c.body(null, 204)
	})
