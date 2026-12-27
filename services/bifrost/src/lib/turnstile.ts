import { environment } from './env.js'
import { logger } from './log.js'

/**
 * The key that the sign-up page shows Cloudflare Turnstile with. Null without
 * both of its keys, which turns the check off and lets every sign-up through.
 */
export function turnstileSiteKey(): string | null {
	const { TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY } = environment()

	return TURNSTILE_SITE_KEY && TURNSTILE_SECRET_KEY ? TURNSTILE_SITE_KEY : null
}

/**
 * Asks Cloudflare whether a Turnstile token from the sign-up page is real,
 * unused, and solved on one of the apps. When Cloudflare can't answer, the token
 * fails, so an outage stops sign-ups instead of letting scripts through.
 */
export async function verifyTurnstile(token: string, ip?: string): Promise<boolean> {
	const { TURNSTILE_SECRET_KEY, APP_ORIGINS } = environment()

	try {
		const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ secret: TURNSTILE_SECRET_KEY, response: token, remoteip: ip }),
			signal: AbortSignal.timeout(5_000),
		})

		if (!res.ok) throw new Error(`Turnstile answered ${res.status}`)

		const { success, hostname } = (await res.json()) as { success: boolean; hostname?: string }

		// A token solved on another site that uses the same key doesn't count.
		return success && APP_ORIGINS.some((origin) => new URL(origin).hostname === hostname)
	} catch (err) {
		logger().error({ err }, 'Turnstile check failed')

		return false
	}
}
