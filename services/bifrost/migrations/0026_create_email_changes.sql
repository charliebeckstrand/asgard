-- The email a user wants to change to, until they type the code sent to it. A
-- user has one at a time, and only the session that asked can finish it.
-- `current_code_hash` is the code sent to the email they have now, or null when
-- none was needed. `created_at` spaces the emails out.
CREATE TABLE IF NOT EXISTS email_changes (
    user_id           UUID        PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    session_id        TEXT        NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    email             TEXT        NOT NULL CHECK (email = lower(btrim(email))),
    code_hash         TEXT        NOT NULL,
    current_code_hash TEXT,
    failed_tries      INTEGER     NOT NULL DEFAULT 0,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at        TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_email_changes_session_id ON email_changes (session_id);

CREATE INDEX IF NOT EXISTS ix_email_changes_expires_at ON email_changes (expires_at);
