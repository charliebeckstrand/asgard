import { EmailSchema, IpAddressSchema } from '../index.ts'

describe('IpAddressSchema', () => {
	it.each(['192.168.1.100', '::1', '2001:db8::8a2e:370:7334'])('accepts %s', (ip) => {
		expect(IpAddressSchema.safeParse(ip).success).toBe(true)
	})

	it.each(['', 'not-an-ip', '999.999.999.999', '192.168.1'])('rejects %j', (ip) => {
		expect(IpAddressSchema.safeParse(ip).success).toBe(false)
	})
})

describe('EmailSchema', () => {
	it('accepts what the database can store, and nothing longer', () => {
		expect(EmailSchema.safeParse(`a@${'b'.repeat(249)}.dev`).success).toBe(true)

		expect(EmailSchema.safeParse(`a@${'b'.repeat(250)}.dev`).success).toBe(false)
	})
})
