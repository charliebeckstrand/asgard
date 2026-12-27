# Midgard

[charliebeckstrand/midgard](https://github.com/charliebeckstrand/midgard) is the frontend: Next.js apps (admin, places, picks, elections, numbers), the docs app of `ui`, and the `auth`, `shared` and `ui` packages. It is deployed as one App Platform app, `midgard`, serving places., elections., numbers. and ui.ivoryimage.dev. The picks and admin apps do not deploy: midgard's `.do/app.yaml` has no component for them. So `APP_ORIGINS` leaves each out until it deploys: each origin there is trusted for CSRF, passkeys and emailed links. The elections app is public and reads civicAPI from its own server, so it never calls bifrost and needs no entry in `APP_ORIGINS`. Bifrost serves auth.ivoryimage.dev.

This file is the one record of how the two repos fit together. Midgard links here instead of keeping its own copy. Change it in the same pull request as the change to the contract.

## Requests

- Midgard's servers proxy `/auth/*` and `/api/*` to `BIFROST_URL` (https://auth.ivoryimage.dev in production, http://localhost:4000 elsewhere). Midgard needs `BIFROST_URL` at build time and at run time.
- A request body can be at most 256 KB. The answers that every service gives in the same way have these codes: 400 `invalid_request` for a request that fails validation (`error` is `Validation Error`, and the message names the field), 404 `route_not_found`, 413 `body_too_large`, and 429 `too_many_requests` for a rate limit, with `Retry-After`.
- Bifrost forwards `/api/places/*`, `/api/visits/*`, `/api/trips/*`, `/api/photos/*`, `/api/predictions/*` and `/api/games/*` to Mimir, which keeps the places app's data, the picks app's NFL picks and the numbers app's results. Neither app has a database of its own for them; each turns on `gatewayApi` so those paths reach bifrost. Mimir doesn't read the NFL schedule, so the picks app checks which games can still take a pick before it saves. A pick is the picked team and the point spread of that team when the pick was saved, or `null` when no line was out yet. The picks app sets the line from the scoreboard when it saves. Mimir sends `cache-control: private, no-store` on all of them.
- Bifrost emails each link on the origin of the app that asked for it: `/verify-email?token=…` and `/reset-password?token=…`. Each Midgard app with sign-in serves both paths, takes `token` out of the address before the page hydrates (`shared/link-secrets`), and sends it only in the body of the confirm call. A new secret param of a link goes in that list too. `POST /auth/reset-password/confirm` also takes `remove_sign_ins: true`, which removes every passkey, authenticator app, recovery code and connected account. The reset page doesn't offer it, by choice (decisions.md).
- Each Midgard app with sign-in serves the user's account page at `/account`, from `shared/account`. A connect of a GitHub or Google account that is refused, or canceled at the provider, goes back to that path with `?error=<code>`. One whose session ended goes to `/login`.
- Each app keeps its own `__Host-session` cookie, since `__Host-` cookies have no Domain. Bifrost's `APP_ORIGINS` lists the apps allowed to call it.
- Midgard reads `GET /auth/oauth/providers` and `GET /auth/register/options` with no cookies and caches each answer for hours, so the sign-in and register pages can prerender. Both routes must answer the same to every caller, so they are the only `/auth/*` answers without `cache-control: private, no-store`. Every other answer of `/auth/*`, `/api/users/*` and `/api/security/*` has it.
- Every 4xx of bifrost's own routes has a `code` to match on, beside `message`. A request without a session answers 401 with `not_authenticated`, a missing role 403 with `role_required`, a request that no app signed 403 with `app_signature_required` (see [Client address and app signature](#client-address-and-app-signature)), a sign-in, sign-up or emailed link from an address that Vidar banned 403 with `address_banned`, and a request through a host not in `APP_ORIGINS` 400 with `unknown_origin`, sign-up included: `POST /auth/register` makes no account then.

## Places

- A place's `url` is the website as the user typed it, so it can lack a scheme (`katzs.com`). A link to it must add `https://` then, or the browser reads it as a path of the app. Don't add a scheme to what the user typed (Charlie, 2026-12-26). The form and Mimir's `isWebAddress` accept the same addresses.

## Trips

- `GET /api/trips` lists the user's trips, newest `startsOn` first. `POST /api/trips` takes a `NewTrip`, a trip with optional `stops`, and answers `{ trip, places }`: the trip and the places its stops added or changed. A stop is a visit to a stored place (`{ placeId, visit }`; a visit with the `id` of one of that place's visits replaces it) or a new place with one visit (`{ place }`). Mimir sets `tripId` on each stop's visit, all in one change. `PUT /api/trips/{id}` takes a `TripDraft` and keeps the trip's visits. `PUT /api/trips/{id}/order` takes `{ visitIds }`, at most 1,000, and answers the trip with them as its `visitOrder`: the order the user put the visits of one day in. It never says which visits are on the trip, only `tripId` does, so sort by day first, and put a visit it leaves out last in its day. `PUT /api/trips/{id}` keeps the order. A trip's places say where it goes, in as many states or countries as they are in, so a trip needs no location. An older trip can have one (`address`, `city`, `state`, `country`, `latitude`, `longitude`); send it back on `PUT`, because a draft without it drops it. `DELETE /api/trips/{id}` clears `tripId` on its visits and keeps them.
- A visit's `tripId` must name one of the user's trips, and `visitedAt` must fall within its days, or `POST` and `PUT /api/places` answer 400 with `code: "visit-outside-trip"`, as does a stop outside its new trip. `PUT /api/trips/{id}` answers 409 with `code: "trip-days-exclude-visits"` when the new days would leave out one of its visits.

## Numbers

- `/api/games/*` holds the routes of each game under its name, today only `/api/games/numbers/*`.
- Sign-in is optional in the numbers app, and only a signed-in reader has stats. The app calls `/api/games/numbers/*` only with a session, because the query client sends a 401 to `/login`.
- `GET /api/games/numbers/stats` answers `NumbersStats`: for `solo` and `vsCpu`, the runs played, the wins, the best and the mean score (`null` with no runs), and the count of runs that ended on each score from 0 to 20. `winRate` is, for `vsCpu`, the share from 0 to 1 of the runs that beat the CPU, of the runs that came with `beatCpu`, or `null` before the first one; it is always `null` for `solo`. The app shows it as Win % on the Vs CPU tab of Stats.
- `POST /api/games/numbers/results` takes `{ seed, score, mode, beatCpu }` for each finished run (a bust, a win, or a reset after the first placement) and answers the new `NumbersStats`. Only the first run of each seed counts in each mode (Charlie, 2026-11-18). A replay, a later run of a seed that the mode already counted, changes no stat, and the answer is the stats as they were. Mimir keeps the seeds from 2026-11-18, so a seed played only before then counts once more. `beatCpu: true` means the run ended with more slots filled than the CPU. Solo runs leave out `beatCpu`. It needs the user role and a verified email, so the app sends it only for a verified user.
- Mimir trusts the score: it can't replay a run, because the app makes the deck from the seed.

## Photos

- Photos live in a private DigitalOcean Spaces bucket. To add one, call `POST /api/photos/uploads` with `{ contentType, size }` (JPEG, PNG or WebP, at most 15 MB). It answers `{ key, uploadUrl }`. Each user gets 300 upload URLs a day, refilled evenly; past that it answers 429. PUT the file to `uploadUrl` within five minutes, with the same `content-type` and exactly `size` bytes, then send `key` in the visit's or trip's `photos`. The save keeps the photo under a new key and answers with it; an upload no save keeps within a day is deleted.
- Drafts send keys. Reads answer each photo as `{ key, url, originalUrl }`. `url` reads the photo's view: a WebP at most 2048 px on its long side, turned upright, which sits beside the photo. For some seconds after the save, until Mimir has resized it, `url` reads the original. Show `url`, because a browser that paints large originals again on each frame drops frames. `originalUrl` reads the photo as it was uploaded. Each is a presigned GET that works for at least 45 minutes and stays the same for a quarter hour, so the browser caches it. A key outside the user's own is refused with 400 and `code: "photo-not-yours"`.
- A draft's `photos` are upload keys (`uploads/…`) for new photos and stored keys (`users/…`, the `key` a read answered with) for kept ones. The save also accepts an upload key it already kept, for a day. Any other key answers 409 with `code: "photo-missing"` and the message "A photo is no longer available. Remove it and save again.", as when the upload never finished, or a draft kept a photo deleted since it was opened.
- A write that drops a key deletes the photo, and so does deleting a trip, visit, place or account.
- The bucket's CORS allows PUT and GET from https://places.ivoryimage.dev and http://localhost:3001, with the `content-type` header. It is set in the Spaces dashboard, not in this repo.
- A lifecycle rule deletes objects under `uploads/` a day after they are written. Spaces sets lifecycle rules only through the S3 API, once per bucket: `aws s3api put-bucket-lifecycle-configuration --endpoint-url "$SPACES_ENDPOINT" --bucket "$SPACES_BUCKET" --lifecycle-configuration '{"Rules":[{"ID":"expire-uploads","Status":"Enabled","Filter":{"Prefix":"uploads/"},"Expiration":{"Days":1}}]}'`.

## Client address and app signature

App Platform overwrites `do-connecting-ip` on every hop, so requests from Midgard carry Midgard's address. Midgard sends the browser's address in `x-client-ip` and signs each request with `APP_SIGNING_KEY` in `x-app-signature`: its proxy does on rewritten `/auth/*` and `/api/*` requests, and its server-side gateway client (`createGatewayClient`, so `bifrost` and the Mimir clients) does on each call from a page or route handler. The same key is a repository secret in both repos and is required in production.

- The header is `t=<unix seconds>,v1=<hex>`. `v1` is the HMAC-SHA256, under the key, of five lines joined by `\n`: `v1`, the method in capitals, the path with the query on the same line, as `URLSearchParams` writes it with a `?` before it, or nothing when it is empty (Next's rewrite writes a query again, so `?q=a%20b` and `?q=a+b` must sign the same), the value of `x-client-ip` (empty when the request sends none), and `t`. grid's `appSignature` makes it, and its tests are the reference.
- Bifrost accepts a signature whose `t` is at most 60 seconds from its own clock, and trusts `x-client-ip` only on a request with a valid one.
- In production, bifrost answers 403 with `code: "app_signature_required"` to a request that no app signed. Only the routes that answer the same to every caller are open: `GET /api/health` (App Platform's health check), `GET /auth/oauth/providers` and `GET /auth/register/options` (`publicBifrost`, which Midgard calls at build time with no key). So no browser calls auth.ivoryimage.dev directly: OAuth callbacks, passkeys and emailed links all go through an app's origin. Bifrost sends no CORS headers, in development too.
- The body is not signed, and a signature can be used again within its 60 seconds. It travels only from an app's server to bifrost.

## Types

Bifrost's OpenAPI spec is committed at `services/bifrost/openapi.json`, and Mimir's at `services/mimir/openapi.json`. Midgard generates `packages/auth/src/openapi.d.ts` from bifrost's and `packages/shared/src/mimir/openapi.d.ts` from Mimir's, both from asgard's `main`, and calls each through an openapi-fetch client. The places, picks and numbers apps import Mimir's types from that one file (`shared/mimir`), so they can't drift apart. After an API change:

1. In asgard, run `pnpm --filter bifrost openapi` or `pnpm --filter mimir openapi` and merge.
2. In midgard, run `pnpm --filter auth openapi` or `pnpm --filter shared openapi`.

## Account

The account page reads `GET /auth/account`, which gives the user and `has_password`: whether to offer "change" or "set" for the password. `password_changed_at` is when it was last set, `null` without a password or when bifrost doesn't know.

- `PATCH /auth/account` takes `{ name }`, `null` for none, and answers the user.
- `POST /auth/account/email` takes `{ email }`, sends a code to it, and answers 204. `POST /auth/account/email/confirm` takes `{ code }` on the same session, within ten minutes, and answers the user. A wrong or expired code answers 400 with `code_rejected`, and the fifth wrong try ends the change, so the page needs a way to start again. The email they already have answers 409 with `email_unchanged`. The answer never says that another account has the email.
- A verified old email gets a link to `/reset-password?token=` that undoes the change for seven days. The reset page takes it like any reset link: `POST /auth/reset-password/confirm` then also gives the old email back and removes the other ways to sign in.
- `PUT /auth/account/password` takes `{ password, current_password }`. Leave `current_password` out only when `has_password` is false. A wrong one answers 400 with `password_rejected`, and a password known from a breach 400 with `password_breached`.
- `DELETE /auth/account/password` removes the password of a user who has a passkey, and answers 204. Without a passkey it answers 409 with `passkey_needed`, and without a password 404 with `password_not_found`. `DELETE /auth/passkeys/{id}` answers 409 with `last_sign_in` for a passkey that is the only way to sign in.
- `PATCH /auth/passkeys/{id}` takes `{ name }`. A passkey has a `name` and a `last_used_at`, each `null` until set.
- Adding or removing a way to sign in, starting an email change, and deleting the account need a sign-in from the last ten minutes, or bifrost answers 403 with `sign_in_again`. `POST /auth/session/confirm` renews it with `{ password }` or `{ passkey }`, and the request can then run again. Passkey options come from `POST /auth/session/verify/options`. A wrong proof answers 400 with `password_rejected` or `passkey_rejected`. An account with neither gets a password through the reset link.
- The fifth wrong password or passkey ends the session: 410 with `sign_in_expired`, and the page goes to `/login`.

## Second step

`GET /auth/mfa` gives `email: true` when an emailed code can pass the second step, which is always so for an admin. Others turn it on with `PUT /auth/mfa/email` and off with `DELETE`. `POST /auth/session/verify/email` sends the code, and `POST /auth/session/verify` takes it as `{ email_code }`. The code works once, for ten minutes, on the session that asked for it. Asking again within a minute answers 429 with `email_recently_sent`, and the code already sent keeps working. After the day's limit, it answers 429 with `too_many_emails`.

A sign-in of a user who turned codes on starts a session with `pending: true`, unless it was with a passkey. Until the second step, only `/auth/session`, `/auth/session/verify*`, `GET /auth/mfa`, `/auth/logout` and the routes that need no session answer it; the rest answer 403 with `second_step_required`. So an app's `/login` shows the second step for a pending session, and its other pages treat one as signed out.

When bifrost answers `second_step_required`, Midgard shows its one shared Confirm dialog and retries. Recovery codes made from 2026-12-10 are four groups of four characters (`abcd-efgh-jkmn-pqrs`); older ones are two groups of five, and both work, so an input for them takes at least 19 characters. A password or provider sign-in alone reads and changes the user's data in every app; only a pending session, admin routes, and changes to how a user signs in ask for the second step. The admin routes (`/api/users/*`, `/api/security/*`) answer an admin through any app that forwards `/api/*`, and always ask for a session past its second step. The whole admin app needs a two-step session, verified once on `/login` right after sign-in. The page shows the second step in place of the sign-in form and asks for the emailed code at once.

## Deploy order

A change that spans both repos merges in asgard first, and Midgard merges after asgard deploys, so Midgard never calls a route that isn't live yet.
