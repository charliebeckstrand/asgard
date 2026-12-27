import { createRoute, z } from '@hono/zod-openapi'
import { createRouter, errorResponse, HTTPException, jsonRequest, jsonResponse } from 'grid'
import { createListSchema, IdSchema, toList, UserSchema } from 'skuld'
import { getActivity } from '../auth/index.js'
import { record } from '../lib/activity.js'
import { sessionRepository, userRepository } from '../lib/repositories.js'
import { ActivityListSchema } from '../lib/schemas.js'
import { requireRole, requireSession, type SessionEnv } from '../middleware/session.js'

// Admins manage an account's standing, never its credentials: no passwords,
// no email, no roles. They also can't act on other admins; admins are made
// and unmade by the operator.

const UserIdParamSchema = z.object({
	id: IdSchema,
})

const UserListSchema = createListSchema(UserSchema, 'UserList')

const UpdateUserRequestSchema = z
	.object({
		is_active: z.boolean(),
	})
	.openapi('UpdateUserRequest')

const listUsersRoute = createRoute({
	method: 'get',
	path: '/',
	tags: ['Users'],
	summary: 'List all users',
	responses: {
		200: jsonResponse(UserListSchema, 'List of users'),
		401: errorResponse('Not authenticated'),
		403: errorResponse('Not an admin, or second step needed'),
	},
})

const getUserRoute = createRoute({
	method: 'get',
	path: '/{id}',
	tags: ['Users'],
	summary: 'Get a user by ID',
	request: {
		params: UserIdParamSchema,
	},
	responses: {
		200: jsonResponse(UserSchema, 'User found'),
		401: errorResponse('Not authenticated'),
		403: errorResponse('Not an admin, or second step needed'),
		404: errorResponse('User not found'),
	},
})

const userActivityRoute = createRoute({
	method: 'get',
	path: '/{id}/activity',
	tags: ['Users'],
	summary: "Get a user's recent activity",
	description: 'Newest first: sign-ins, changes to how they sign in, and what admins did.',
	request: {
		params: UserIdParamSchema,
	},
	responses: {
		200: jsonResponse(ActivityListSchema, 'Recent activity'),
		401: errorResponse('Not authenticated'),
		403: errorResponse('Not an admin, or second step needed'),
	},
})

const updateUserRoute = createRoute({
	method: 'patch',
	path: '/{id}',
	tags: ['Users'],
	summary: 'Deactivate or reactivate a user',
	description: 'Deactivating signs the user out everywhere. Admin accounts cannot be changed.',
	request: {
		params: UserIdParamSchema,
		body: jsonRequest(UpdateUserRequestSchema),
	},
	responses: {
		200: jsonResponse(UserSchema, 'User updated'),
		400: errorResponse('Validation error'),
		401: errorResponse('Not authenticated'),
		403: errorResponse('Not an admin, second step needed, or an admin account'),
		404: errorResponse('User not found'),
	},
})

const usersRoutes = createRouter<SessionEnv>()

usersRoutes.use('*', requireRole('admin'))

usersRoutes.openapi(listUsersRoute, async (c) => {
	const users = await userRepository.getUsers()

	return c.json(toList(users), 200)
})

usersRoutes.openapi(getUserRoute, async (c) => {
	const { id } = c.req.valid('param')

	const user = await userRepository.getUserById(id)

	if (!user) {
		throw new HTTPException(404, { message: 'User not found' })
	}

	return c.json(user, 200)
})

usersRoutes.openapi(userActivityRoute, async (c) => {
	const { id } = c.req.valid('param')

	return c.json(toList(await getActivity(id)), 200)
})

usersRoutes.openapi(updateUserRoute, async (c) => {
	const { id } = c.req.valid('param')

	const { is_active } = c.req.valid('json')

	const target = await userRepository.getUserById(id)

	if (!target) {
		throw new HTTPException(404, { message: 'User not found' })
	}

	if (target.roles.includes('admin')) {
		throw new HTTPException(403, { message: 'Admin accounts cannot be changed' })
	}

	const user = await userRepository.setUserActive(id, is_active)

	if (!user) {
		throw new HTTPException(403, { message: 'Admin accounts cannot be changed' })
	}

	if (!is_active) {
		await sessionRepository.deleteUserSessions(id)
	}

	await record(c, {
		userId: id,
		actorId: requireSession(c).user.id,
		action: is_active ? 'reactivated' : 'deactivated',
	})

	return c.json(user, 200)
})

export { usersRoutes }
