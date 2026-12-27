const { env, log } = vi.hoisted(() => ({
	env: {} as { RESEND_API_KEY?: string; EMAIL_FROM: string; NODE_ENV: string },
	log: { warn: vi.fn() },
}))

vi.mock('../env.ts', () => ({ environment: () => env }))

vi.mock('../log.ts', () => ({ logger: () => log }))

import { sendEmail } from '../mailer.ts'

const email = { to: 'alice@example.com', subject: 'Verify your email', text: 'https://link' }

function answer(body: string, status = 200) {
	const fetchMock = vi.fn().mockResolvedValue(new Response(body, { status }))

	vi.stubGlobal('fetch', fetchMock)

	return fetchMock
}

beforeEach(() => {
	vi.clearAllMocks()

	env.RESEND_API_KEY = 're_key'

	env.EMAIL_FROM = 'App <no-reply@example.com>'

	env.NODE_ENV = 'production'
})

afterEach(() => {
	vi.unstubAllGlobals()
})

describe('sendEmail', () => {
	it('sends the email through Resend', async () => {
		const fetchMock = answer('{}')

		await sendEmail(email)

		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]

		expect(url).toBe('https://api.resend.com/emails')

		expect(init.headers).toMatchObject({ Authorization: 'Bearer re_key' })

		expect(JSON.parse(init.body as string)).toEqual({
			from: 'App <no-reply@example.com>',
			...email,
		})
	})

	it('throws when Resend refuses the email', async () => {
		answer('bad', 422)

		await expect(sendEmail(email)).rejects.toThrow('Resend answered 422: bad')
	})

	it.each([
		['with its text in development', 'development', 'https://link'],
		['without its text in production', 'production', undefined],
	])('logs the email %s when there is no API key', async (_, nodeEnv, text) => {
		const fetchMock = answer('{}')

		env.RESEND_API_KEY = undefined

		env.NODE_ENV = nodeEnv

		await sendEmail(email)

		expect(fetchMock).not.toHaveBeenCalled()

		expect(log.warn.mock.calls[0]?.[0]).toEqual({ to: email.to, subject: email.subject, text })
	})
})
