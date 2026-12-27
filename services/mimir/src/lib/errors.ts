import { HTTPException } from 'grid'

const DATA_STATUS = {
	// Bifrost refuses with these too, so an app handles both the same way.
	not_authenticated: 401,
	role_required: 403,
	email_unverified: 403,

	'photo-not-yours': 400,
	'visit-outside-trip': 400,
	'stop-place-not-found': 400,
	'place-not-found': 404,
	'trip-not-found': 404,
	'record-not-found': 404,
	'folder-not-found': 404,
	'trip-days-exclude-visits': 409,
	'photo-missing': 409,
	'too-many-places': 409,
	'too-many-visits': 409,
	'too-many-trips': 409,
	'too-many-records': 409,
	'too-many-folders': 409,
	'too-many-photos': 409,
	'too-much-data': 409,
} as const

type DataErrorCode = keyof typeof DATA_STATUS

/** A refused request that names itself, so an app can act on it without matching the message. */
export class DataError extends HTTPException {
	readonly code: DataErrorCode

	constructor(code: DataErrorCode, message: string) {
		super(DATA_STATUS[code], { message })
		this.code = code
		this.name = 'DataError'
	}
}

/** The refusal of a write that would keep more bytes than a user may. */
export function tooMuchData(): DataError {
	return new DataError(
		'too-much-data',
		'There is no room left to save this. Delete something first.',
	)
}
