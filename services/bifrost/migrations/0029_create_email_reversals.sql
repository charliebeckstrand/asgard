-- The email a user had before a change, until `expires_at`. `id` is the SHA-256
-- of the token in the link that the old email got, which gives the email back.
-- No one else can take the email while a row holds it. A user has one row for
-- each change, so a second change by someone else can't undo the first link.
CREATE TABLE IF NOT EXISTS email_reversals (
    id         TEXT        PRIMARY KEY,
    user_id    UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    email      TEXT        NOT NULL CHECK (email = lower(btrim(email))),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_email_reversals_user_id ON email_reversals (user_id);

CREATE INDEX IF NOT EXISTS ix_email_reversals_email ON email_reversals (email);

CREATE INDEX IF NOT EXISTS ix_email_reversals_expires_at ON email_reversals (expires_at);

-- `email_changes.current_code_hash` is no longer written. The code that still
-- serves during the deploy reads it, so a later migration drops it.
