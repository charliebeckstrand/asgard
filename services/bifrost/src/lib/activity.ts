import { getIpAddress } from 'grid/middleware'
import type { Context } from 'hono'
import { sendSecurityNotice } from '../auth/index.js'
import { appOrigin } from './app-origin.js'
import { logger } from './log.js'
import { activityRepository } from './repositories.js'
import type { Activity, ActivityAction } from './schemas.js'

const RECENT_ACTIVITY_LIMIT = 50

/** The user's latest activity, newest first. */
export function getRecentActivity(userId: string): Promise<Activity[]> {
	return activityRepository.listActivity(userId, RECENT_ACTIVITY_LIMIT)
}

/**
 * Records that `action` happened to the account of `userId`, with the request's
 * IP. The user did it, unless `actorId` names someone else. The action already
 * happened, so a failure to record it is logged and never fails the request.
 */
export async function record(
	c: Context,
	userId: string,
	action: ActivityAction,
	{ actorId = userId, detail }: { actorId?: string; detail?: string } = {},
): Promise<void> {
	try {
		await activityRepository.record({ userId, actorId, action, detail, ip: getIpAddress(c) })
	} catch (err) {
		logger().error({ err, action }, 'failed to record activity')
	}
}

/**
 * Records a change the user made to how they sign in, and emails them `notice`,
 * such as "A passkey was added to your account", so a change they did not make
 * never goes unseen. The email goes in the background, so a mail outage never
 * fails the change itself.
 */
export async function recordChange(
	c: Context,
	userId: string,
	action: ActivityAction,
	notice: string,
	detail?: string,
): Promise<void> {
	await record(c, userId, action, { detail })

	sendSecurityNotice(userId, notice, appOrigin(c)).catch((err: unknown) => {
		logger().error({ err }, 'failed to send a security notice')
	})
}
