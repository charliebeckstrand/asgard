-- The address of each user's collection, which the owner gives to others, and
-- whether it shows the collection. Its id is random and says nothing about the
-- user. The first read of a user's own row makes it.
CREATE TABLE vinyl.collections (
	user_id uuid PRIMARY KEY,
	id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
	is_public boolean NOT NULL DEFAULT true
);
