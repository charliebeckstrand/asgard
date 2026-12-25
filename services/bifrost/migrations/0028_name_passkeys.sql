-- What the user calls a passkey, and when it last signed them in or confirmed
-- that it is them. Both are null until then.
ALTER TABLE passkeys ADD COLUMN IF NOT EXISTS name TEXT;

ALTER TABLE passkeys ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ;
