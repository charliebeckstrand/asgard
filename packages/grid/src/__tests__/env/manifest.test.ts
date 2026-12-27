import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createTempDir } from 'vali/fixtures'
import { discoverManifests, findWorkspaceRoot, getManifestPort } from '../../env/manifest.js'

let tmp: Awaited<ReturnType<typeof createTempDir>>

beforeEach(async () => {
	tmp = await createTempDir('grid-manifest-')
})

describe('findWorkspaceRoot', () => {
	it('walks up to a directory containing pnpm-workspace.yaml', async () => {
		await tmp.writeFile('pnpm-workspace.yaml', '')

		await mkdir(join(tmp.path, 'a/b/c'), { recursive: true })

		expect(findWorkspaceRoot(join(tmp.path, 'a/b/c'))).toBe(tmp.path)
	})

	it('throws when no workspace root is found', () => {
		expect(() => findWorkspaceRoot('/')).toThrow('pnpm-workspace.yaml not found')
	})
})

describe('discoverManifests', () => {
	it('finds the manifest of each service', async () => {
		await tmp.writeFile(
			'services/alpha/manifest.json',
			JSON.stringify({ name: 'alpha', port: 4000 }),
		)

		await tmp.writeFile('services/beta/manifest.json', JSON.stringify({ name: 'beta', port: 4001 }))

		const found = discoverManifests(tmp.path)

		expect([...found.keys()].sort()).toEqual(['alpha', 'beta'])

		expect(found.get('alpha')?.manifest.port).toBe(4000)

		expect(found.get('beta')?.dir).toBe(join(tmp.path, 'services/beta'))
	})

	it('names the problem in an invalid manifest', async () => {
		await tmp.writeFile('services/alpha/manifest.json', JSON.stringify({ name: 'alpha' }))

		expect(() => discoverManifests(tmp.path)).toThrow(/Invalid manifest at [\s\S]*at port/)
	})

	it('skips entries without a manifest.json', async () => {
		await mkdir(join(tmp.path, 'services/without'), { recursive: true })

		await tmp.writeFile('services/with/manifest.json', JSON.stringify({ name: 'with', port: 4000 }))

		const found = discoverManifests(tmp.path)

		expect([...found.keys()]).toEqual(['with'])
	})

	it('returns an empty map when there is no services/ folder', async () => {
		const found = discoverManifests(tmp.path)

		expect(found.size).toBe(0)
	})
})

describe('getManifestPort', () => {
	it('throws when manifest.json is not found', () => {
		vi.spyOn(process, 'cwd').mockReturnValue('/')

		onTestFinished(() => {
			vi.restoreAllMocks()
		})

		expect(() => getManifestPort()).toThrow('manifest.json not found')
	})
})
