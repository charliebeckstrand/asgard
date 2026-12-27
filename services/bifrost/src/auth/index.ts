export type { OAuthProvider } from '../lib/oauth-repository.ts'
export { turnstileSiteKey } from '../lib/turnstile.ts'
export {
	addPassword,
	changePassword,
	confirmSession,
	removePassword,
	type SignInProof,
} from './confirm.ts'
export {
	authenticateUser,
	checkTurnstile,
	KNOWN_DEVICE_TTL_SECONDS,
	registerUser,
	rememberDevice,
} from './credentials.ts'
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
} from './email.ts'
export { AuthError } from './errors.ts'
export {
	checkMfaKey,
	confirmTotp,
	deleteTotp,
	generateRecoveryCodes,
	hasSecondFactor,
	type SecondFactorProof,
	startTotpSetup,
	verifySession,
} from './mfa.ts'
export {
	completeOAuth,
	enabledProviders,
	OAUTH_STATE_TTL_SECONDS,
	OAuthFailure,
	safeReturnTo,
	startOAuth,
	unlinkIdentity,
} from './oauth.ts'
export {
	authenticatePasskey,
	createAuthenticationOptions,
	createRegistrationOptions,
	deletePasskey,
	getPasskeys,
	registerPasskey,
	renamePasskey,
} from './passkeys.ts'
export {
	createSession,
	findSession,
	SESSION_TTL_SECONDS,
} from './sessions.ts'
