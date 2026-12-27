import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { validationHook } from '../../http/validation-hook.ts'

const app = new OpenAPIHono({ defaultHook: validationHook })

const route = createRoute({
	method: 'post',
	path: '/test',
	request: {
		body: {
			content: {
				'application/json': {
					schema: z.object({
						email: z.email('Invalid email address'),
						password: z.string().min(8, 'Password must be at least 8 characters'),
					}),
				},
			},
			required: true,
		},
	},
	responses: {
		200: {
			content: { 'application/json': { schema: z.object({ ok: z.boolean() }) } },
			description: 'Success',
		},
	},
})

app.openapi(route, (c) => c.json({ ok: true }, 200))

function post(body: object) {
	return app.request('/test', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	})
}

describe('validationHook', () => {
	it('answers 400 with the message of the failure and a code to act on', async () => {
		const res = await post({ email: 'user@example.com', password: 'short' })

		expect(res.status).toBe(400)

		expect(await res.json()).toEqual({
			error: 'Validation Error',
			message: 'Password must be at least 8 characters',
			statusCode: 400,
			code: 'invalid_request',
		})
	})

	it('joins the messages of several failures', async () => {
		const res = await post({ email: 'not-an-email', password: 'short' })

		expect(await res.json()).toMatchObject({
			message: 'Invalid email address; Password must be at least 8 characters',
		})
	})

	it('puts the field in front of a message that does not name it', async () => {
		const res = await post({ email: 'not-an-email' })

		expect(await res.json()).toMatchObject({
			message:
				'Invalid email address; `password`: Invalid input: expected string, received undefined',
		})
	})

	it('passes through valid requests', async () => {
		const res = await post({ email: 'user@example.com', password: 'validpassword123' })

		expect(res.status).toBe(200)

		expect(await res.json()).toEqual({ ok: true })
	})
})
