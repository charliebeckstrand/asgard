import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { onTestFinished } from 'vitest'

/**
 * Creates a temporary directory for the running test, and removes it when the
 * test ends, even if the test fails. Call it in a test or a `beforeEach`:
 *
 * @example
 * ```ts
 * const tmp = await createTempDir('my-test-')
 *
 * await tmp.writeFile('migration.sql', 'CREATE TABLE t (id INT)')
 * ```
 */
export async function createTempDir(prefix = 'vali-') {
	const path = await mkdtemp(join(tmpdir(), prefix))

	onTestFinished(() => rm(path, { recursive: true }))

	return {
		/** The absolute path to the temporary directory */
		path,

		/** Writes a file at a path in the directory, and makes the folders on the way. */
		async writeFile(name: string, content: string) {
			const file = join(path, name)

			await mkdir(dirname(file), { recursive: true })

			await writeFile(file, content)
		},
	}
}
