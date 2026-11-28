import { stubServiceEnv } from 'vali/env'

stubServiceEnv({ VIDAR_API_KEY: 'test-vidar-api-key-that-is-at-least-32-chars' })

import { sql } from 'saga'
import { dockerAvailable } from 'vali/containers'
import { ingestEvent, purgeOldEvents } from '../../handlers/events.js'
import { db } from '../../lib/db.js'
import { insertEvents, resetTables, startTestDb } from '../test-db.js'

const IP = '203.0.113.42'

let stopDb: (() => Promise<void>) | undefined

function countEvents() {
	return db.val<number>(sql`SELECT count(*)::int FROM vdr_security_events WHERE ip = ${IP}`)
}

describe.skipIf(!dockerAvailable)('events (integration)', () => {
	beforeAll(async () => {
		stopDb = await startTestDb()
	}, 60_000)

	afterAll(async () => {
		await stopDb?.()
	})

	beforeEach(async () => {
		await resetTables()
	})

	it('stores the event with the account its details name', async () => {
		const event = await ingestEvent({
			ip: IP,
			event_type: 'login_failed',
			details: { email: 'a@example.com' },
			service: 'bifrost',
		})

		expect(event).toMatchObject({
			ip: IP,
			event_type: 'login_failed',
			details: { email: 'a@example.com' },
			service: 'bifrost',
			account: 'a@example.com',
		})

		expect(await countEvents()).toBe(1)
	})

	it('evaluates the rules once the event is stored', async () => {
		await insertEvents(IP, 'login_failed', 9, { email: () => 'a@example.com' })

		await ingestEvent({
			ip: IP,
			event_type: 'login_failed',
			details: { email: 'a@example.com' },
			service: 'bifrost',
		})

		await vi.waitFor(async () => {
			expect(await db.val<string | null>(sql`SELECT rule_id FROM vdr_bans WHERE ip = ${IP}`)).toBe(
				'brute_force',
			)
		})
	})

	it('purges events older than the retention', async () => {
		await insertEvents(IP, 'login_failed', 2, { minutesAgo: 25 * 60 })

		await insertEvents(IP, 'login_failed', 1)

		expect(await purgeOldEvents(1)).toBe(2)

		expect(await countEvents()).toBe(1)
	})
})
