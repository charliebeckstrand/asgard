import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
	type DiscoveredManifest,
	discoverManifests,
	findWorkspaceRoot,
	type ManifestVar,
} from './manifest.ts'

export interface SyncEnvOptions {
	/**
	 * `true` regenerates every secret. A `string[]` regenerates only secrets whose
	 * variable name appears in the list (across all services), and refuses a name
	 * that no manifest has as a secret.
	 */
	rotate?: true | string[]
	/** Defaults to the workspace root inferred from the current working directory. */
	workspaceRoot?: string
}

export interface SyncEnvResult {
	written: string[]
	generated: string[]
	rotated: string[]
}

const SECRET_BYTES = 32

// Only a missing file starts empty. Any other failure stops the sync, which
// would otherwise make every secret again and overwrite the cache.
function loadSecrets(path: string): Record<string, string> {
	let raw: string

	try {
		raw = readFileSync(path, 'utf-8')
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}

		throw error
	}

	try {
		return JSON.parse(raw)
	} catch (error) {
		throw new Error(`${path} is not valid JSON. Fix or delete it.`, { cause: error })
	}
}

/** The value of one variable. A ref that leads nowhere is empty, with a warning. */
function resolveVar(
	service: string,
	name: string,
	config: ManifestVar,
	manifests: Map<string, DiscoveredManifest>,
	secrets: Record<string, string>,
): string {
	if (config.type === 'value') return config.default ?? ''

	if (config.type === 'secret') return secrets[`${service}:${name}`] ?? ''

	const broken = (problem: string) => {
		console.warn(`warning: ${service}.${name} references ${problem}`)

		return ''
	}

	const ref = manifests.get(config.service)?.manifest

	if (!ref) return broken(`unknown service '${config.service}'`)

	if (!config.key) return `http://localhost:${ref.port}`

	const target = ref.vars[config.key]

	if (!target) return broken(`'${config.service}.${config.key}' which does not exist`)

	if (target.type === 'ref')
		return broken(`'${config.service}.${config.key}' which is itself a ref`)

	return resolveVar(config.service, config.key, target, manifests, secrets)
}

export function syncEnv(options: SyncEnvOptions = {}): SyncEnvResult {
	const workspaceRoot = options.workspaceRoot ?? findWorkspaceRoot()

	const secretsPath = resolve(workspaceRoot, '.secrets.json')

	const manifests = discoverManifests(workspaceRoot)

	if (manifests.size === 0) {
		throw new Error(`No service manifests found under ${workspaceRoot}`)
	}

	const cache = loadSecrets(secretsPath)

	const secrets: Record<string, string> = options.rotate === true ? {} : { ...cache }

	const rotated: string[] = []

	if (Array.isArray(options.rotate)) {
		for (const varName of options.rotate) {
			const isSecret = [...manifests.values()].some(
				({ manifest }) => manifest.vars[varName]?.type === 'secret',
			)

			if (!isSecret) throw new Error(`No manifest has a secret named ${varName}`)

			for (const cacheKey of Object.keys(secrets)) {
				if (cacheKey.endsWith(`:${varName}`)) {
					delete secrets[cacheKey]

					rotated.push(cacheKey)
				}
			}
		}
	} else if (options.rotate === true) {
		rotated.push(...Object.keys(cache))
	}

	const generated: string[] = []

	for (const [serviceName, { manifest }] of manifests) {
		for (const [varName, config] of Object.entries(manifest.vars)) {
			if (config.type !== 'secret') continue

			const cacheKey = `${serviceName}:${varName}`

			if (!secrets[cacheKey]) {
				secrets[cacheKey] = randomBytes(SECRET_BYTES).toString('hex')

				generated.push(cacheKey)
			}
		}
	}

	const written: string[] = []

	for (const [serviceName, { manifest, dir }] of manifests) {
		const vars = Object.entries(manifest.vars).map(
			([name, config]) => `${name}=${resolveVar(serviceName, name, config, manifests, secrets)}`,
		)

		const lines = [
			`NODE_ENV=${process.env.NODE_ENV ?? 'development'}`,
			`PORT=${manifest.port}`,
			...vars,
		]

		writeFileSync(resolve(dir, '.env'), `${lines.join('\n')}\n`)

		written.push(serviceName)
	}

	writeFileSync(secretsPath, `${JSON.stringify(secrets, null, '\t')}\n`)

	return { written, generated, rotated }
}
