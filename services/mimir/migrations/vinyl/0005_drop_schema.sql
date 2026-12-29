-- The vinyl app keeps its data on Discogs now, and the code that read these
-- tables is gone. This deletes every record, folder, snapshot and collection id.
DROP SCHEMA vinyl CASCADE;
