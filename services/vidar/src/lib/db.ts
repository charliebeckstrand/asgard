import { createDb } from 'saga'
import { environment } from './env.ts'
import { logger } from './log.ts'

export const db = createDb(() => {
	const env = environment()

	return { url: env.DATABASE_URL, ca: env.DATABASE_CA_CERT, logger: logger() }
})
