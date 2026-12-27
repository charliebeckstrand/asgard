import { sql } from 'saga'
import { dockerAvailable } from 'vali/containers'
import { evaluateRules } from '../../handlers/rules.js'
import { db } from '../../lib/db.js'
import { insertEvents, setupTestDb } from '../test-db.js'

const IP = '203.0.113.42'

setupTestDb()

async function threats() {
	return db.many<{ threat_type: string; action_taken: string | null }>(
		sql`SELECT threat_type, action_taken FROM vdr_threats WHERE ip = ${IP} ORDER BY threat_type`,
	)
}

async function ban() {
	return db.first<{ rule_id: string | null; minutes_left: number | null }>(sql`
		SELECT rule_id, round(extract(epoch FROM expires_at - now()) / 60)::int AS minutes_left
		FROM vdr_bans
		WHERE ip = ${IP}
	`)
}

describe.skipIf(!dockerAvailable)('evaluateRules (integration)', () => {
	describe('brute_force', () => {
		it('bans for an hour at ten failed sign-ins', async () => {
			await insertEvents(IP, 'login_failed', 10, { email: () => 'a@example.com' })

			await evaluateRules(IP, 'login_failed')

			expect(await threats()).toEqual([
				{ threat_type: 'brute_force', action_taken: 'Banned for 1h' },
			])

			expect(await ban()).toEqual({ rule_id: 'brute_force', minutes_left: 60 })
		})

		it('does nothing below the threshold', async () => {
			await insertEvents(IP, 'login_failed', 9)

			await evaluateRules(IP, 'login_failed')

			expect(await threats()).toEqual([])

			expect(await ban()).toBeNull()
		})

		it('ignores events outside its window', async () => {
			await insertEvents(IP, 'login_failed', 10, { minutesAgo: 20 })

			await evaluateRules(IP, 'login_failed')

			expect(await threats()).toEqual([])
		})

		it('does not count a burst again once it has made a threat', async () => {
			await insertEvents(IP, 'login_failed', 10)

			await evaluateRules(IP, 'login_failed')

			await evaluateRules(IP, 'login_failed')

			expect(await threats()).toHaveLength(1)
		})

		it('makes one threat when two events evaluate at once', async () => {
			await insertEvents(IP, 'login_failed', 10)

			await Promise.all([evaluateRules(IP, 'login_failed'), evaluateRules(IP, 'login_failed')])

			expect(await threats()).toHaveLength(1)
		})

		it('makes one threat of a burst that lands while an evaluation waits its turn', async () => {
			const waiting = () =>
				db.val<number>(
					sql`SELECT count(*)::int FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`,
				)

			await insertEvents(IP, 'login_failed', 5)

			const evaluations: Promise<void>[] = []

			await db.tx(async (tx) => {
				await tx.exec(sql`SELECT pg_advisory_xact_lock(hashtext(${IP}))`)

				evaluations.push(evaluateRules(IP, 'login_failed'))

				await vi.waitFor(async () => expect(await waiting()).toBe(1))

				await insertEvents(IP, 'login_failed', 10)

				evaluations.push(evaluateRules(IP, 'login_failed'))

				await vi.waitFor(async () => expect(await waiting()).toBe(2))
			})

			await Promise.all(evaluations)

			expect(await threats()).toHaveLength(1)
		})
	})

	describe('rate_limit_abuse', () => {
		it('bans for two hours at twenty limited requests', async () => {
			await insertEvents(IP, 'rate_limited', 20)

			await evaluateRules(IP, 'rate_limited')

			expect(await threats()).toEqual([
				{ threat_type: 'rate_limit_abuse', action_taken: 'Banned for 2h' },
			])

			expect(await ban()).toEqual({ rule_id: 'rate_limit_abuse', minutes_left: 120 })
		})
	})

	it('does nothing for an event type that no rule watches', async () => {
		await insertEvents(IP, 'unknown_event_type', 20)

		await evaluateRules(IP, 'unknown_event_type')

		expect(await threats()).toEqual([])
	})

	describe('credential_stuffing', () => {
		it('bans for a day at the tenth failure across eight accounts', async () => {
			// Evaluated after each event, as they come from bifrost.
			for (let n = 0; n < 10; n++) {
				await insertEvents(IP, 'login_failed', 1, { email: () => `user${n % 8}@example.com` })

				await evaluateRules(IP, 'login_failed')
			}

			expect((await threats()).map((t) => t.threat_type)).toEqual([
				'brute_force',
				'credential_stuffing',
			])

			expect(await ban()).toEqual({ rule_id: 'credential_stuffing', minutes_left: 1440 })
		})

		it('does not count events that name no account', async () => {
			await insertEvents(IP, 'login_failed', 10, {
				email: (n) => (n < 7 ? `user${n}@example.com` : undefined),
			})

			await evaluateRules(IP, 'login_failed')

			expect((await threats()).map((t) => t.threat_type)).toEqual(['brute_force'])
		})
	})

	describe('existing bans', () => {
		it('keeps a permanent ban', async () => {
			await db.exec(sql`
				INSERT INTO vdr_bans (ip, reason, created_by) VALUES (${IP}, 'Permanent', 'manual')
			`)

			await insertEvents(IP, 'login_failed', 10)

			await evaluateRules(IP, 'login_failed')

			expect(await threats()).toEqual([
				{ threat_type: 'brute_force', action_taken: 'Already banned for longer' },
			])

			expect(await ban()).toEqual({ rule_id: null, minutes_left: null })
		})

		it('extends a shorter ban', async () => {
			await db.exec(sql`
				INSERT INTO vdr_bans (ip, reason, created_by, expires_at)
				VALUES (${IP}, 'Short', 'vidar', now() + interval '5 minutes')
			`)

			await insertEvents(IP, 'login_failed', 10)

			await evaluateRules(IP, 'login_failed')

			expect(await ban()).toEqual({ rule_id: 'brute_force', minutes_left: 60 })
		})
	})
})
