import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createTempDir } from '../fixtures.ts'

describe('createTempDir', () => {
	let tmp: Awaited<ReturnType<typeof createTempDir>>

	beforeEach(async () => {
		tmp = await createTempDir('vali-test-')
	})

	// The removal is due when the test ends, so only a hook after it can check.
	afterAll(() => {
		expect(existsSync(tmp.path)).toBe(false)
	})

	it('writes files, in folders too, and is gone when the test ends', async () => {
		expect(tmp.path).toContain('vali-test-')

		await tmp.writeFile('folder/test.txt', 'hello')

		expect(await readFile(join(tmp.path, 'folder/test.txt'), 'utf-8')).toBe('hello')
	})
})
