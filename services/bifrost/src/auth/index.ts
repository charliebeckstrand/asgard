export type { OAuthProvider } from '../lib/oauth-repository.js'
export { getActivity, recordActivity } from './activity.js'
export {
	addPassword,
	changePassword,
	confirmSession,
	removePassword,
	type SignInProof,
} from './confirm.js'
export {
	authenticateUser,
	checkTurnstile,
	KNOWN_DEVICE_TTL_SECONDS,
	registerUser,
	rememberDevice,
	turnstileSiteKey,
} from './credentials.js'
export {
	confirmEmailChange,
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
	deleteTotp,
	generateRecoveryCodes,
	type SecondFactorProof,
	secondFactorMethods,
	startTotpSetup,
	verifySession,
} from './mfa.js'
export {
	completeOAuth,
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
	deletePasskey,
	getPasskeys,
	registerPasskey,
	renamePasskey,
} from './passkeys.js'
export {
	createSession,
	findSession,
	SESSION_TTL_SECONDS,
} from './sessions.js'
