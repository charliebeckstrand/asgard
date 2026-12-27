import { z } from '@hono/zod-openapi'

const ErrorSchema = z
	.object({
		error: z.string(),
		message: z.string(),
		statusCode: z.number(),
		code: z
			.string()
			.optional()
			.openapi({ description: 'A stable name for the error, when the service gives one' }),
	})
	.openapi('Error')

/**
 * Build a JSON request-body config for an OpenAPI route.
 *
 *     request: { body: jsonRequest(CreateUserSchema) }
 */
export const jsonRequest = <S extends z.ZodType>(schema: S) =>
	({
		content: { 'application/json': { schema } },
		required: true,
	}) as const

/**
 * Build a JSON response config for an OpenAPI route.
 *
 *     responses: { 200: jsonResponse(UserSchema, 'User found') }
 */
export const jsonResponse = <S extends z.ZodType>(schema: S, description: string) =>
	({
		content: { 'application/json': { schema } },
		description,
	}) as const

/** Shorthand for jsonResponse(ErrorSchema, description) — every error response uses this shape. */
export const errorResponse = (description: string) => jsonResponse(ErrorSchema, description)
