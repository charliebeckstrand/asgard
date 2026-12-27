-- Each app with tables of its own keeps them in a schema named after it, and
-- its migrations in the folder of that name beside this file. This gives the
-- `places` user, as whom Mimir connects in production, the rows of the tables
-- in every schema that the admin user creates from here on. It can't change
-- them. 0003 did the same for `public` alone.
--
-- A database with no `places` user, as in local work, skips it.
DO $$
BEGIN
	IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'places') THEN
		ALTER DEFAULT PRIVILEGES GRANT USAGE ON SCHEMAS TO places;

		ALTER DEFAULT PRIVILEGES GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO places;
	END IF;
END
$$;
