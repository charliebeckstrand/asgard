import { createEnvironment, requiredInProduction } from 'grid/environment'
import { z } from 'zod'

// grid's createEnvironment drops empty values, so an empty variable is unset here.
const optionalValue = z.string().optional()

const databaseCaCert = z.string().min(1, 'DATABASE_CA_CERT is required in production')

const mimirUrl = z.string().min(1, 'MIMIR_URL is required in production')

const mimirApiKey = z.string().min(32, 'MIMIR_API_KEY must be at least 32 characters')

const clientIpSecret = z.string().min(32, 'CLIENT_IP_SECRET must be at least 32 characters')

const appSigningKey = z.string().min(32, 'APP_SIGNING_KEY must be at least 32 characters')

/** Required in production, so a lost secret fails the deploy instead of turning a check off. */
const productionValue = (name: string) =>
	requiredInProduction(z.string().min(1, `${name} is required in production`))

export const environment = createEnvironment({
	DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
	// PEM of the database server's CA. Unset encrypts without verifying the server,
	// so production requires it: a lost binding fails the deploy instead of letting
	// anyone on the path pose as the database.
	DATABASE_CA_CERT: requiredInProduction(databaseCaCert),
	// Unset disables Vidar; login and register keep their local rate limits.
	VIDAR_URL: z.string().optional(),
	VIDAR_API_KEY: z.string().optional(),
	// Mimir keeps the apps' data. Unset answers 503 on those routes, so production
	// requires it: a lost setting fails the deploy instead of every app's data.
	MIMIR_URL: requiredInProduction(mimirUrl),
	MIMIR_API_KEY: requiredInProduction(mimirApiKey),
	// Shared with Midgard, whose proxy sends the browser address in `x-client-ip`.
	// Required in production, so a lost secret fails the deploy instead of putting
	// every browser in one rate-limit bucket.
	CLIENT_IP_SECRET: requiredInProduction(clientIpSecret),
	// Shared with Midgard, which signs each request that it sends here with it
	// (`x-app-signature`). Required in production, because there bifrost refuses
	// a request that no app signed.
	APP_SIGNING_KEY: requiredInProduction(appSigningKey),
	// The domain passkeys belong to. Every app origin must be on it or a subdomain of it.
	PASSKEY_DOMAIN: z.string().default('localhost'),
	// Encrypts authenticator-app secrets. Unset turns authenticator apps off. Bifrost
	// won't start with a key that can't read the secrets already stored.
	MFA_ENCRYPTION_KEY: z
		.string()
		.min(32, 'MFA_ENCRYPTION_KEY must be at least 32 characters when set')
		.optional(),
	// OAuth clients for signing in with GitHub and Google. A provider without both
	// values is off.
	OAUTH_GITHUB_CLIENT_ID: optionalValue,
	OAUTH_GITHUB_CLIENT_SECRET: optionalValue,
	OAUTH_GOOGLE_CLIENT_ID: optionalValue,
	OAUTH_GOOGLE_CLIENT_SECRET: optionalValue,
	// Sends email, such as verification and password reset links, through Resend.
	// Unset logs each email instead, so production requires it: without it no one
	// could reset a password or hear that their sign-in changed.
	RESEND_API_KEY: productionValue('RESEND_API_KEY'),
	// Cloudflare Turnstile on sign-up, so scripts can't make accounts or spend the
	// day's emails. Without both values, sign-up has no check, so production
	// requires both.
	TURNSTILE_SITE_KEY: productionValue('TURNSTILE_SITE_KEY'),
	TURNSTILE_SECRET_KEY: productionValue('TURNSTILE_SECRET_KEY'),
	// The sender of every email. Its domain must be verified in Resend.
	EMAIL_FROM: z.string().default('Bifrost <no-reply@localhost>'),
	// Comma-separated origins of the apps that use Bifrost. They set CORS, CSRF,
	// passkey origins and where redirects and emailed links may point.
	APP_ORIGINS: z
		.string()
		.default('http://localhost:3000')
		.transform((v) => v.split(',').map((origin) => origin.trim()))
		.pipe(z.array(z.url())),
})
