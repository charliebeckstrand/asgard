import { createEnvironment, requiredInProduction } from 'grid/environment'
import { z } from 'zod'

export const environment = createEnvironment({
	MIMIR_API_KEY: z.string().min(32, 'MIMIR_API_KEY must be at least 32 characters'),
	// The DigitalOcean Spaces bucket that keeps photos, and a key that can read,
	// write and delete in it. The endpoint is the region's, such as
	// https://nyc3.digitaloceanspaces.com. Outside production, unset turns photos off.
	SPACES_KEY: requiredInProduction(z.string()),
	SPACES_SECRET: requiredInProduction(z.string()),
	SPACES_REGION: requiredInProduction(z.string()),
	SPACES_BUCKET: requiredInProduction(z.string()),
	SPACES_ENDPOINT: requiredInProduction(z.string()),
	// The user whose vinyl collection anyone may see, without signing in. Unset
	// keeps every collection private.
	VINYL_PUBLIC_USER_ID: z.uuid().optional(),
})
