-- Whether the user asked for an emailed code at each sign-in. An admin gets codes
-- without it.
ALTER TABLE users ADD COLUMN email_codes BOOLEAN NOT NULL DEFAULT false;

-- Whether the session waits for its second step. It can do nothing else until then.
ALTER TABLE sessions ADD COLUMN pending BOOLEAN NOT NULL DEFAULT false;
