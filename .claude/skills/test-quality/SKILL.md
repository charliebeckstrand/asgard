---
name: test-quality
description: Asgard test conventions for Vitest + Biome. Invoke this skill BEFORE writing or editing any test file in this repo (`*.test.ts`, `*.spec.ts`, files under `__tests__/`). Covers formatting, mocking patterns, integration-test setup, and the reusable utilities exported by `vali` that you should prefer over hand-rolling.
---

# Test quality conventions — Asgard

Apply these rules every time a test file is authored or modified. They reflect the patterns used across `packages/` and `services/` and the conventions Biome will enforce on save.

## Formatting

- **Blank line between consecutive `expect()` calls.** This is the house style across the suite. Biome doesn't enforce it, so it's on the author.

  ```ts
  // ✗ wrong
  expect(res.status).toBe(200)
  expect(body.id).toBe('user-1')
  expect(body.email).toBe('a@b.com')

  // ✓ right
  expect(res.status).toBe(200)

  expect(body.id).toBe('user-1')

  expect(body.email).toBe('a@b.com')
  ```

- **Blank line between Arrange / Act / Assert blocks** (mock setup, request, assertions).
- **Tabs, single quotes, no semicolons, 100-char line width** — Biome handles this; never fight the formatter.
- Run `pnpm --filter <pkg> run lint:fix` (or rely on the pre-commit hook) before committing.

## File layout

- Colocate tests under `src/__tests__/` (or `src/<area>/__tests__/`) mirroring the source path. An app's tests in Mimir are in `src/apps/<app>/__tests__/`.
- Naming: `<source>.test.ts` for unit/route tests, `<source>.integration.test.ts` for tests that need a real Postgres testcontainer.
- Import source with relative paths ending in `.ts` (`../../handlers/rules.ts`).

## Reuse vali utilities — do not rebuild

The `vali` package centralizes the patterns that used to be duplicated. When you need any of these, import from `vali`:

| You need… | Import from |
|---|---|
| Stub the standard service env (`DATABASE_URL`, `APP_ORIGINS`) | `stubServiceEnv` from `vali/env` |
| Start a Postgres testcontainer | `startPostgres` from `vali/containers` |
| Apply a service's migrations to it | `migrate` from `saga` |
| Skip a suite when Docker is unavailable | `describe.skipIf(!dockerAvailable)` from `vali/containers` |
| A temporary folder for test files, removed when the test ends | `createTempDir` from `vali/fixtures` |

If you find yourself re-implementing one of these, stop and import from `vali` instead. If a new pattern is being duplicated across two or more test files, propose extracting it into `vali` (two uses earn the abstraction; one does not).

## Mocking patterns

### Module mocks

Mock a whole module by its path, and reach its functions with `vi.mocked`. **Place `stubServiceEnv()` and `vi.mock` before any source imports**: module evaluation reads `process.env`, and the mocks need to be in place first.

```ts
import { stubServiceEnv } from 'vali/env'

stubServiceEnv()

vi.mock('../apps/places/places.ts') // each function becomes a `vi.fn()`; constants keep their values

import { createMimirApp } from '../app.ts'
import { listPlaces } from '../apps/places/places.ts'

vi.mocked(listPlaces).mockResolvedValue([])
```

Write a factory only to keep part of a module (`importOriginal`) or to give a mock behavior. Use `vi.hoisted` only when a factory needs a value from the test file.

### Who may call a route

`services/bifrost/src/__tests__/access.test.ts` checks every route of Bifrost's spec for a missing signature or session, a missing second step, an old sign-in, an unverified email and a missing role. Don't repeat those in a route's own test. A new route joins the lists there. Mimir's `src/__tests__/app.test.ts` does the same for the role and the verified email of every write in its spec.

### Handlers and repositories against a real database

`setupTestDb()` gives the tests of a file a Postgres with the service's migrations applied, empties the tables before each test, and stops it at the end. Call it once, at the top of the file. Bifrost's (`src/lib/__tests__/test-db.ts`) returns the `db` that its repositories take, and helpers that insert rows; Vidar's and Mimir's (`src/__tests__/test-db.ts`) point `DATABASE_URL` at the container, since their handlers use the service's own `db`.

```ts
const { db, insertUser } = setupTestDb()

const users = createUserRepository(db)

describe.skipIf(!dockerAvailable)('createUserRepository (integration)', () => {
    // ...
})
```

### Mimir's shared mocks and client

A test of an app's routes mocks the app's own functions and sends requests with `send` from `services/mimir/src/__tests__/client.ts`, which adds the API key and a verified user, and starts each request with a full rate limit. `documents-mock.ts` and `storage-mock.ts`, beside it, stand in for the documents and the photo bucket in a test of the functions.

```ts
vi.mock('../picks.ts')

import { send, USER_ID } from '../../../__tests__/client.ts'

const res = await send('PUT', '/api/picks/2026/5', { picks })
```

### Bifrost's shared mocks and fixtures

Bifrost's app tests share these modules in `services/bifrost/src/__tests__/`. Use them instead of writing the factory again:

```ts
vi.mock('vidar/client', () => import('../vidar-client-mock.ts')) // the ban check lets every request through

vi.mock('../../lib/db.ts', () => import('../db-mock.ts')) // `db.ping` resolves true

// Records each request that a rate limit saw in `limited`, and lets it through.
vi.mock('grid/middleware', async (importOriginal) => ({
    ...(await importOriginal<typeof import('grid/middleware')>()),
    ...(await import('../rate-limit-mock.ts')),
}))

import { makeSession, makeUser, ORIGIN, USER_ID } from '../fixtures.ts'

const session = makeSession({ two_step: true, user: makeUser({ is_verified: false }) })
```

`makeUser()` is a verified user with the `user` role and `makeSession()` a one-step session of it. `makeCredentials()` is what a sign-in reads about that user, and `makeFactors()` the second factors of a user who has none. Pass only the fields the test depends on. A test that also needs Vidar's admin calls spreads the mock: `vi.mock('vidar/client', async () => ({ ...(await import('../vidar-client-mock.ts')), listBans: ... }))`. Unit tests of `src/auth/` automock the client with `vi.mock('vidar/client')`.

## Integration tests (testcontainers)

- Suffix the file `*.integration.test.ts` so coverage tooling can target them separately if needed.
- Gate with `describe.skipIf(!dockerAvailable)`. One gated suite per file, with the rest nested under it: a file whose tests all skip runs no hooks, so it starts no container.
- Without a `setupTestDb()`, start the container in a `beforeAll(async () => { ... }, 60_000)`, since the default timeout is too short, and empty the tables in `beforeEach`.
- Apply migrations from `<service>/migrations` via saga's `migrate({ url }, migrationsDir)` rather than re-encoding schema in the test (drift risk).

## Async assertions — prefer `vi.waitFor`

For fire-and-forget code paths (e.g. `reportEvent`), wait on the assertion rather than sleeping:

```ts
// ✗ flaky
await new Promise((r) => setTimeout(r, 10))

expect(fetchMock).toHaveBeenCalled()

// ✓ robust
await vi.waitFor(() => {
    expect(fetchMock).toHaveBeenCalled()
})
```

## Test isolation

- `beforeEach(() => { vi.clearAllMocks() })` to reset call history. `vi.resetAllMocks()` if the mock impl needs to be re-stubbed.
- `afterAll` to stop containers and close pools.
- Don't share mutable state between tests — declare per-test fixtures in the `it` body or a `beforeEach`.
- Undo what a test changes even when it fails: `vi.unstubAllEnvs()` in `afterEach` after `vi.stubEnv`, and `onTestFinished` for a change that one test makes, not a cleanup on the test's last line.
- Freeze the clock in tests that depend on elapsed time, such as rate-limit buckets: `vi.useFakeTimers()` in `beforeEach` (`{ toFake: ['Date'] }` when only `Date.now()` matters) and `vi.useRealTimers()` in `afterEach`. On a slow runner the bucket refills mid-test.

## Naming

- `describe('<component or function>', ...)` — the unit under test.
- Inner `describe` blocks group by behavior: routes, methods, error paths.
- `it('does X when Y')` — present tense, behavior-focused. Avoid "should".
- `it.each([...])` for table-driven cases (e.g. one assertion across HTTP methods).

## What "quality" looks like in a review

Before finishing a test file, confirm:

1. ☐ Blank lines between `expect`s and around AAA blocks.
2. ☐ All `vi.hoisted` / `vi.mock` calls come **before** source imports.
3. ☐ No re-implementation of vali utilities (env stubbing, migrations).
4. ☐ Integration tests are Docker-gated and use `setupTestDb()`.
5. ☐ No `setTimeout(..., N)` polling — `vi.waitFor` instead.
6. ☐ No dead mocks (`vi.fn()` declared but never asserted on or read by the test).
7. ☐ `describe`/`it` names describe the behavior, not the implementation.
8. ☐ `lint` is clean (`pnpm --filter <pkg> run lint`).
9. ☐ `test` passes (`pnpm --filter <pkg> run test`).
