import { stubServiceEnv } from 'vali/env'

stubServiceEnv({ VIDAR_API_KEY: 'test-vidar-api-key-that-is-at-least-32-chars' })

import { sql } from 'saga'
import { dockerAvailable } from 'vali/containers'
import {
	createThreat,
	listThreats,
	purgeOldThreats,
	setThreatResolved,
} from '../../handlers/threats.js'
import { db } from '../../lib/db.js'
import { resetTables, startTestDb } from '../test-db.js'

const IP = '203.0.113.42'

const OTHER_IP = '203.0.113.7'

let stopDb: (() => Promise<void>) | undefined

/** Stores a threat from `ip`, made `minutesAgo` minutes ago, and returns its id. */
function insertThreat(ip: string, { minutesAgo = 0, resolved = false } = {}) {
	return db.val<string>(sql`
		INSERT INTO vdr_threats (threat_type, severity, ip, resolved, created_at)
		VALUES ('brute_force', 'medium', ${ip}, ${resolved}, now() - make_interval(mins => ${minutesAgo}::int))
		RETURNING id
	`)
}

describe.skipIf(!dockerAvailable)('threats (integration)', () => {
	beforeAll(async () => {
		stopDb = await startTestDb()
	}, 60_000)

	afterAll(async () => {
		await stopDb?.()
	})

	beforeEach(async () => {
		await resetTables()
	})

	it('stores a threat as open', async () => {
		const threat = await createThreat(db, {
			threat_type: 'brute_force',
			severity: 'medium',
			ip: IP,
			details: { rule_id: 'brute_force', count: 10 },
			action_taken: 'Banned for 1h',
		})

		expect(threat).toMatchObject({
			threat_type: 'brute_force',
			severity: 'medium',
			ip: IP,
			details: { rule_id: 'brute_force', count: 10 },
			action_taken: 'Banned for 1h',
			resolved: false,
		})

		expect((await listThreats()).data.map((row) => row.id)).toEqual([threat.id])
	})

	it('lists the newest threats first', async () => {
		const older = await insertThreat(IP, { minutesAgo: 10 })

		const newer = await insertThreat(IP)

		const list = await listThreats()

		expect(list.data.map((row) => row.id)).toEqual([newer, older])

		expect(list.total).toBe(2)
	})

	it('lists only the open or only the resolved threats', async () => {
		const open = await insertThreat(IP)

		const resolved = await insertThreat(IP, { resolved: true })

		expect((await listThreats({ resolved: false })).data.map((row) => row.id)).toEqual([open])

		expect((await listThreats({ resolved: true })).data.map((row) => row.id)).toEqual([resolved])
	})

	it('lists only the threats from one address', async () => {
		const mine = await insertThreat(IP)

		await insertThreat(OTHER_IP)

		expect((await listThreats({ ip: IP })).data.map((row) => row.id)).toEqual([mine])
	})

	it('resolves a threat and reopens it', async () => {
		const id = await insertThreat(IP)

		expect(await setThreatResolved(id, true)).toMatchObject({ id, resolved: true })

		expect(await setThreatResolved(id, false)).toMatchObject({ id, resolved: false })
	})

	it('answers null for a threat that does not exist', async () => {
		expect(await setThreatResolved('00000000-0000-4000-8000-000000000009', true)).toBeNull()
	})

	it('purges threats older than the retention', async () => {
		await insertThreat(IP, { minutesAgo: 31 * 24 * 60 })

		const kept = await insertThreat(IP)

		expect(await purgeOldThreats(30)).toBe(1)

		expect((await listThreats()).data.map((row) => row.id)).toEqual([kept])
	})
})
