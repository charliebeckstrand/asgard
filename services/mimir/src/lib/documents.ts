import { type Queryable, sql } from 'saga'
import { db } from './db.ts'
import { tooMuchData } from './errors.ts'

/**
 * Each user has one JSON document for each name, a row of `documents`.
 *
 * Each write reads the document, changes it, and writes it back through
 * {@link changeDocument}, which holds a lock on the document for that time, so
 * two requests that land together can't each read the same document and write
 * back over one another. The lock holds across instances.
 */

export type DocumentName = 'places' | 'trips' | 'predictions' | 'numbers'

/**
 * The most bytes of JSON one document may take. A read or a write holds the
 * whole document in memory, so without this one user could run Mimir out of it.
 */
export const MAX_DOCUMENT_BYTES = 5_000_000

/**
 * What a change gives back: the result for the caller, and the new document.
 * Without `value`, the change writes nothing.
 */
export type Change<T> = { result: T; value?: unknown }

/**
 * Reads one document, or `undefined` where it doesn't exist yet.
 * {@link changeDocuments} passes its transaction as `q`.
 */
export async function readDocument(
	userId: string,
	name: DocumentName,
	q: Queryable = db,
): Promise<unknown> {
	const row = await q.first<{ value: unknown }>(
		sql`SELECT value FROM documents WHERE user_id = ${userId} AND name = ${name}`,
	)

	return row?.value
}

/**
 * Refuses a document past {@link MAX_DOCUMENT_BYTES}. A write that doesn't grow
 * the stored one passes, so a user over the limit can still delete.
 */
function checkSize(json: string, stored: unknown): void {
	const size = Buffer.byteLength(json)

	if (size <= MAX_DOCUMENT_BYTES) return

	if (stored !== undefined && size <= Buffer.byteLength(JSON.stringify(stored))) return

	throw tooMuchData()
}

/**
 * Reads one document, gives it to `change`, and writes the value `change` gives
 * back, in one transaction.
 */
export function changeDocument<T>(
	userId: string,
	name: DocumentName,
	change: (document: unknown) => Change<T>,
): Promise<T> {
	return changeDocuments(userId, [name], ([document]) => {
		const { result, value } = change(document)

		return { result, values: [value] }
	})
}

/**
 * Like {@link changeDocument}, for a change that reads and writes several
 * documents together. `change` gets them in the order of `names`, and gives
 * back each one's new value in that order, `undefined` to leave it. A document
 * that would grow past {@link MAX_DOCUMENT_BYTES} refuses the whole change.
 *
 * An advisory lock holds each document rather than a row lock, because the
 * first write of a document has no row to lock. The locks are taken in name
 * order, so two changes of the same documents can't each wait on the other.
 */
export function changeDocuments<T>(
	userId: string,
	names: DocumentName[],
	change: (documents: unknown[]) => { result: T; values: unknown[] },
): Promise<T> {
	return db.tx(async (tx) => {
		for (const name of [...names].sort()) {
			await tx.exec(
				sql`SELECT pg_advisory_xact_lock(hashtextextended(${userId}::text || ':' || ${name}::text, 0))`,
			)
		}

		const documents: unknown[] = []

		for (const name of names) documents.push(await readDocument(userId, name, tx))

		const { result, values } = change(documents)

		for (const [index, name] of names.entries()) {
			const value = values[index]

			if (value === undefined) continue

			const json = JSON.stringify(value)

			checkSize(json, documents[index])

			await tx.exec(sql`
				INSERT INTO documents (user_id, name, value)
				VALUES (${userId}, ${name}, ${json}::jsonb)
				ON CONFLICT (user_id, name) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
			`)
		}

		return result
	})
}

/**
 * Deletes every document of the user, for when their account is deleted. A
 * write already on its way would write its document again, so bifrost ends
 * the user's other sessions before it asks for this.
 */
export async function deleteDocuments(userId: string, tx: Queryable): Promise<void> {
	await tx.exec(sql`DELETE FROM documents WHERE user_id = ${userId}`)
}
