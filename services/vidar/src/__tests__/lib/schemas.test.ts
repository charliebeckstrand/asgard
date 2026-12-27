import { IngestEventSchema } from '../../lib/schemas.ts'

const event = { ip: '192.168.1.1', event_type: 'login_failed', service: 'bifrost' }

describe('IngestEventSchema', () => {
	it('defaults details to an empty object', () => {
		const result = IngestEventSchema.parse(event)

		expect(result.details).toEqual({})
	})

	it.each(['login\nfailed', 'Login Failed', 'a'.repeat(101), ''])(
		'rejects event_type %j',
		(eventType) => {
			const result = IngestEventSchema.safeParse({ ...event, event_type: eventType })

			expect(result.success).toBe(false)
		},
	)
})
