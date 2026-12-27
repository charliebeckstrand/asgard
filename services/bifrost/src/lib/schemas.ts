import { z } from '@hono/zod-openapi'
import { createListSchema, IdSchema, TimestampSchema, UserSchema } from 'skuld'

/** The form every email is stored and looked up in. */
export function normalizeEmail(email: string): string {
	return email.trim().toLowerCase()
}

/** Text that Postgres can store: it refuses the null character. */
export const TextSchema = z
	.string()
	.refine((value) => !value.includes('\0'), 'Must not contain a null character')

/** The name a user gives, at sign-up or later. */
export const NameSchema = TextSchema.trim().min(1).max(255)

export const PasswordSchema = z
	.string()
	.min(8, 'Password must be at least 8 characters')
	.max(128, 'Password must be at most 128 characters')
	.openapi({ description: 'Password (8 to 128 characters)' })

// Capped like PasswordSchema so a huge body can't make argon2 burn CPU.
export const LoginPasswordSchema = z
	.string()
	.min(1)
	.max(128)
	.openapi({ description: 'Login password' })

const ActivityActionSchema = z
	.enum([
		'signed_in',
		'signed_out_elsewhere',
		'email_verified',
		'email_changed',
		'email_restored',
		'password_reset',
		'password_added',
		'password_changed',
		'password_removed',
		'passkey_added',
		'passkey_removed',
		'authenticator_added',
		'authenticator_removed',
		'email_codes_on',
		'email_codes_off',
		'recovery_codes_created',
		'account_connected',
		'account_disconnected',
		'deactivated',
		'reactivated',
		'promoted',
		'demoted',
		'second_factors_reset',
	])
	.openapi('ActivityAction')

export type ActivityAction = z.infer<typeof ActivityActionSchema>

export const ActivitySchema = z
	.object({
		id: IdSchema,
		action: ActivityActionSchema,
		detail: z.string().nullable().openapi({
			description: 'More about the action: how the user signed in, or which provider',
			example: 'passkey',
		}),
		actor_id: IdSchema.nullable().openapi({
			description: 'Who did it: the user, an admin, or null for the operator',
		}),
		ip: z.string().nullable(),
		created_at: TimestampSchema,
	})
	.openapi('Activity')

export type Activity = z.infer<typeof ActivitySchema>

export const ActivityListSchema = createListSchema(ActivitySchema, 'ActivityList')

export const PasskeySchema = z
	.object({
		id: z.string().openapi({ description: 'Credential ID, base64url' }),
		name: z.string().nullable().openapi({ description: 'What the user calls it, or null' }),
		created_at: TimestampSchema,
		last_used_at: TimestampSchema.nullable().openapi({
			description: 'When it last signed the user in or confirmed that it is them, or null',
		}),
	})
	.openapi('Passkey')

export type Passkey = z.infer<typeof PasskeySchema>

export const SessionSchema = z
	.object({
		id: z.string().openapi({ description: 'SHA-256 of the session token, hex' }),
		created_at: TimestampSchema,
		confirmed_at: TimestampSchema.nullable().openapi({
			description:
				'When the user last confirmed that it is them with `/session/confirm`, or null when they have not since they signed in',
		}),
		expires_at: TimestampSchema,
		two_step: z.boolean().openapi({
			description:
				'Whether the session passed a second step: a passkey sign-in, or an emailed code, passkey, app code or recovery code checked on it',
		}),
		pending: z.boolean().openapi({
			description:
				'Whether the session waits for its second step, because its user turned on emailed codes. Until it passes, other routes answer 403 with `second_step_required`',
		}),
		user: UserSchema,
	})
	.openapi('Session')

export type Session = z.infer<typeof SessionSchema>
