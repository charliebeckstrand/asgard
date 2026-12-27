import { demote, promote, resetSecondFactors } from './lib/admins.ts'
import { db } from './lib/db.ts'

// Operator commands, run where DATABASE_URL is set:
//   node src/cli.ts promote <email>
//   node src/cli.ts demote <email>
//   node src/cli.ts reset-mfa <email>

const messages = {
	promoted: 'is now an admin. They sign in with two steps.',
	demoted: 'is no longer an admin.',
	reset:
		'has no passkeys, authenticator app, email codes or recovery codes now and is signed out. An admin signs in with an emailed code.',
	not_found: 'has no account.',
	unverified: 'has not verified their email. They must verify it before they can be an admin.',
} as const

const [command, email] = process.argv.slice(2)

const run = { promote, demote, 'reset-mfa': resetSecondFactors }[command ?? '']

if (!run || !email) {
	console.error('Usage: node src/cli.ts <promote|demote|reset-mfa> <email>')

	process.exit(1)
}

const result = await run(db, email)

console.log(`${email} ${messages[result]}`)

await db.close()

process.exit(result === 'promoted' || result === 'demoted' || result === 'reset' ? 0 : 1)
