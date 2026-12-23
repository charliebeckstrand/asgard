-- The live second-step code emailed for a session. A code works once, only on
-- the session that asked for it, so it goes when the session does. `created_at`
-- spaces the emails out.
CREATE TABLE IF NOT EXISTS email_codes (
    session_id TEXT        PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
    code_hash  TEXT        NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_email_codes_expires_at ON email_codes (expires_at);

-- What an email was: a link, a notice or a code. Each kind has its own limit for
-- one address, so sign-in codes never use up an owner's reset links or notices.
ALTER TABLE sent_emails ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'link'
    CHECK (kind IN ('link', 'notice', 'code'));
