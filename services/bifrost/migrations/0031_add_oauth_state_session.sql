-- The session that connects an account. Ending it, as a password reset does,
-- ends the connect too. Null for a sign-in, and for a connect started before
-- this column, which is refused.
ALTER TABLE oauth_states
    ADD COLUMN IF NOT EXISTS session_id TEXT REFERENCES sessions (id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS ix_oauth_states_session_id ON oauth_states (session_id);
