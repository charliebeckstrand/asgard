-- The vinyl app's records and folders, one row each. A collection can hold
-- thousands of records with their tracks, so it isn't one JSON document of
-- `documents`, which each edit would write again whole.
--
-- `value` holds the fields of a record, which the handlers parse when they
-- read it, so the shape of a record is not a column.
CREATE TABLE IF NOT EXISTS vinyl_folders (
	user_id uuid NOT NULL,
	id uuid NOT NULL DEFAULT gen_random_uuid(),
	name text NOT NULL,
	position integer NOT NULL,
	PRIMARY KEY (user_id, id)
);

-- A record is in one folder of the same user, or in none. It stays when its
-- folder goes.
CREATE TABLE IF NOT EXISTS vinyl_records (
	user_id uuid NOT NULL,
	id uuid NOT NULL DEFAULT gen_random_uuid(),
	folder_id uuid,
	value jsonb NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (user_id, id),
	FOREIGN KEY (user_id, folder_id) REFERENCES vinyl_folders (user_id, id)
		ON DELETE SET NULL (folder_id)
);
