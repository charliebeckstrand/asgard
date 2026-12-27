import { createRoute, z } from '@hono/zod-openapi'
import { createRouter, errorResponse, HTTPException, jsonRequest, jsonResponse } from 'grid'
import { getIpAddress } from 'grid/middleware'
import type { Context } from 'hono'
import { EmailSchema, TimestampSchema, UserSchema } from 'skuld'
import {
	AuthError,
	addPassword,
	changePassword,
	confirmEmailChange,
	getPasskeys,
	removePassword,
	sendAccountDeletedEmail,
	startEmailChange,
} from '../auth/index.js'
import { record, recordChange } from '../lib/activity.js'
import { requireAppOrigin } from '../lib/app-origin.js'
import { logger } from '../lib/log.js'
import {
	activityRepository,
	mfaRepository,
	oauthRepository,
	sessionRepository,
	userRepository,
} from '../lib/repositories.js'
import {
	ActivitySchema,
	LoginPasswordSchema,
	NameSchema,
	PasskeySchema,
	PasswordSchema,
} from '../lib/schemas.js'
import {
	authorizeAccountDeletion,
	authorizeEmailChange,
	authorizePasswordChange,
	authorizeSignInChange,
	clearSessionCookie,
	endingSession,
	getDeviceToken,
	requireSession,
	type SessionEnv,
} from '../middleware/session.js'
import { requestMimir, unavailable } from './mimir.js'
import { IdentitySchema } from './oauth.js'

// The account is the user's: they can change their name, email and password, take a copy
// of everything kept about them, and delete it all. Apps' data lives in Mimir, so both reach it too.

const AccountExportSchema = z
	.object({
		exported_at: TimestampSchema,
		user: UserSchema,
		passkeys: z.array(PasskeySchema),
		connected_accounts: z.array(IdentitySchema),
		authenticator_app: z.boolean().openapi({ description: 'Whether an authenticator app is on' }),
		email_codes: z.boolean().openapi({ description: 'Whether an emailed code is a second step' }),
		activity: z.array(ActivitySchema),
		app_data: z
			.record(z.string(), z.unknown())
			.openapi({ description: "Each app's data, as Mimir keeps it" }),
	})
	.openapi('AccountExport')

const exportAccountRoute = createRoute({
	method: 'get',
	path: '/export',
	tags: ['Account'],
	summary: 'Export your account',
	description:
		'Everything kept about the signed-in user, as one JSON file: the account, how they sign in, the activity of the last 90 days, and the data of each app. Secrets and password hashes stay out.',
	responses: {
		200: jsonResponse(AccountExportSchema, 'Your account'),
		401: errorResponse('Not authenticated'),
		503: errorResponse('App data is unavailable'),
	},
})

const AccountSchema = z
	.object({
		user: UserSchema,
		has_password: z.boolean().openapi({
			description: 'Whether a password signs in. An account made with GitHub or Google has none',
		}),
		password_changed_at: TimestampSchema.nullable().openapi({
			description:
				'When the password was last set. Null without a password, or when that was not recorded',
		}),
	})
	.openapi('Account')

const getAccountRoute = createRoute({
	method: 'get',
	path: '/',
	tags: ['Account'],
	summary: 'Get your account',
	responses: {
		200: jsonResponse(AccountSchema, 'Your account'),
		401: errorResponse('Not authenticated'),
	},
})

const PasswordChangeSchema = z
	.object({
		password: PasswordSchema,
		current_password: LoginPasswordSchema.optional().openapi({
			description: 'The password to replace. Leave it out when the account has none',
		}),
	})
	.openapi('PasswordChange')

const changePasswordRoute = createRoute({
	method: 'put',
	path: '/password',
	tags: ['Account'],
	summary: 'Set your password',
	description:
		'Replaces the password, or sets the first one, ends every other session, and emails the owner. Needs the second step, when the user has a second factor. A replacement needs the current password, and the fifth wrong one ends the session. A first password needs a verified email and a sign-in or a confirmation from the last ten minutes.',
	request: {
		body: jsonRequest(PasswordChangeSchema),
	},
	responses: {
		204: { description: 'Password set' },
		400: errorResponse('Wrong current password, or a password known from a data breach'),
		401: errorResponse('Not authenticated'),
		403: errorResponse('Second step, a new sign-in or a verified email needed'),
		409: errorResponse('The account has a password, so the current one is needed'),
		410: errorResponse('Too many tries; the session ended'),
	},
})

const removePasswordRoute = createRoute({
	method: 'delete',
	path: '/password',
	tags: ['Account'],
	summary: 'Remove your password',
	description:
		'Removes the password of a user who has a passkey, ends every other session, and emails the owner. Needs the second step, a verified email, and a sign-in or a confirmation from the last ten minutes. A password reset link still sets a new one.',
	responses: {
		204: { description: 'Password removed' },
		401: errorResponse('Not authenticated'),
		403: errorResponse('Second step, a new sign-in or a verified email needed'),
		404: errorResponse('The account has no password'),
		409: errorResponse('The account has no passkey'),
	},
})

const AccountUpdateSchema = z
	.object({
		name: NameSchema.nullable().openapi({ description: 'The new name, or null for none' }),
	})
	.openapi('AccountUpdate')

const EmailChangeRequestSchema = z.object({ email: EmailSchema }).openapi('EmailChangeRequest')

const EmailChangeConfirmSchema = z
	.object({
		code: z.string().max(16).openapi({ description: 'The code sent to the new email' }),
	})
	.openapi('EmailChangeConfirm')

const updateAccountRoute = createRoute({
	method: 'patch',
	path: '/',
	tags: ['Account'],
	summary: 'Change your name',
	request: {
		body: jsonRequest(AccountUpdateSchema),
	},
	responses: {
		200: jsonResponse(UserSchema, 'Your account'),
		401: errorResponse('Not authenticated'),
	},
})

const changeEmailRoute = createRoute({
	method: 'post',
	path: '/email',
	tags: ['Account'],
	summary: 'Start changing your email',
	description:
		'Sends a six-digit code to the new email. The email stays as it is until `POST /email/confirm` gets the code. Needs the second step, when the user has a second factor, and a sign-in or a confirmation from the last ten minutes. The answer is the same when another account has the email.',
	request: {
		body: jsonRequest(EmailChangeRequestSchema),
	},
	responses: {
		204: { description: 'Code sent' },
		400: errorResponse('Unknown app origin'),
		401: errorResponse('Not authenticated'),
		403: errorResponse('Second step or a new sign-in needed'),
		409: errorResponse('That is already your email'),
		429: errorResponse('An email was just sent, or too many were sent today'),
	},
})

const confirmEmailRoute = createRoute({
	method: 'post',
	path: '/email/confirm',
	tags: ['Account'],
	summary: 'Change your email',
	description:
		'Finishes the change that this session started, within ten minutes. The new email counts as verified, and every other session ends. A verified old email first gets a link that undoes the change for seven days, and `/auth/reset-password/confirm` takes its token. The fifth wrong try ends the change.',
	request: {
		body: jsonRequest(EmailChangeConfirmSchema),
	},
	responses: {
		200: jsonResponse(UserSchema, 'Your account'),
		400: errorResponse('The code is not correct, or it has expired'),
		401: errorResponse('Not authenticated'),
		429: errorResponse('Too many emails were sent today to send the old email its link'),
	},
})

const deleteAccountRoute = createRoute({
	method: 'delete',
	path: '/',
	tags: ['Account'],
	summary: 'Delete your account',
	description:
		"Deletes the signed-in user's account and all of its data, ends every session, and emails the owner. Needs the second step, when the user has a second factor, and a sign-in from the last ten minutes. An admin can't delete their account until the admin role is removed.",
	responses: {
		204: { description: 'Account deleted' },
		401: errorResponse('Not authenticated'),
		403: errorResponse('Second step or a new sign-in needed, or an admin account'),
		503: errorResponse('App data is unavailable, so nothing was deleted'),
	},
})

/**
 * Sends `method` to Mimir's `/api/account` for the user of the session. Any
 * answer but a success is a 503, so a refused deletion never passes for a done one.
 */
async function accountData(c: Context<SessionEnv>, method: 'GET' | 'DELETE'): Promise<Response> {
	const res = await requestMimir(c, '/api/account', { method })

	if (!res.ok) {
		logger().error({ status: res.status, method }, 'mimir refused account data')

		throw unavailable()
	}

	return res
}

const adminAccount = () =>
	new HTTPException(403, { message: 'Remove the admin role before deleting the account' })

export const accountRoutes = createRouter<SessionEnv>()
	.openapi(exportAccountRoute, async (c) => {
		const { user } = requireSession(c)

		const [passkeys, identities, factors, activity, appData] = await Promise.all([
			getPasskeys(user.id),
			oauthRepository.getIdentities(user.id),
			mfaRepository.getFactors(user.id),
			activityRepository.listActivity(user.id),
			accountData(c, 'GET').then((res) => res.json() as Promise<object>),
		])

		return c.json(
			{
				exported_at: new Date().toISOString(),
				user,
				passkeys,
				connected_accounts: identities,
				authenticator_app: factors.totp,
				email_codes: factors.email,
				activity,
				app_data: appData,
			},
			200,
		)
	})
	.openapi(getAccountRoute, async (c) => {
		const { user } = requireSession(c)

		return c.json({ user, ...(await userRepository.getPasswordState(user.id)) }, 200)
	})
	.openapi(changePasswordRoute, async (c) => {
		const { password, current_password } = c.req.valid('json')

		if (current_password !== undefined) {
			const current = await authorizePasswordChange(c)

			await endingSession(
				c,
				changePassword(current, password, current_password, getIpAddress(c), getDeviceToken(c)),
			)

			await recordChange(c, current.user.id, 'password_changed', 'Your password was changed')

			return c.body(null, 204)
		}

		const current = await authorizeSignInChange(c)

		await addPassword(current, password, getDeviceToken(c))

		await recordChange(c, current.user.id, 'password_added', 'A password was added to your account')

		return c.body(null, 204)
	})
	.openapi(removePasswordRoute, async (c) => {
		const current = await authorizeSignInChange(c)

		await removePassword(current, getDeviceToken(c))

		await recordChange(
			c,
			current.user.id,
			'password_removed',
			'The password was removed from your account',
		)

		return c.body(null, 204)
	})
	.openapi(updateAccountRoute, async (c) => {
		const { user } = requireSession(c)

		const updated = await userRepository.setUserName(user.id, c.req.valid('json').name)

		if (!updated) throw new AuthError('not_authenticated', 'Not authenticated')

		return c.json(updated, 200)
	})
	.openapi(changeEmailRoute, async (c) => {
		const current = await authorizeEmailChange(c)

		await startEmailChange(current, c.req.valid('json').email, requireAppOrigin(c))

		return c.body(null, 204)
	})
	.openapi(confirmEmailRoute, async (c) => {
		const current = requireSession(c)

		await confirmEmailChange(current, c.req.valid('json').code, requireAppOrigin(c))

		const user = await userRepository.getUserById(current.user.id)

		if (!user) throw new AuthError('not_authenticated', 'Not authenticated')

		await record(c, { userId: user.id, actorId: user.id, action: 'email_changed' })

		return c.json(user, 200)
	})
	.openapi(deleteAccountRoute, async (c) => {
		const current = await authorizeAccountDeletion(c)

		const { user } = current

		if (user.roles.includes('admin')) throw adminAccount()

		// Other sessions end first, so none of them can write app data after
		// Mimir deletes it. When Mimir fails, the account stays, and the user can
		// try again from this session.
		await sessionRepository.deleteUserSessions(user.id, { except: current.id })

		await accountData(c, 'DELETE')

		const deleted = await userRepository.deleteUser(user.id)

		if (!deleted) throw adminAccount()

		clearSessionCookie(c)

		logger().info({ userId: user.id }, 'account deleted')

		// Sent in the background, so a mail outage never keeps the account.
		sendAccountDeletedEmail(deleted).catch((err: unknown) => {
			logger().error({ err }, 'failed to send an account deleted email')
		})

		return c.body(null, 204)
	})
