-- The places app works out the visited regions from the places, so the lists
-- that users once marked by hand go, with the routes that kept them (Charlie,
-- 2026-12-27). Nothing calls those routes, so the code that still runs during
-- the deploy writes none.
DELETE FROM documents WHERE name = 'visits';
