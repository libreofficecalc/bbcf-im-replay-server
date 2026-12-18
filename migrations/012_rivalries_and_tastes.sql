-- Rivalries and match-setting favourites (2026-12-18): the overview's "Biggest rivalries" and
-- "Around the database", and the personal touches on a player's profile (favourite stage, music
-- and colours). Run after 009 (the header columns) and 010 (player_opponents). Undo: undo_012.sql.
--
-- Both tables are kept current by every upload (api_v2.record_summaries), like 004's, 010's and
-- 011's. Online: the fill reads player_opponents (rivalries, seconds) and the replay table once
-- (tastes, a full read of the table: ~5 minutes on the local copy's 1.46M rows).

-- Pairs of accounts that played each other at least 50 times (RIVALRY_MIN_GAMES in api_v2.py),
-- a < b. Only the pairs the overview can show: every pair would be ~137k rows locally (and far
-- more on the server), this is ~4.5k. A pair is added by the upload that takes it to 50 games
-- (read from player_opponents) and counted up by every upload after that.
CREATE TABLE IF NOT EXISTS player_rivalries (
  a BIGINT NOT NULL,
  b BIGINT NOT NULL,
  games INT NOT NULL DEFAULT 0,
  a_wins INT NOT NULL DEFAULT 0,
  b_wins INT NOT NULL DEFAULT 0,      -- games - a_wins - b_wins = draws
  last_played DATETIME NULL,
  PRIMARY KEY (a, b),
  KEY idx_games (games)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

INSERT INTO player_rivalries (a, b, games, a_wins, b_wins, last_played)
SELECT x.steamid64, x.opp_steamid64, x.g, x.w, COALESCE(y.w, 0), GREATEST(x.lp, COALESCE(y.lp, x.lp)) FROM
  (SELECT steamid64, opp_steamid64, SUM(games) g, SUM(wins) w, MAX(last_played) lp FROM player_opponents
     WHERE steamid64 < opp_steamid64 GROUP BY steamid64, opp_steamid64 HAVING g >= 50) x
  LEFT JOIN
  (SELECT steamid64, opp_steamid64, SUM(wins) w, MAX(last_played) lp FROM player_opponents
     WHERE steamid64 > opp_steamid64 GROUP BY steamid64, opp_steamid64) y
  ON y.steamid64 = x.opp_steamid64 AND y.opp_steamid64 = x.steamid64
ON DUPLICATE KEY UPDATE games = VALUES(games), a_wins = VALUES(a_wins), b_wins = VALUES(b_wins), last_played = VALUES(last_played);

-- Per account (0 = every player without a Steam ID, together): how often they played with each
-- match setting of the replay header (migration 009). kind:
--   1 stage      k1 = stage id
--   2 music      k1 = bgm id
--   3 colour     k1 = character, k2 = colour slot 0-23 (their own side's)
--   4 online     k1 = 1 online, 0 local versus
--   5 Stylish    k1 = character, k2 = 1 Stylish, 0 Technical
-- Every match counts once for each side, so database-wide numbers (the overview, worked out
-- hourly) are a whole-table sum: kinds 1, 2 and 4 halved give matches, 3 and 5 give appearances
-- (a mirror match counts twice, as in the character statistics). Header values the file did not
-- give (NULL) are not counted.
CREATE TABLE IF NOT EXISTS player_tastes (
  steamid64 BIGINT NOT NULL,
  kind TINYINT NOT NULL,
  k1 TINYINT UNSIGNED NOT NULL,
  k2 TINYINT UNSIGNED NOT NULL DEFAULT 0,
  games INT NOT NULL DEFAULT 0,
  PRIMARY KEY (steamid64, kind, k1, k2)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

SET SESSION max_statement_time = 0;

-- One read of the table: each replay joined to its two sides and five kinds.
INSERT INTO player_tastes (steamid64, kind, k1, k2, games)
SELECT sid, kind, k1, k2, COUNT(*) FROM (
  SELECT IF(s.side = 1, r.p1_steamid64, r.p2_steamid64) AS sid, k.kind,
         CASE k.kind WHEN 1 THEN r.stage WHEN 2 THEN r.bgm WHEN 4 THEN r.netplay
                     ELSE IF(s.side = 1, r.p1_toon, r.p2_toon) END AS k1,
         CASE k.kind WHEN 3 THEN IF(s.side = 1, r.p1_color, r.p2_color)
                     WHEN 5 THEN (IF(s.side = 1, r.p1_flags, r.p2_flags) & 2) >> 1
                     ELSE 0 END AS k2
  FROM replay_metadata r
  JOIN (SELECT 1 AS side UNION ALL SELECT 2) s
  JOIN (SELECT 1 AS kind UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5) k
) t
WHERE sid IS NOT NULL AND k1 IS NOT NULL AND k2 IS NOT NULL AND k1 BETWEEN 0 AND 255
GROUP BY sid, kind, k1, k2
ON DUPLICATE KEY UPDATE games = VALUES(games);
