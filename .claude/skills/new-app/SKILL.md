---
name: new-app
description: Steps to add an app to Ivory Image, from its data and API in Mimir to its frontend in Midgard and its go-live. Use when asked to add, create or set up a new app, to give an app a backend, or to deploy an app that already exists in Midgard.
---

# Add an app

An app is a folder in Mimir (its data and API) and a folder in Midgard (its frontend). Accounts, sign-in, photos and limits are shared, so don't build them again. Read the `mimir` entry of `.claude/docs/overview.md`, "Apps' data lives in Mimir" in `decisions.md`, and `midgard.md`.

An app that keeps nothing about a user, such as elections, needs no work in Asgard. Go to [Midgard](#2-midgard).

Settle these before any code, and ask only what the request leaves open:

- **Name:** one lowercase word. It becomes the folder, the path, the schema and the subdomain. Bifrost and Mimir already use `users`, `security`, `account`, `photos`, `health` and `docs`.
- **Data:** what it keeps for a user, how much of it, and whether two users ever see the same data.
- **Photos:** whether users upload any.

## 1. Asgard

One pull request. `services/mimir/src/apps/picks/` is the example with a document. None with tables is left: its migrations are in `services/mimir/migrations/vinyl/`, and its code is in the history of `services/mimir/src/apps/vinyl/`.

1. **Choose where the data goes.** A document (`lib/documents.ts`) fits small data that one user reads and saves whole. Add its name to `DocumentName`. Tables fit lists that grow long, or data that two users see.
2. **For tables, write the first migration:** `pnpm --filter mimir exec saga new create_schema --dir migrations/{app}`. It starts with `CREATE SCHEMA {app};`, and names each table with its schema. It needs no grants. A migration here can't depend on another app's tables.
3. **Write the folder** `src/apps/{app}/`: `schemas.ts`, the rules, `routes.ts`, and an `index.ts` that exports the `App`. Mimir serves its routes at `/api/{app}`, so their paths leave the app out: `/`, `/{id}`, `/folders`. Every write takes `requireRole('user')`. Import what apps share from `src/lib/`, and nothing from another app.
4. **Bound everything a user can store.** Limit each field, the count of each list, and the total: a document has its limit, but rows need one of their own. One user could otherwise run Mimir out of memory for every app.
5. **Keep rules with the data.** Any app's site can call any app's routes, so a rule that a user could want to get around belongs here and not in Midgard.
6. **Register it** in `src/apps/index.ts`, and add its name to `FORWARDED` in `services/bifrost/src/routes/mimir.ts`. `exportData` returns everything it keeps about a user. With tables, `deleteData` deletes all of it, and a test fails without it.
7. **Test it** in `src/apps/{app}/__tests__/`, after reading the `test-quality` skill. The role and verified email of each write are checked from the spec already.
8. **Run** `pnpm --filter mimir openapi`, and commit the spec.
9. **Document it:** a section in `midgard.md` with what its routes promise, its name in the `mimir` entry of `overview.md`, and in `decisions.md` only a choice that someone could want to reopen.

Nothing else outside the folder changes: no other part of Bifrost, no shared test, and not `.do/app.yaml` before the app goes live. If something does, it is probably in the wrong place.

## 2. Midgard

A pull request in charliebeckstrand/midgard, merged after Asgard's has deployed. Follow its CLAUDE.md.

1. Copy the setup of the newest app with the same sign-in. Vinyl (midgard #5707) needs an account, and numbers makes it optional. Take the next free port.
2. Outside the app's folder, add it to the lists that vinyl's pull request changed: the build hash in `.github/workflows/ci.yml`, `scope-enum` in `commitlint.config.mjs`, and the READMEs of the repository, `auth` and `shared`.
3. Run `pnpm --filter shared openapi` for the types of the new routes, and call them with `createMimirClient` from `shared/mimir`.

For local sign-in, add the app's `http://localhost:{port}` to `APP_ORIGINS` in Bifrost's `.env`.

## 3. Go live

Going live is Charlie's call. Ask before this part, and list the dashboard steps for Charlie, since only an account owner can do them.

1. **Dashboards, first:**
   - Google Cloud console: add `https://{app}.ivoryimage.dev/auth/oauth/google/callback` to the OAuth client. Google accepts only an exact match.
   - GitHub: add `https://{app}.ivoryimage.dev/auth/oauth/github/callback` to the OAuth app, unless its callback URL has wildcard matching on and covers it.
   - Cloudflare: add `{app}.ivoryimage.dev` to the hostnames of the Turnstile widget, unless `ivoryimage.dev` is already there. Sign-up needs it.
   - With photos, the Spaces bucket's CORS rule: the app's origin, as for places in `midgard.md`.
2. **Asgard:** add the origin to `APP_ORIGINS` in `.do/app.yaml`, and correct the apps and domains that `midgard.md` names. Each app keeps a session of its own, and a user has at most `MAX_SESSIONS_PER_USER`, so check that it still covers every app in three browsers.
3. **Midgard**, once that has deployed: in `.do/app.yaml` add the domain, its ingress rule and the service, as for numbers. Correct the app's README and the root one, which say that it does not deploy.
4. **Check it live:** sign in with a password and with each provider, save something, reload, and look for it in the account export.
