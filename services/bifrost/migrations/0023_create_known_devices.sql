-- Browsers that signed in to an account before. `id` is the SHA-256 of the
-- token in the browser's `__Host-device` cookie. A password sign-in from a
-- known browser skips the wait that wrong passwords for its email set off, so
-- someone who keeps guessing at an email can't lock its owner out. The hourly
-- sweep deletes expired rows, and each user keeps at most 20.
CREATE TABLE IF NOT EXISTS known_devices (
    id         TEXT        PRIMARY KEY,
    user_id    UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_known_devices_user_id ON known_devices (user_id);

CREATE INDEX IF NOT EXISTS ix_known_devices_expires_at ON known_devices (expires_at);
