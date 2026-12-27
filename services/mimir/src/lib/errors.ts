import { HTTPException } from 'grid'

/**
 * A refused request that names itself, so an app can act on `code` without
 * matching the message. A code that bifrost refuses with too keeps bifrost's
 * name, so an app handles both the same way.
 */
export class DataError extends HTTPException {
	readonly code: string

	constructor(status: 400 | 401 | 403 | 404 | 409, code: string, message: string) {
		super(status, { message })
		this.code = code
		this.name = 'DataError'
	}
}

/** The refusal of a write that would keep more bytes than a user may. */
export function tooMuchData(): DataError {
	return new DataError(
		409,
		'too-much-data',
		'There is no room left to save this. Delete something first.',
	)
}
