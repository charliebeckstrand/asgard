# Overview

Asgard is the backend for Ivory Image: Hono services in one pnpm and Turborepo workspace. Node 26 (`.nvmrc`, and the Dockerfile's base image), TypeScript 7 (which Node runs as it is, with no build), ESM, Vitest, Biome, Knip. The frontend is [midgard](midgard.md).

## Layout

Shared packages in `packages/` never import from `services/`.

- `skuld`: the Zod schemas more than one package or service uses. A schema only one service uses lives in its `src/lib/schemas.ts`.
- `grid`: the service kit. `createApp` (the OpenAPI spec at `<basePath>/openapi.json`, and Swagger UI at `<basePath>/docs` outside production), `serviceLogger` (pino), error handling, request logging, the health route, `createEnvironment` (with the port and the database settings that every service has) and `requiredInProduction`, the manifest-driven env sync, `startService` (the server, its hourly tasks and a clean shutdown), `safeEqual`, and the `clientIp` and `rateLimit` middleware (per network, an IPv4 address or an IPv6 /64, or per any key; at most 50,000 keys a limiter).
- `saga`: Postgres. `createDb`, the `sql` template, file migrations (a folder among them has numbers of its own, and applies after the files outside one) and the `saga` CLI (`migrate`, `status`, `new <name>`), and the `bootstrap` script for local roles and databases.
- `vali`: test helpers. See the `test-quality` skill.

Services in `services/`. Each has `manifest.json`, `migrations/`, `src/index.ts` (starts the server), `src/app.ts` (builds the routes) and `src/lib/{db,env,log}.ts`.

- `bifrost` (port 4000, `/api`, public at auth.ivoryimage.dev): accounts and sign-in. Passwords, passkeys, authenticator apps, GitHub and Google OAuth, email verification, password reset and second-step codes through Resend, sessions, roles, and the admin-only `/api/security` routes that read Vidar. `src/auth/` holds the sign-in rules and imports the repositories from `src/lib/repositories.ts`; routes read and write plain rows through the repositories directly.
- `mimir` (port 4002, `/api`, private): apps' data. Each app is a folder, `src/apps/{app}/`, with its routes, rules, schemas and tests, and its `index.ts` exports an `App` (`src/apps/app.ts`) that `src/apps/index.ts` lists. Mimir exports and deletes from that list, and serves each app at `/api/{app}/*`. An app imports what it shares from `src/lib/`, and nothing from another app. Today they are `places` (places and trips), `picks` (NFL picks) and `numbers` (results), which each keep JSON documents, one per user and name (`src/lib/documents.ts`), and `vinyl` (records, folders and snapshots), which keeps a row each. An app with tables keeps them in a Postgres schema of its name (`vinyl.records`), with its migrations in `migrations/{app}/`, whose first one creates the schema. A migration outside those folders applies before them, so it can't name an app's tables. Photos live in a DigitalOcean Spaces bucket (`src/lib/storage.ts`), and documents keep their keys. Uploads land under `uploads/` and a save copies the ones it keeps to `users/`, with a view beside each one, which the apps show and which is resized to at most 2048 px after the save answers. Places and trips change together under one lock (`apps/places/travel.ts`), which also deletes the photos a write leaves unused. `src/lib/photos.ts` keeps, checks and deletes the photos of every write, places' and vinyl's. Behind an API key. Bifrost checks the session and forwards the paths of each app that it lists (`routes/mimir.ts`), and `/api/photos/*`, unchanged with the user (id, roles, verified) in `x-mimir-user`; Mimir declares each route's role and limits each user's requests. The one path of an app that needs no session is `/api/vinyl/collections/*`, which Bifrost limits by address and forwards with no user. Bifrost itself calls Mimir's `/api/account` to export or delete all of a user's data. A new app is a folder here, not a new service, and its name in Bifrost's list. The `new-app` skill has the steps, in both repos. A document changes shape without a migration: its handler reads every shape already stored, and the next write stores the new one. A reader of an old shape goes once a query of the documents shows none is left.
- `vidar` (port 4001, `/vidar`, private): security events, threat rules and IP bans, behind an API key. Bifrost uses `vidar/client`: `banCheck`, `reportEvent`, and the admin reads and changes of threats and bans, which answer 503 when Vidar is down. Bifrost is its only caller, and Vidar has only the routes it calls. Bifrost names an email to Vidar by its SHA-256 (`emailDigest`), so the security log tells accounts apart without keeping addresses.

## Commands

- `pnpm install --frozen-lockfile`
- `pnpm lint`, `pnpm lint:fix`, `pnpm typecheck`, `pnpm test`, `pnpm knip`. CI runs Lint (`turbo run lint`, then `pnpm knip`), Typecheck and Test (`turbo run test:coverage`, then the Codecov upload) as parallel jobs, which share their setup through `.github/actions/setup` and each keep their own turbo cache. A gate job, `ci-ok` (shown as `CI / ci-ok`), passes only when all three do. On pull requests CI also builds each service's Docker image.
- One package at a time: `pnpm --filter <package> test`, `typecheck` or `lint`.
- lefthook (installed by `pnpm install`) runs Biome with `--write` on staged files before each commit, and rejects a commit subject that isn't `type(scope): summary`.
- `pnpm dev` starts Postgres in Docker, creates the local roles and databases, applies migrations, and runs every service through `hlidskjalf`.
- `pnpm --filter <service> db:migrate` and `db:status` run against the service's `.env`. `pnpm --filter <service> exec saga new <name>` adds a migration, and with `--dir migrations/<app>` one of an app in Mimir.
- `pnpm --filter bifrost openapi` and `pnpm --filter mimir openapi` rewrite each service's `openapi.json`, through a test. A test fails when a spec and its routes differ.

## Environment

Each service's `.env` is generated from its `manifest.json` and the secrets cache (`.secrets.json`, git-ignored). Change the manifest, never the `.env`. `pnpm env:init` writes the files, `pnpm env:rotate` makes every secret again, and `pnpm env:rotate MFA_ENCRYPTION_KEY` only the ones named. `pnpm dev` and `pnpm db:migrate` run `env:init` once, for every service together, since the services share secrets. A new variable goes in both `manifest.json` and `src/lib/env.ts`.

## Deploy

A push to `main` runs CI, then applies `.do/app.yaml` to the `asgard` app on DigitalOcean App Platform. The spec's comments explain each part. In short: bifrost, vidar and mimir run from the one Dockerfile (`SERVICE` build arg); a `PRE_DEPLOY` job per service runs `saga migrate` as the admin user; each service connects as its own user, which can read and write rows but not change the schema; logs go to Better Stack.

Migrations run before the new code goes live, while the old code still serves, and a rollback doesn't undo them. So every migration must work with the code already running: drop or rename a column one deploy after the code stops using it. A migration that can't lock a table within five seconds fails, which stops the deploy: deploy again, or give that file its own `SET LOCAL lock_timeout`. In the `places` database, Mimir's migration 0003 gives `places` the rows of each table that the admin user creates, because Midgard made that database and its first table, and so no default grant was in place. 0010 does the same for each app's schema, so an app's migrations need no grants.

Renovate's minor and patch updates of development tools and Node (`renovate.json`) merge themselves once CI passes, so they deploy like any other push. Those of runtime dependencies wait for a review.

## Cloud sessions

- The SessionStart hook installs the Node in `.nvmrc` and the pinned pnpm. It runs only when the session's project directory is the repo; otherwise the container's older Node stays, and pnpm warns about the engine.
- When turbo fails with "Exec format error" spawning tasks, run each task with `pnpm -r run <task>`, or the per-package loop above.
- Docker is installed but not running, so `*.integration.test.ts` skip. A skip is not a pass: start it with `(nohup dockerd >/tmp/dockerd.log 2>&1 &)` and run them, or leave them to CI, where they fail rather than skip when Docker doesn't answer.
- When `dockerd` won't start, get a real Postgres without it: `npm i @embedded-postgres/linux-x64` in a scratch directory gives PG 18 binaries. Run `initdb` and `pg_ctl` as `nobody` (root is refused).
- auth.ivoryimage.dev and docs.digitalocean.com are blocked. For App Platform spec values, read `apps.gen.go` in the digitalocean/godo repo.
- pnpm refuses packages published less than a day ago. When a fresh release fails to install, pin the one before it.

## Conventions

Beyond Biome's formatting and recommended rules:

- A blank line between most statements, in source and tests.
- Relative imports end in `.ts`, since Node loads the file that the path names. Biome's `useImportExtensions` checks it, because the typecheck and the tests would also take a `.js`. Type-only imports use `import type`. Syntax that Node can't strip, such as an `enum` or a constructor parameter property, fails the typecheck.
- Routes chain `.route()` so the app's type carries them.
- Commit subjects are `type(scope): summary`, in the imperative.
- When Knip flags an export used only in its own file, drop the `export`. Don't add an ignore.
- Knip's one ignore is `pino-pretty` in grid: `createLogger` names it as the transport for pretty development logs, so no import shows it is used.
