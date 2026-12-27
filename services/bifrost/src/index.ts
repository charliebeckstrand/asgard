import { startService } from 'grid/server'
import { configure as configureVidar } from 'vidar/client'
import { createBifrostApp } from './app.ts'
import { checkMfaKey } from './auth/index.ts'
import { db } from './lib/db.ts'
import { environment } from './lib/env.ts'
import { logger } from './lib/log.ts'
import {
	activityRepository,
	emailTokenRepository,
	mfaRepository,
	oauthRepository,
	passkeyRepository,
	sessionRepository,
	userRepository,
} from './lib/repositories.ts'

const env = environment()

const log = logger()

configureVidar({
	vidarUrl: env.VIDAR_URL,
	vidarApiKey: env.VIDAR_API_KEY,
	service: 'bifrost',
	logger: log,
})

// A key that can't read the stored secrets would break every authenticator app,
// so bifrost doesn't start. The health check then fails the deploy, and the old
// version keeps serving. When the database can't be reached, bifrost starts
// anyway, as it would without this check.
const mfaKeyProblem = await checkMfaKey().catch((err: unknown) => {
	log.error({ err }, 'could not check MFA_ENCRYPTION_KEY')

	return null
})

if (mfaKeyProblem) {
	log.fatal(mfaKeyProblem)

	process.exit(1)
}

/** How long wrong passwords and wrong second steps are remembered. */
const FAILED_TRY_TTL_SECONDS = 24 * 60 * 60

const ACTIVITY_RETENTION_DAYS = 90

startService({
	name: 'bifrost',
	fetch: createBifrostApp().fetch,
	port: env.PORT,
	docs: '/api/docs',
	logger: log,
	hourly: {
		'delete old sessions': sessionRepository.deleteExpiredSessions,
		'delete old challenges': passkeyRepository.deleteExpiredChallenges,
		'delete old OAuth states': oauthRepository.deleteExpiredStates,
		'delete old failed logins': () =>
			userRepository.deleteStaleFailedLogins(FAILED_TRY_TTL_SECONDS),
		'delete old known browsers': userRepository.deleteExpiredDevices,
		'delete old sign-up counts': userRepository.deleteOldSignUps,
		'delete old failed second steps': () =>
			mfaRepository.deleteStaleFailedSteps(FAILED_TRY_TTL_SECONDS),
		'delete old email links': emailTokenRepository.deleteExpiredTokens,
		'delete old email codes': emailTokenRepository.deleteExpiredCodes,
		'delete old email changes': emailTokenRepository.deleteExpiredEmailChanges,
		'delete old email change undo links': emailTokenRepository.deleteExpiredEmailReversals,
		'delete old email counts': emailTokenRepository.deleteOldSentEmails,
		'delete old activity': () => activityRepository.deleteOldActivity(ACTIVITY_RETENTION_DAYS),
	},
	onShutdown: () => db.close(),
})
