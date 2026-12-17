-- Player profiles, faster (2026-12-17): a player's rank and results per character and day.
--
-- The profile's "Rank over time" chart and the date a highest rank was first reached read a
-- player's whole range of the replay indexes (two per side) on every visit: thousands of index
-- entries, seconds on a cold buffer pool. This summary holds one row per account, character and
-- day (UTC) instead: a few hundred rows for the busiest players, kept current by every upload
-- (api_v2.record_summaries), like 004's and 010's tables.
-- Filled from the covering player indexes (idx_p1_player / idx_p2_player), not the table rows.
-- Undo: undo_011.sql.

CREATE TABLE IF NOT EXISTS player_rank_days (
  steamid64 BIGINT NOT NULL,
  toon TINYINT NOT NULL,
  day DATE NOT NULL,
  games INT NOT NULL DEFAULT 0,
  wins INT NOT NULL DEFAULT 0,
  last_level TINYINT NULL,        -- the rank in their last game of the day that had one
  last_at DATETIME NULL,          -- when that game was played
  max_level TINYINT NULL,         -- the highest rank seen that day
  max_level_at DATETIME NULL,     -- the first game of the day at that rank
  PRIMARY KEY (steamid64, toon, day)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

SET SESSION group_concat_max_len = 1048576;
SET SESSION max_statement_time = 0;

INSERT INTO player_rank_days (steamid64, toon, day, games, wins, last_level, last_at, max_level, max_level_at)
SELECT sid, toon, DATE(dt), COUNT(*), SUM(won),
       CAST(SUBSTRING_INDEX(GROUP_CONCAT(IF(lvl IS NULL, NULL, CONCAT(lvl, '|', dt)) ORDER BY dt DESC SEPARATOR ','), '|', 1) AS UNSIGNED),
       SUBSTRING_INDEX(SUBSTRING_INDEX(GROUP_CONCAT(IF(lvl IS NULL, NULL, CONCAT(lvl, '|', dt)) ORDER BY dt DESC SEPARATOR ','), ',', 1), '|', -1),
       MAX(lvl),
       SUBSTRING_INDEX(SUBSTRING_INDEX(GROUP_CONCAT(IF(lvl IS NULL, NULL, CONCAT(LPAD(lvl, 3, '0'), '|', dt)) ORDER BY lvl DESC, dt ASC SEPARATOR ','), ',', 1), '|', -1)
FROM (
  SELECT p1_steamid64 AS sid, p1_toon AS toon, datetime_ AS dt, p1_level AS lvl, IF(winner = 0, 1, 0) AS won
    FROM replay_metadata FORCE INDEX (idx_p1_player) WHERE p1_steamid64 > 0 AND datetime_ IS NOT NULL
  UNION ALL
  SELECT p2_steamid64, p2_toon, datetime_, p2_level, IF(winner = 1, 1, 0)
    FROM replay_metadata FORCE INDEX (idx_p2_player) WHERE p2_steamid64 > 0 AND datetime_ IS NOT NULL
) s GROUP BY sid, toon, DATE(dt)
ON DUPLICATE KEY UPDATE games = VALUES(games), wins = VALUES(wins), last_level = VALUES(last_level), last_at = VALUES(last_at),
  max_level = VALUES(max_level), max_level_at = VALUES(max_level_at);
