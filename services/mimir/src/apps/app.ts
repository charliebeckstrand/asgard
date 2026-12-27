import type { OpenAPIHono } from '@hono/zod-openapi'
import type { Queryable } from 'saga'
import type { UserEnv } from '../middleware/user.ts'

/**
 * What an app gives Mimir. The folder beside this file with the app's name holds
 * the rest of it: its routes, rules, schemas and tests. An app imports what it
 * shares with the others from `lib/`, and nothing from another app.
 */
export interface App {
	/** The start of its paths, `/api/{name}`, and the key of its data in a user's export. */
	name: string
	/** Mounted at `/api/{name}`, so a path here leaves the app out, such as `/folders`. */
	routes: OpenAPIHono<UserEnv>
	/** Everything it keeps about a user, for their export. */
	exportData(userId: string): Promise<unknown>
	/**
	 * Deletes what it keeps about a user outside `documents`, whose rows and the
	 * user's photos Mimir deletes itself. It runs in one transaction with the
	 * other apps' deletes.
	 */
	deleteData?(userId: string, tx: Queryable): Promise<void>
}
