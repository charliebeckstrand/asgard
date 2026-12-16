-- Charlie removed the leaderboards of the numbers app (2026-12-16), with their
-- data. These tables held the best score of each user on each board of each
-- day, and the name of the account of each user. The stats stay in the
-- `numbers` documents. The code that stops reading and writing the tables
-- deploys with this migration. A run that the old code counts during the deploy
-- fails on the missing table, and the app shows the error in a toast.
DROP TABLE IF EXISTS game_results;

DROP TABLE IF EXISTS game_players;
