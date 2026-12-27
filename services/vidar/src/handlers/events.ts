import { sql } from 'saga'
import { db } from '../lib/db.ts'
import { logger } from '../lib/log.ts'
import type { IngestEvent } from '../lib/schemas.ts'
import { evaluateRules } from './rules.ts'

export async function ingestEvent(event: IngestEvent): Promise<void> {
	await db.exec(sql`
		INSERT INTO vdr_security_events (ip, event_type, details, service)
		VALUES (${event.ip}, ${event.event_type}, ${sql.json(event.details)}, ${event.service})
	`)

	// Evaluate rules asynchronously — don't block the response
	evaluateRules(event.ip, event.event_type).catch((err) => {
		logger().error({ err, ip: event.ip }, 'rule evaluation failed')
	})
}

/** Events far outside every rule window only grow the table. */
export async function purgeOldEvents(retentionDays: number): Promise<number> {
	return db.exec(sql`
		DELETE FROM vdr_security_events
		WHERE created_at < now() - make_interval(days => ${retentionDays}::int)
	`)
}
