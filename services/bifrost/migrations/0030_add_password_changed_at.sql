-- When the user last set their password. Null without a password, and for one
-- set before this column that `activity`, swept after 90 days, no longer shows.
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ;

-- The backfill is no change to the user, so `updated_at` stays.
ALTER TABLE users DISABLE TRIGGER trg_users_updated_at;

UPDATE users
SET password_changed_at = (
    SELECT max(created_at) FROM activity
    WHERE user_id = users.id
        AND action IN ('password_added', 'password_changed', 'password_reset')
)
WHERE hashed_password IS NOT NULL;

ALTER TABLE users ENABLE TRIGGER trg_users_updated_at;

-- A trigger, so that no query that writes a password can miss it, nor the code
-- that still serves during the deploy.
CREATE OR REPLACE FUNCTION set_password_changed_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.password_changed_at = CASE WHEN NEW.hashed_password IS NOT NULL THEN now() END;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE TRIGGER trg_users_password_changed_at
    BEFORE INSERT OR UPDATE OF hashed_password ON users
    FOR EACH ROW
    EXECUTE FUNCTION set_password_changed_at();
