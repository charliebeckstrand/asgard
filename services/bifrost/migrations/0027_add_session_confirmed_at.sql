-- When the user last confirmed on this session that it is still them, with their
-- password or a passkey, or null when they have not since they signed in. Changes
-- to how a user signs in need a sign-in or a confirmation from the last minutes.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ;
