import { z } from '@hono/zod-openapi'
import { IdSchema, IpAddressSchema, TimestampSchema } from 'skuld'

// A snake_case name, the form the threat rules name the events they count.
const eventType = z
	.string()
	.min(1)
	.max(100)
	.regex(/^[a-z0-9_]+$/)
	.openapi({ description: 'Type of event', example: 'login_failed' })

const serviceName = z
	.string()
	.min(1)
	.max(100)
	.openapi({ description: 'Service name', example: 'bifrost' })

const details = z.record(z.string(), z.unknown()).openapi({ description: 'Additional details' })

export const IngestEventSchema = z
	.object({
		ip: IpAddressSchema,
		event_type: eventType,
		details: details.default({}),
		service: serviceName,
	})
	.openapi('IngestEvent')

export type IngestEvent = z.infer<typeof IngestEventSchema>

export const SecurityEventSchema = z
	.object({
		id: IdSchema,
		ip: IpAddressSchema,
		event_type: eventType,
		details,
		service: serviceName,
		account: z.string().nullable().openapi({
			description: 'SHA-256 of the email the event names, from details.email',
			example: 'ff8d9819fc0e12bf0d24892e45987e249a28dce836a85cad60e28eaaa8c6d976',
		}),
		created_at: TimestampSchema,
	})
	.openapi('SecurityEvent')

export type SecurityEvent = z.infer<typeof SecurityEventSchema>

export const CheckIpResponseSchema = z
	.object({
		banned: z.boolean(),
		reason: z.string().optional(),
		expires_at: TimestampSchema.optional(),
	})
	.openapi('CheckIpResponse')

export type CheckIpResponse = z.infer<typeof CheckIpResponseSchema>
