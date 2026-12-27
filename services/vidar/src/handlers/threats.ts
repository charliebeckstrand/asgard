import { type Queryable, sql } from 'saga'
import { type RuleSeverity, type Threat, type ThreatList, toList } from 'skuld'
import { db } from '../lib/db.js'

export async function createThreat(
	q: Queryable,
	threat: {
		threat_type: string
		severity: RuleSeverity
		ip: string
		details: Record<string, unknown>
		action_taken?: string
	},
): Promise<Threat> {
	return q.one<Threat>(
		sql`
			INSERT INTO vdr_threats (threat_type, severity, ip, details, action_taken)
			VALUES (${threat.threat_type}, ${threat.severity}, ${threat.ip}, ${sql.json(threat.details)}, ${threat.action_taken ?? null})
			RETURNING *
		`,
	)
}

/** The newest threats, optionally only resolved or only open ones. */
export async function listThreats(resolved?: boolean): Promise<ThreatList> {
	const filter = resolved === undefined ? sql`` : sql`WHERE resolved = ${resolved}`

	const rows = await db.many<Threat>(
		sql`
			SELECT *
			FROM vdr_threats ${filter}
			ORDER BY created_at DESC
			LIMIT 100
		`,
	)

	return toList(rows)
}

export async function setThreatResolved(id: string, resolved: boolean): Promise<Threat | null> {
	return db.first<Threat>(
		sql`
			UPDATE vdr_threats
			SET resolved = ${resolved}
			WHERE id = ${id}
			RETURNING *
		`,
	)
}

export async function purgeOldThreats(retentionDays: number): Promise<number> {
	return db.exec(sql`
		DELETE FROM vdr_threats
		WHERE created_at < now() - make_interval(days => ${retentionDays}::int)
	`)
}
