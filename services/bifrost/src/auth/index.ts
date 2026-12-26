export type { OAuthProvider } from '../lib/oauth-repository.js'
export { deleteOldActivity, getActivity, recordActivity } from './activity.js'
export {
	addPassword,
	changePassword,
	confirmSession,
	hasPassword,
	removePassword,
	type SignInProof,
} from './confirm.js'
export {
	authenticateUser,
	checkTurnstile,
	deleteExpiredDevices,
	deleteOldSignUps,
	deleteStaleFailedLogins,
	KNOWN_DEVICE_TTL_SECONDS,
	registerUser,
	rememberDevice,
	turnstileSiteKey,
} from './credentials.js'
export {
	confirmEmailChange,
	deleteExpiredEmailChanges,
	deleteExpiredEmailCodes,
	deleteExpiredEmailReversals,
	deleteExpiredEmailTokens,
	deleteOldSentEmails,
	requestPasswordReset,
	resetPassword,
	sendAccountDeletedEmail,
	sendAccountExistsEmail,
	sendEmailCode,
	sendSecurityNotice,
	sendVerificationEmail,
	startEmailChange,
	verifyEmail,
} from './email.js'
export { AuthError } from './errors.js'
export {
	checkMfaKey,
	confirmTotp,
	deleteStaleFailedSteps,
	deleteTotp,
	generateRecoveryCodes,
	type SecondFactorProof,
	secondFactorMethods,
	startTotpSetup,
	verifySession,
} from './mfa.js'
export {
	completeOAuth,
	deleteExpiredOAuthStates,
	enabledProviders,
	OAuthFailure,
	safeReturnTo,
	startOAuth,
	unlinkIdentity,
} from './oauth.js'
export {
	authenticatePasskey,
	createRegistrationOptions,
	createSecondFactorOptions,
	createSignInOptions,
	deleteExpiredChallenges,
	deletePasskey,
	getPasskeys,
	registerPasskey,
	renamePasskey,
} from './passkeys.js'
export {
	createSession,
	deleteExpiredSessions,
	findSession,
	SESSION_TTL_SECONDS,
} from './sessions.js'
