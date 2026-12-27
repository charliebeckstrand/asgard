#!/usr/bin/env node
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { createMigration, MigrationError, migrate, migrationStatus } from '../migrations.ts'

const usage = `Usage: saga <command> [options]

Commands:
  migrate       Apply pending migrations
  status        List migrations and whether each is applied
  new <name>    Create the next numbered migration

Options:
  --dir <path>        Migrations directory (default: ./migrations)
  --env-file <path>   Load environment variables from a file first
  --help              Show this help

migrate and status connect with DATABASE_URL, and verify the server with
DATABASE_CA_CERT when it is set. Production requires DATABASE_CA_CERT.`

function connection() {
	const url = process.env.DATABASE_URL

	if (!url) {
		throw new MigrationError('DATABASE_URL is not set')
	}

	const ca = process.env.DATABASE_CA_CERT || undefined

	// Without a CA, TLS trusts any certificate, so production never runs without one.
	if (!ca && process.env.NODE_ENV === 'production') {
		throw new MigrationError('DATABASE_CA_CERT is required in production')
	}

	return { url, ca }
}

async function run(): Promise<void> {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			dir: { type: 'string', default: 'migrations' },
			'env-file': { type: 'string' },
			help: { type: 'boolean' },
		},
	})

	if (values.help) {
		console.log(usage)

		return
	}

	const [command, ...words] = positionals

	const dir = resolve(values.dir)

	if (values['env-file']) {
		process.loadEnvFile(values['env-file'])
	}

	switch (command) {
		case 'migrate': {
			const applied = await migrate(connection(), dir)

			for (const file of applied) console.log(`applied ${file}`)

			if (applied.length === 0) console.log('no pending migrations')

			return
		}

		case 'status': {
			for (const { name, state } of await migrationStatus(connection(), dir)) {
				console.log(`${state.padEnd(8)} ${name}`)
			}

			return
		}

		case 'new': {
			console.log(`created ${await createMigration(dir, words.join(' '))}`)

			return
		}

		default: {
			console.error(usage)

			process.exitCode = 1
		}
	}
}

try {
	await run()
} catch (err) {
	console.error(err instanceof Error ? err.message : err)

	process.exitCode = 1
}
