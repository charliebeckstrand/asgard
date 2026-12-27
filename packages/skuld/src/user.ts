import { z } from '@hono/zod-openapi'
import { EmailSchema, IdSchema, TimestampSchema } from './primitives.ts'

const RoleSchema = z.enum(['user', 'admin']).openapi({
	description: '`user` can change data in the apps; `admin` can manage other users',
})

export type Role = z.infer<typeof RoleSchema>

export const UserSchema = z
	.object({
		id: IdSchema,
		email: EmailSchema,
		name: z
			.string()
			.nullable()
			.openapi({ description: 'The name the user gave, or null when none' }),
		is_active: z.boolean(),
		is_verified: z.boolean(),
		roles: z
			.array(RoleSchema)
			.openapi({ description: 'The roles of the account; none means it can change nothing' }),
		created_at: TimestampSchema,
		updated_at: TimestampSchema,
	})
	.openapi('User')

export type User = z.infer<typeof UserSchema>
