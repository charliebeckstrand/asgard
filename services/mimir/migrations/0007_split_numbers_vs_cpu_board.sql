-- The numbers app has one vs CPU leaderboard for each level of the CPU, and a
-- run counts on the board of the level that it was played at. The key of a
-- board is `vsCpu:` and the level, such as `vsCpu:hard`. The rows of the old
-- `vsCpu` board come from wins at any level, and a player could change to Easy
-- during a run, so they go. A run that the old code counts during the deploy
-- can leave a `vsCpu` row. Only the apps from before the levels read that
-- board.
DELETE FROM game_results WHERE game = 'numbers' AND mode = 'vsCpu';
