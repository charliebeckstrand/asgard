import { stubServiceEnv } from 'vali/env'

stubServiceEnv({ VIDAR_API_KEY: 'test-vidar-api-key-that-is-at-least-32-chars' })

import { sql } from 'saga'
import { dockerAvailable } from 'vali/containers'
import { cleanExpiredBans, isIpBanned, listActiveBans, removeBan } from '../../handlers/bans.js'
import { db } from '../../lib/db.js'
import { resetTables, startTestDb } from '../test-db.js'

const IP = '203.0.113.42'

let stopDb: (() => Promise<void>) | undefined

async function insertBan(ip: string, expiresIn: string | null) {
	await db.exec(sql`
		INSERT INTO vdr_bans (ip, reason, created_by, expires_at)
		VALUES (${ip}, 'Test', 'vidar', ${expiresIn === null ? null : sql`now() + ${expiresIn}::interval`})
	`)
}

describe.skipIf(!dockerAvailable)('bans (integration)', () => {
	beforeAll(async () => {
		stopDb = await startTestDb()
	}, 60_000)

	afterAll(async () => {
		await stopDb?.()
	})

	beforeEach(async () => {
		await resetTables()
	})

	it('reads an active ban as banned', async () => {
		await insertBan(IP, '1 hour')

		expect(await isIpBanned(IP)).toMatchObject({ banned: true, reason: 'Test' })
	})

	it('reads a permanent ban as banned with no expiry', async () => {
		await insertBan(IP, null)

		expect(await isIpBanned(IP)).toEqual({ banned: true, reason: 'Test', expires_at: undefined })
	})

	it('reads an expired ban as not banned', async () => {
		await insertBan(IP, '-1 minute')

		expect(await isIpBanned(IP)).toEqual({ banned: false })
	})

	it('cleans only the expired bans', async () => {
		await insertBan(IP, '-1 minute')

		await insertBan('203.0.113.43', '1 hour')

		await insertBan('203.0.113.44', null)

		expect(await cleanExpiredBans()).toBe(1)

		expect(await isIpBanned('203.0.113.43')).toMatchObject({ banned: true })

		expect(await isIpBanned('203.0.113.44')).toMatchObject({ banned: true })
	})

	it('lifts a ban in force', async () => {
		await insertBan(IP, '1 hour')

		expect(await removeBan(IP)).toBe(true)

		expect(await isIpBanned(IP)).toEqual({ banned: false })
	})

	it('lists only the bans in force', async () => {
		await insertBan('203.0.113.42', '-1 minute')

		await insertBan('203.0.113.43', '1 hour')

		await insertBan('203.0.113.44', null)

		const list = await listActiveBans()

		expect(list.data.map((ban) => ban.ip).sort()).toEqual(['203.0.113.43', '203.0.113.44'])

		expect(list.total).toBe(2)
	})

	it('finds no ban to lift once it has expired', async () => {
		await insertBan(IP, '-1 minute')

		expect(await removeBan(IP)).toBe(false)
	})
})
