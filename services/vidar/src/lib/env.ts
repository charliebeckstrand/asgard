import { createEnvironment } from 'grid/environment'
import { z } from 'zod'

export const environment = createEnvironment({
	VIDAR_API_KEY: z.string().min(32, 'VIDAR_API_KEY must be at least 32 characters'),
})
