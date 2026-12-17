-- Player profile pages (2026-12-17): who a player plays against, and when they play.
--
-- Two small summary tables beside player_matchups (004), so a profile never reads the replays
-- for these (the replay indexes do not hold the opponent's Steam ID or whether a match time is
-- UTC). Filled once here, then kept current by every upload (api_v2.record_summaries), the way
-- 004's tables are. Online: the fill reads the replays twice and writes only the new tables.
-- Run after 006 (recorder_tz). Undo: undo_010.sql.

-- Per account, character played and opponent account: games and wins ("Most played against").
-- Only matches between two Steam accounts (offline players have id 0) and never an account
-- against itself.
CREATE TABLE IF NOT EXISTS player_opponents (
  steamid64 BIGINT NOT NULL,
  toon TINYINT NOT NULL,
  opp_steamid64 BIGINT NOT NULL,
  games INT NOT NULL DEFAULT 0,
  wins INT NOT NULL DEFAULT 0,
  last_played DATETIME NULL,
  PRIMARY KEY (steamid64, toon, opp_steamid64)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

-- Per account, character and hour of the day in UTC (0-23): games ("Play times"). Only matches
-- whose UTC time is known (recorder_tz set, migration 006): a recorder's clock with an unknown
-- zone would put the hours anywhere.
CREATE TABLE IF NOT EXISTS player_hours (
  steamid64 BIGINT NOT NULL,
  toon TINYINT NOT NULL,
  hour TINYINT NOT NULL,
  games INT NOT NULL DEFAULT 0,
  PRIMARY KEY (steamid64, toon, hour)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

INSERT INTO player_opponents (steamid64, toon, opp_steamid64, games, wins, last_played)
SELECT sid, toon, opp, COUNT(*), SUM(won), MAX(dt) FROM (
  SELECT p1_steamid64 AS sid, p1_toon AS toon, p2_steamid64 AS opp, IF(winner = 0, 1, 0) AS won, datetime_ AS dt
    FROM replay_metadata WHERE p1_steamid64 > 0 AND p2_steamid64 > 0 AND p1_steamid64 <> p2_steamid64
  UNION ALL
  SELECT p2_steamid64, p2_toon, p1_steamid64, IF(winner = 1, 1, 0), datetime_
    FROM replay_metadata WHERE p1_steamid64 > 0 AND p2_steamid64 > 0 AND p1_steamid64 <> p2_steamid64
) s GROUP BY sid, toon, opp
ON DUPLICATE KEY UPDATE games = VALUES(games), wins = VALUES(wins), last_played = VALUES(last_played);

INSERT INTO player_hours (steamid64, toon, hour, games)
SELECT sid, toon, h, COUNT(*) FROM (
  SELECT p1_steamid64 AS sid, p1_toon AS toon, HOUR(datetime_) AS h
    FROM replay_metadata WHERE p1_steamid64 > 0 AND recorder_tz IS NOT NULL AND datetime_ IS NOT NULL
  UNION ALL
  SELECT p2_steamid64, p2_toon, HOUR(datetime_)
    FROM replay_metadata WHERE p2_steamid64 > 0 AND p2_steamid64 <> p1_steamid64 AND recorder_tz IS NOT NULL AND datetime_ IS NOT NULL
) s GROUP BY sid, toon, h
ON DUPLICATE KEY UPDATE games = VALUES(games);
