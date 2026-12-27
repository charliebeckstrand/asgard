import { createEnvironment, requiredInProduction } from 'grid/environment'
import { z } from 'zod'

export const environment = createEnvironment({
	DATABASE_URL: z.string(),
	// PEM of the database server's CA. Unset encrypts without verifying the server,
	// so production requires it: a lost binding fails the deploy instead of letting
	// anyone on the path pose as the database.
	DATABASE_CA_CERT: requiredInProduction(z.string()),
	MIMIR_API_KEY: z.string().min(32, 'MIMIR_API_KEY must be at least 32 characters'),
	// The DigitalOcean Spaces bucket that keeps photos, and a key that can read,
	// write and delete in it. The endpoint is the region's, such as
	// https://nyc3.digitaloceanspaces.com. Outside production, unset turns photos off.
	SPACES_KEY: requiredInProduction(z.string()),
	SPACES_SECRET: requiredInProduction(z.string()),
	SPACES_REGION: requiredInProduction(z.string()),
	SPACES_BUCKET: requiredInProduction(z.string()),
	SPACES_ENDPOINT: requiredInProduction(z.string()),
})
