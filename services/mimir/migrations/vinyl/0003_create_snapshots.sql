-- Copies of a user's whole collection, which the vinyl app takes before an
-- import so the user can go back to it. A copy is only ever read whole, so it
-- keeps its rows as JSON.
--
-- `record_count` and `photos` are columns of their own, because a list of the
-- snapshots reads the first and each write of a record the second, and neither
-- should read the copy for them. `photos` holds the saved key of each photo in
-- the copy, which stays in the bucket for as long as the snapshot does.
CREATE TABLE vinyl.snapshots (
	user_id uuid NOT NULL,
	id uuid NOT NULL DEFAULT gen_random_uuid(),
	folders jsonb NOT NULL,
	records jsonb NOT NULL,
	record_count integer GENERATED ALWAYS AS (jsonb_array_length(records)) STORED,
	photos text[] NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (user_id, id)
);
