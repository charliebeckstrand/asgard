import { existsSync, globSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'

const ManifestVarSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('value'), default: z.string().optional() }),
	z.object({ type: z.literal('secret') }),
	z.object({ type: z.literal('ref'), service: z.string(), key: z.string().optional() }),
])

export type ManifestVar = z.infer<typeof ManifestVarSchema>

const ManifestSchema = z.object({
	name: z.string(),
	port: z.number(),
	database: z.object({ name: z.string(), role: z.string(), password: z.string() }).optional(),
	vars: z.record(z.string(), ManifestVarSchema).default({}),
})

type Manifest = z.infer<typeof ManifestSchema>

export interface DiscoveredManifest {
	manifest: Manifest
	dir: string
}

function walkUpFor(start: string, marker: string): string {
	let dir = start

	while (!existsSync(resolve(dir, marker))) {
		const parent = resolve(dir, '..')

		if (parent === dir) throw new Error(`${marker} not found`)

		dir = parent
	}

	return dir
}

function readManifest(dir: string): Manifest {
	const path = resolve(dir, 'manifest.json')

	const parsed = ManifestSchema.safeParse(JSON.parse(readFileSync(path, 'utf-8')))

	if (!parsed.success) {
		throw new Error(`Invalid manifest at ${path}:\n${z.prettifyError(parsed.error)}`)
	}

	return parsed.data
}

export function getManifestPort(): number {
	const dir = walkUpFor(process.cwd(), 'manifest.json')

	return readManifest(dir).port
}

export function findWorkspaceRoot(start: string = process.cwd()): string {
	return walkUpFor(start, 'pnpm-workspace.yaml')
}

export function discoverManifests(workspaceRoot: string): Map<string, DiscoveredManifest> {
	const found = new Map<string, DiscoveredManifest>()

	for (const path of globSync('services/*/manifest.json', { cwd: workspaceRoot })) {
		const dir = resolve(workspaceRoot, dirname(path))

		const manifest = readManifest(dir)

		found.set(manifest.name, { manifest, dir })
	}

	return found
}
