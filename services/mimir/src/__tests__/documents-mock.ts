// The documents as a map, for tests of what an app does with a document.
// lib/documents.integration.test.ts covers the database. An app's test uses it with
// `vi.mock('../../../lib/documents.ts', () => import('../../../__tests__/documents-mock.ts'))`.

export const documents = new Map<string, unknown>()

export async function readDocument(userId: string, name: string): Promise<unknown> {
	return documents.get(`${userId}:${name}`)
}

export async function changeDocuments<T>(
	userId: string,
	names: string[],
	change: (documents: unknown[]) => { result: T; values: unknown[] },
): Promise<T> {
	const { result, values } = change(names.map((name) => documents.get(`${userId}:${name}`)))

	for (const [index, name] of names.entries()) {
		if (values[index] !== undefined) documents.set(`${userId}:${name}`, values[index])
	}

	return result
}

export function changeDocument<T>(
	userId: string,
	name: string,
	change: (document: unknown) => { result: T; value?: unknown },
): Promise<T> {
	return changeDocuments(userId, [name], ([document]) => {
		const { result, value } = change(document)

		return { result, values: [value] }
	})
}
