import { createActivityRepository } from './activity-repository.ts'
import { db } from './db.ts'
import { createEmailTokenRepository } from './email-token-repository.ts'
import { createMfaRepository } from './mfa-repository.ts'
import { createOAuthRepository } from './oauth-repository.ts'
import { createPasskeyRepository } from './passkey-repository.ts'
import { createSessionRepository } from './session-repository.ts'
import { createUserRepository } from './user-repository.ts'

// The service's repositories, on its database. Tests of the rules in auth/ mock
// this module; the repositories' own tests build them on a test database.

export const userRepository = createUserRepository(db)

export const sessionRepository = createSessionRepository(db)

export const passkeyRepository = createPasskeyRepository(db)

export const mfaRepository = createMfaRepository(db)

export const oauthRepository = createOAuthRepository(db)

export const emailTokenRepository = createEmailTokenRepository(db)

export const activityRepository = createActivityRepository(db)
