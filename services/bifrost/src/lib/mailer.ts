import { environment } from './env.ts'
import { logger } from './log.ts'

/** A plain-text email. */
export interface Email {
	to: string
	subject: string
	text: string
}

/**
 * Sends an email through Resend's HTTP API. Without an API key, it logs the email
 * instead, with its text only outside production, so local sign-ups can be
 * verified from the log.
 */
export async function sendEmail({ to, subject, text }: Email): Promise<void> {
	const { RESEND_API_KEY, EMAIL_FROM, NODE_ENV } = environment()

	if (!RESEND_API_KEY) {
		logger().warn(
			{ to, subject, text: NODE_ENV === 'production' ? undefined : text },
			'email not sent: RESEND_API_KEY is unset',
		)

		return
	}

	const res = await fetch('https://api.resend.com/emails', {
		method: 'POST',
		headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
		body: JSON.stringify({ from: EMAIL_FROM, to, subject, text }),
		signal: AbortSignal.timeout(10_000),
	})

	if (!res.ok) {
		throw new Error(`Resend answered ${res.status}: ${await res.text()}`)
	}
}
