import { serve } from '@hono/node-server'
import { setupLifecycle } from 'grid/server-lifecycle'
import { configure as configureVidar } from 'vidar/client'
import { createBifrostApp } from './app.js'
import { checkMfaKey } from './auth/index.js'
import { db } from './lib/db.js'
import { environment } from './lib/env.js'
import { logger } from './lib/log.js'
import {
	activityRepository,
	emailTokenRepository,
	mfaRepository,
	oauthRepository,
	passkeyRepository,
	sessionRepository,
	userRepository,
} from './lib/repositories.js'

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

const app = createBifrostApp()

const SWEEP_INTERVAL_MS = 3_600_000 // 1 hour

/** How long wrong passwords and wrong second steps are remembered. */
const FAILED_TRY_TTL_SECONDS = 24 * 60 * 60

const ACTIVITY_RETENTION_DAYS = 90

const sweeps = {
	sessions: sessionRepository.deleteExpiredSessions,
	challenges: passkeyRepository.deleteExpiredChallenges,
	'OAuth states': oauthRepository.deleteExpiredStates,
	'failed logins': () => userRepository.deleteStaleFailedLogins(FAILED_TRY_TTL_SECONDS),
	'known browsers': userRepository.deleteExpiredDevices,
	'sign-up counts': userRepository.deleteOldSignUps,
	'failed second steps': () => mfaRepository.deleteStaleFailedSteps(FAILED_TRY_TTL_SECONDS),
	'email links': emailTokenRepository.deleteExpiredTokens,
	'email codes': emailTokenRepository.deleteExpiredCodes,
	'email changes': emailTokenRepository.deleteExpiredEmailChanges,
	'email change undo links': emailTokenRepository.deleteExpiredEmailReversals,
	'email counts': emailTokenRepository.deleteOldSentEmails,
	activity: () => activityRepository.deleteOldActivity(ACTIVITY_RETENTION_DAYS),
}

/** Deletes what has expired, each table on its own, so one failure doesn't hide the others. */
function sweep() {
	for (const [name, run] of Object.entries(sweeps)) {
		run().catch((err: unknown) => {
			log.error({ err }, `failed to delete old ${name}`)
		})
	}
}

// Also on start, so deploys more often than hourly don't skip it.
sweep()

const sweepTimer = setInterval(sweep, SWEEP_INTERVAL_MS)

const server = serve(
	{
		fetch: app.fetch,
		port: env.PORT,
	},
	(info) => {
		log.info(
			{ port: info.port, docs: '/api/docs' },
			`bifrost listening on http://localhost:${info.port}`,
		)
	},
)

setupLifecycle({
	server,
	logger: log,
	onShutdown: async () => {
		clearInterval(sweepTimer)

		await db.close()
	},
})
