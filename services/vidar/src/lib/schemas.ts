import { z } from '@hono/zod-openapi'
import { IpAddressSchema } from 'skuld'

export const IngestEventSchema = z
	.object({
		ip: IpAddressSchema,
		// A snake_case name, the form the threat rules name the events they count.
		event_type: z
			.string()
			.min(1)
			.max(100)
			.regex(/^[a-z0-9_]+$/)
			.openapi({ description: 'Type of event', example: 'login_failed' }),
		details: z.record(z.string(), z.unknown()).default({}).openapi({
			description: 'Additional details. `email` is the SHA-256 of the email the event names.',
		}),
		service: z
			.string()
			.min(1)
			.max(100)
			.openapi({ description: 'Service name', example: 'bifrost' }),
	})
	.openapi('IngestEvent')

export type IngestEvent = z.infer<typeof IngestEventSchema>

export const CheckIpResponseSchema = z.object({ banned: z.boolean() }).openapi('CheckIpResponse')
