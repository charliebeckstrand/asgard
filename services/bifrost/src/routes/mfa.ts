import { createRoute, z } from '@hono/zod-openapi'
import { createRouter, errorResponse, jsonRequest, jsonResponse } from 'grid'
import {
	confirmTotp,
	deleteTotp,
	generateRecoveryCodes,
	secondFactorMethods,
	startTotpSetup,
} from '../auth/index.js'
import { recordChange } from '../lib/activity.js'
import { mfaRepository, sessionRepository } from '../lib/repositories.js'
import {
	authorizeSignInChange,
	requireAnySession,
	type SessionEnv,
	sessionRequired,
} from '../middleware/session.js'

// A user manages only their own second factors. Passkeys have their own routes
// under `/auth/passkeys`.

const FactorsSchema = z
	.object({
		enabled: z.boolean().openapi({ description: 'Whether sign-in takes a second step' }),
		email: z.boolean().openapi({
			description:
				'Whether a code emailed to the user is a second step. Always on for an admin; others turn it on with `PUT /email`',
		}),
		passkeys: z.number().int(),
		totp: z.boolean().openapi({ description: 'Whether an authenticator app is on' }),
		recovery_codes: z.number().int().openapi({ description: 'Unused recovery codes' }),
	})
	.openapi('Factors')

const TotpSetupSchema = z
	.object({
		secret: z.string().openapi({ description: 'The secret, base32, for typing into an app' }),
		uri: z.string().openapi({ description: 'The `otpauth://` URI, for a QR code' }),
	})
	.openapi('TotpSetup')

const TotpConfirmSchema = z
	.object({ code: z.string().max(16).openapi({ description: 'A code the app shows now' }) })
	.openapi('TotpConfirm')

const RecoveryCodesSchema = z
	.object({ codes: z.array(z.string()).openapi({ description: 'Shown this once' }) })
	.openapi('RecoveryCodes')

const getFactorsRoute = createRoute({
	method: 'get',
	path: '/',
	tags: ['MFA'],
	summary: 'Show your second factors',
	responses: {
		200: jsonResponse(FactorsSchema, 'Your second factors'),
		401: errorResponse('Not authenticated'),
	},
})

const totpSetupRoute = createRoute({
	method: 'post',
	path: '/totp/setup',
	tags: ['MFA'],
	summary: 'Start adding an authenticator app',
	description:
		'Needs a sign-in from the last ten minutes. The app stays off until `POST /totp` confirms a code; a new setup replaces an unconfirmed one.',
	responses: {
		200: jsonResponse(TotpSetupSchema, 'Secret for the app'),
		401: errorResponse('Not authenticated'),
		403: errorResponse('Sign in again'),
		409: errorResponse('An authenticator app is already on'),
		503: errorResponse('Authenticator apps are not set up on this server'),
	},
})

const totpConfirmRoute = createRoute({
	method: 'post',
	path: '/totp',
	tags: ['MFA'],
	summary: 'Turn on the authenticator app',
	description: 'Needs a sign-in from the last ten minutes, and a code from the app.',
	request: {
		body: jsonRequest(TotpConfirmSchema),
	},
	responses: {
		204: { description: 'Authenticator app on' },
		400: errorResponse('Code not correct'),
		401: errorResponse('Not authenticated'),
		403: errorResponse('Sign in again'),
		404: errorResponse('No setup to confirm'),
	},
})

const totpDeleteRoute = createRoute({
	method: 'delete',
	path: '/totp',
	tags: ['MFA'],
	summary: 'Remove the authenticator app',
	description:
		'Needs a sign-in from the last ten minutes. Recovery codes go with the last second factor.',
	responses: {
		204: { description: 'Authenticator app removed' },
		401: errorResponse('Not authenticated'),
		403: errorResponse('Sign in again'),
		404: errorResponse('No authenticator app'),
	},
})

const emailCodesOnRoute = createRoute({
	method: 'put',
	path: '/email',
	tags: ['MFA'],
	summary: 'Turn on emailed codes',
	description:
		'Needs a verified email and a sign-in from the last ten minutes. Each later sign-in with a password or a connected account then waits for a second step, in every app. Sessions that are already signed in stay so.',
	responses: {
		204: { description: 'Emailed codes on' },
		401: errorResponse('Not authenticated'),
		403: errorResponse('Email not verified, or sign in again'),
	},
})

const emailCodesOffRoute = createRoute({
	method: 'delete',
	path: '/email',
	tags: ['MFA'],
	summary: 'Turn off emailed codes',
	description:
		'Needs the second step and a sign-in from the last ten minutes. An admin still gets codes. Recovery codes go with the last second factor.',
	responses: {
		204: { description: 'Emailed codes off' },
		401: errorResponse('Not authenticated'),
		403: errorResponse('Second step needed, or sign in again'),
	},
})

const recoveryCodesRoute = createRoute({
	method: 'post',
	path: '/recovery-codes',
	tags: ['MFA'],
	summary: 'Make new recovery codes',
	description:
		'Needs a sign-in from the last ten minutes and a second factor. Replaces any earlier codes.',
	responses: {
		200: jsonResponse(RecoveryCodesSchema, 'New recovery codes'),
		401: errorResponse('Not authenticated'),
		403: errorResponse('Sign in again'),
		409: errorResponse('No second factor'),
	},
})

const mfaRoutes = createRouter<SessionEnv>()

mfaRoutes.use('*', sessionRequired)

mfaRoutes.openapi(getFactorsRoute, async (c) => {
	const { user } = requireAnySession(c)

	const factors = await mfaRepository.getFactors(user.id)

	return c.json({ enabled: secondFactorMethods(factors).length > 0, ...factors }, 200)
})

mfaRoutes.openapi(totpSetupRoute, async (c) => {
	const session = await authorizeSignInChange(c)

	return c.json(await startTotpSetup(session.user), 200)
})

mfaRoutes.openapi(totpConfirmRoute, async (c) => {
	const session = await authorizeSignInChange(c)

	await confirmTotp(session.user.id, c.req.valid('json').code)

	// A first factor has no second step to pass, so adding it is one.
	await sessionRepository.passSecondStep(session.id)

	await recordChange(
		c,
		session.user.id,
		'authenticator_added',
		'An authenticator app was added to your account',
	)

	return c.body(null, 204)
})

mfaRoutes.openapi(totpDeleteRoute, async (c) => {
	const session = await authorizeSignInChange(c)

	await deleteTotp(session.user.id)

	await recordChange(
		c,
		session.user.id,
		'authenticator_removed',
		'The authenticator app was removed from your account',
	)

	return c.body(null, 204)
})

mfaRoutes.openapi(emailCodesOnRoute, async (c) => {
	const session = await authorizeSignInChange(c)

	await mfaRepository.setEmailCodes(session.user.id, true)

	await recordChange(
		c,
		session.user.id,
		'email_codes_on',
		'Email codes were turned on for your account',
	)

	return c.body(null, 204)
})

mfaRoutes.openapi(emailCodesOffRoute, async (c) => {
	const session = await authorizeSignInChange(c)

	await mfaRepository.setEmailCodes(session.user.id, false)

	await recordChange(
		c,
		session.user.id,
		'email_codes_off',
		'Email codes were turned off for your account',
	)

	return c.body(null, 204)
})

mfaRoutes.openapi(recoveryCodesRoute, async (c) => {
	const session = await authorizeSignInChange(c)

	const codes = await generateRecoveryCodes(session.user.id)

	await recordChange(
		c,
		session.user.id,
		'recovery_codes_created',
		'New recovery codes were made for your account',
	)

	return c.json({ codes }, 200)
})

export { mfaRoutes }
