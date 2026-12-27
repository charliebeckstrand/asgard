import { sql } from 'saga'
import { dockerAvailable } from 'vali/containers'
import {
	changeDocument,
	changeDocuments,
	deleteDocuments,
	MAX_DOCUMENT_BYTES,
	readDocument,
} from '../../handlers/documents.ts'
import { db } from '../../lib/db.ts'
import { setupTestDb } from '../test-db.ts'

const USER = '00000000-0000-4000-8000-000000000001'

setupTestDb()

describe.skipIf(!dockerAvailable)('documents', () => {
	it('reads a document that does not exist as undefined', async () => {
		expect(await readDocument(USER, 'trips')).toBeUndefined()
	})

	it('writes a document and reads it back', async () => {
		await changeDocument(USER, 'places', () => ({ result: null, value: [{ id: 'a' }] }))

		expect(await readDocument(USER, 'places')).toEqual([{ id: 'a' }])
	})

	it('writes nothing when the change gives no value', async () => {
		await changeDocument(USER, 'trips', () => ({ result: null }))

		expect(await readDocument(USER, 'trips')).toBeUndefined()
	})

	it('runs changes to one document one at a time', async () => {
		const user = '00000000-0000-4000-8000-000000000002'

		const add = () =>
			changeDocument(user, 'places', (document) => ({
				result: null,
				value: [...((document as unknown[] | undefined) ?? []), { id: 'b' }],
			}))

		await Promise.all(Array.from({ length: 10 }, add))

		expect(await readDocument(user, 'places')).toHaveLength(10)
	})

	it('changes several documents together, writing only those given a value', async () => {
		const user = '00000000-0000-4000-8000-000000000004'

		await changeDocument(user, 'trips', () => ({ result: null, value: [{ id: 't' }] }))

		const read = await changeDocuments(user, ['places', 'trips'], (documents) => ({
			result: documents,
			values: [[{ id: 'p' }], undefined],
		}))

		expect(read).toEqual([undefined, [{ id: 't' }]])

		expect(await readDocument(user, 'places')).toEqual([{ id: 'p' }])

		expect(await readDocument(user, 'trips')).toEqual([{ id: 't' }])
	})

	it('writes none of the documents when a change throws', async () => {
		const user = '00000000-0000-4000-8000-000000000005'

		await expect(
			changeDocuments(user, ['places', 'trips'], () => {
				throw new Error('refused')
			}),
		).rejects.toThrow('refused')

		expect(await readDocument(user, 'places')).toBeUndefined()
	})

	it('runs changes that share a document one at a time, whatever their order', async () => {
		const user = '00000000-0000-4000-8000-000000000006'

		const add = (names: ('places' | 'trips')[]) =>
			changeDocuments(user, names, (documents) => ({
				result: null,
				values: documents.map((document) => [...((document as unknown[] | undefined) ?? []), {}]),
			}))

		await Promise.all(
			Array.from({ length: 10 }, (_, i) => add(i % 2 ? ['places', 'trips'] : ['trips', 'places'])),
		)

		expect(await readDocument(user, 'places')).toHaveLength(10)

		expect(await readDocument(user, 'trips')).toHaveLength(10)
	})

	it('refuses a document past the limit, and writes none of the change', async () => {
		// The two quotes of the JSON string count too, and each é is two bytes.
		const full = 'é'.repeat((MAX_DOCUMENT_BYTES - 2) / 2)

		await changeDocument(USER, 'places', () => ({ result: null, value: full }))

		await expect(
			changeDocuments(USER, ['trips', 'places'], () => ({
				result: null,
				values: [[], `${full}x`],
			})),
		).rejects.toMatchObject({ status: 409, code: 'too-much-data' })

		expect(await readDocument(USER, 'places')).toBe(full)

		expect(await readDocument(USER, 'trips')).toBeUndefined()
	})

	it('lets a document already past the limit shrink', async () => {
		await db.exec(sql`
			INSERT INTO documents (user_id, name, value)
			VALUES (${USER}, 'places', to_jsonb(repeat('x', ${MAX_DOCUMENT_BYTES + 10}::int)))
		`)

		const smaller = 'x'.repeat(MAX_DOCUMENT_BYTES + 5)

		await changeDocument(USER, 'places', () => ({ result: null, value: smaller }))

		expect(await readDocument(USER, 'places')).toBe(smaller)
	})

	it("deletes every document of the user and no one else's", async () => {
		const other = '00000000-0000-4000-8000-000000000003'

		await changeDocument(USER, 'trips', () => ({ result: null, value: [] }))

		await changeDocument(other, 'places', () => ({ result: null, value: [] }))

		await deleteDocuments(USER)

		expect(await readDocument(USER, 'places')).toBeUndefined()

		expect(await readDocument(USER, 'trips')).toBeUndefined()

		expect(await readDocument(other, 'places')).toEqual([])
	})
})
