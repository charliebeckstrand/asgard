export type { OAuthProvider } from '../lib/oauth-repository.js'
export { turnstileSiteKey } from '../lib/turnstile.js'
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
	hasSecondFactor,
	type SecondFactorProof,
	startTotpSetup,
	verifySession,
} from './mfa.js'
export {
	completeOAuth,
	enabledProviders,
	OAUTH_STATE_TTL_SECONDS,
	OAuthFailure,
	safeReturnTo,
	startOAuth,
	unlinkIdentity,
} from './oauth.js'
export {
	authenticatePasskey,
	createAuthenticationOptions,
	createRegistrationOptions,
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
