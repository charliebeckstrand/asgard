import type { Context, Env } from 'hono'
import { errorBody } from './error-handler.js'

interface Issue {
	message: string
	path: PropertyKey[]
}

type ValidationResult = { success: true } | { success: false; error: { issues: Array<Issue> } }

/** The message of an issue, with its field in front when the message doesn't name it. */
function describeIssue({ message, path }: Issue): string {
	const field = path.findLast((part) => typeof part === 'string')

	if (!field || message.toLowerCase().includes(field.toLowerCase())) return message

	return `\`${path.join('.')}\`: ${message}`
}

export function validationHook<E extends Env>(
	result: ValidationResult,
	c: Context<E>,
): Response | undefined {
	if (result.success) return

	const message = result.error.issues.map(describeIssue).join('; ')

	return c.json(
		errorBody(400, message, { error: 'Validation Error', code: 'invalid_request' }),
		400,
	)
}
