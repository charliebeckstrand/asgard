import { z } from 'zod'
import { getManifestPort } from './manifest.js'

/**
 * Required when NODE_ENV is production, so a lost setting fails the deploy, and
 * optional elsewhere. Reads NODE_ENV when the schema is built.
 */
export function requiredInProduction<T extends z.ZodType>(schema: T) {
	return process.env.NODE_ENV === 'production' ? schema : schema.optional()
}

/** Reads the settings that every service has, and its `extra` ones, on first use. */
export function createEnvironment<T extends z.ZodRawShape>(extra: T) {
	const schema = z
		.object({
			PORT: z.coerce.number().default(() => getManifestPort()),
			NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
			DATABASE_URL: z.string(),
			// PEM of the database server's CA. Unset encrypts without verifying the server,
			// so production requires it: a lost binding fails the deploy instead of letting
			// anyone on the path pose as the database.
			DATABASE_CA_CERT: requiredInProduction(z.string()),
		})
		.extend(extra)

	let cached: z.infer<typeof schema> | null = null

	return function environment() {
		if (cached) return cached

		// Treat empty strings as undefined so optional() fields work correctly
		// (e.g. DigitalOcean sets unresolved secrets to "" instead of leaving them unset)
		const env = Object.fromEntries(Object.entries(process.env).filter(([_, v]) => v !== ''))

		const result = schema.safeParse(env)

		if (!result.success) {
			console.error(`Invalid environment variables:\n${z.prettifyError(result.error)}`)

			process.exit(1)
		}

		cached = result.data

		return cached
	}
}
