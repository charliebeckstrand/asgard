import { z } from '@hono/zod-openapi'
import { createListSchema } from './composites.js'
import { IdSchema, IpAddressSchema, TimestampSchema } from './primitives.js'

const BanSchema = z
	.object({
		id: IdSchema,
		ip: IpAddressSchema,
		reason: z.string(),
		rule_id: z.string().nullable(),
		created_by: z.enum(['system', 'manual', 'vidar']).openapi({ description: 'Origin of the ban' }),
		expires_at: TimestampSchema.nullable(),
		created_at: TimestampSchema,
	})
	.openapi('Ban')

export type Ban = z.infer<typeof BanSchema>

export const BanListSchema = createListSchema(BanSchema, 'BanList')

export type BanList = z.infer<typeof BanListSchema>

const RuleSeveritySchema = z
	.enum(['low', 'medium', 'high'])
	.openapi({ description: 'Rule / threat severity' })

export type RuleSeverity = z.infer<typeof RuleSeveritySchema>

export const ThreatSchema = z
	.object({
		id: IdSchema,
		threat_type: z.string(),
		severity: RuleSeveritySchema,
		ip: IpAddressSchema,
		details: z.record(z.string(), z.unknown()),
		action_taken: z.string().nullable(),
		resolved: z.boolean(),
		created_at: TimestampSchema,
	})
	.openapi('Threat')

export type Threat = z.infer<typeof ThreatSchema>

export const ThreatListSchema = createListSchema(ThreatSchema, 'ThreatList')

export type ThreatList = z.infer<typeof ThreatListSchema>

export const ResolveThreatSchema = z
	.object({
		resolved: z.boolean().openapi({ description: 'Whether the threat has been handled' }),
	})
	.openapi('ResolveThreat')
