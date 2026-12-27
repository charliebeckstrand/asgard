-- Moves the vinyl app's tables, which 0009 created in `public`, to a schema of
-- their own. They keep their rows, keys and grants.
CREATE SCHEMA vinyl;

ALTER TABLE vinyl_folders SET SCHEMA vinyl;
ALTER TABLE vinyl.vinyl_folders RENAME TO folders;

ALTER TABLE vinyl_records SET SCHEMA vinyl;
ALTER TABLE vinyl.vinyl_records RENAME TO records;

-- The code that runs until this deploy finishes reads and writes the old names,
-- also to export or delete an account. A later migration drops these views.
CREATE VIEW vinyl_folders AS SELECT * FROM vinyl.folders;
CREATE VIEW vinyl_records AS SELECT * FROM vinyl.records;
