import { createEnvironment, requiredInProduction } from 'grid/environment'
import { z } from 'zod'

export const environment = createEnvironment({
	DATABASE_URL: z.string(),
	// PEM of the database server's CA. Unset encrypts without verifying the server,
	// so production requires it: a lost binding fails the deploy instead of letting
	// anyone on the path pose as the database.
	DATABASE_CA_CERT: requiredInProduction(z.string()),
	VIDAR_API_KEY: z.string().min(32, 'VIDAR_API_KEY must be at least 32 characters'),
})
