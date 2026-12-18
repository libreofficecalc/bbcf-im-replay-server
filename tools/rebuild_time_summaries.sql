-- Rebuilds every summary that depends on WHEN a match was played, from replay_metadata.datetime_
-- as it is now. Run after anything rewrites match times in bulk: tools/backfill_header.py --times
-- (exact times from the files), tools/backfill_utc.py (migration 006's estimates). Uploads keep
-- these tables current one replay at a time (api_v2.record_summaries) but never move a replay
-- that is already counted from one hour, day or month to another.
--
--   mariadb test_db < tools/rebuild_time_summaries.sql
--
-- What depends on the match time, and how it is rebuilt here:
--   activity_months          matches per month             emptied and counted again
--   player_hours             games per UTC hour (profile)  emptied and counted again (also gains every
--                                                          match whose zone became known)
--   player_rank_days         games/rank per UTC day        emptied and counted again
--   player_characters        last_played, last_level       recomputed (counts untouched)
--   player_matchups          last_played                   recomputed (counts untouched)
--   player_opponents         last_played                   recomputed (counts untouched)
--   player_rivalries         last_played                   recomputed from player_opponents
--   player_names / players   last_used / last_played, and players.name (the latest name used)
--   stats_cache              the overview's hourly cache   emptied (worked out again on the next visit)
-- Not affected: activity_days and im_version_days (by upload day), player_tastes, the counts.
--
-- Online. READ COMMITTED: reading the replay table takes no locks, so uploads keep going. An
-- upload that touches a row of a table being refilled waits for that table's transaction
-- (seconds on the local copy, see deploy/README.md) and is counted after it.

SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED;
SET SESSION max_statement_time = 0;
SET SESSION group_concat_max_len = 1048576;
SET SESSION innodb_lock_wait_timeout = 120;

-- matches per month (004)
START TRANSACTION;
DELETE FROM activity_months;
INSERT INTO activity_months (month, matches)
SELECT DATE_FORMAT(datetime_, '%Y-%m') m, COUNT(*) FROM replay_metadata WHERE datetime_ IS NOT NULL GROUP BY m;
COMMIT;

-- games per UTC hour of the day (010): only matches whose zone is known
START TRANSACTION;
DELETE FROM player_hours;
INSERT INTO player_hours (steamid64, toon, hour, games)
SELECT sid, toon, h, COUNT(*) FROM (
  SELECT p1_steamid64 AS sid, p1_toon AS toon, HOUR(datetime_) AS h
    FROM replay_metadata WHERE p1_steamid64 > 0 AND recorder_tz IS NOT NULL AND datetime_ IS NOT NULL
  UNION ALL
  SELECT p2_steamid64, p2_toon, HOUR(datetime_)
    FROM replay_metadata WHERE p2_steamid64 > 0 AND p2_steamid64 <> p1_steamid64 AND recorder_tz IS NOT NULL AND datetime_ IS NOT NULL
) s GROUP BY sid, toon, h;
COMMIT;

-- rank and results per UTC day (011)
START TRANSACTION;
DELETE FROM player_rank_days;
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
) s GROUP BY sid, toon, DATE(dt);
COMMIT;

-- last played per character, per matchup (from the player indexes: no table rows read)
UPDATE player_characters pc JOIN (
  SELECT sid, toon, MAX(dt) AS lp FROM (
    SELECT p1_steamid64 AS sid, p1_toon AS toon, MAX(datetime_) AS dt FROM replay_metadata FORCE INDEX (idx_p1_player)
      WHERE p1_steamid64 > 0 GROUP BY p1_steamid64, p1_toon
    UNION ALL
    SELECT p2_steamid64, p2_toon, MAX(datetime_) FROM replay_metadata FORCE INDEX (idx_p2_player)
      WHERE p2_steamid64 > 0 GROUP BY p2_steamid64, p2_toon
  ) s GROUP BY sid, toon
) l ON l.sid = pc.steamid64 AND l.toon = pc.toon
SET pc.last_played = l.lp;

-- the rank of each character's latest ranked game, from the day table just rebuilt
UPDATE player_characters pc JOIN (
  SELECT steamid64, toon, last_level FROM (
    SELECT steamid64, toon, last_level, ROW_NUMBER() OVER (PARTITION BY steamid64, toon ORDER BY last_at DESC) k
      FROM player_rank_days WHERE last_level IS NOT NULL
  ) s WHERE k = 1
) l ON l.steamid64 = pc.steamid64 AND l.toon = pc.toon
SET pc.last_level = l.last_level;

UPDATE player_matchups pm JOIN (
  SELECT sid, toon, opp, MAX(dt) AS lp FROM (
    SELECT p1_steamid64 AS sid, p1_toon AS toon, p2_toon AS opp, MAX(datetime_) AS dt FROM replay_metadata FORCE INDEX (idx_p1_player)
      WHERE p1_steamid64 > 0 GROUP BY p1_steamid64, p1_toon, p2_toon
    UNION ALL
    SELECT p2_steamid64, p2_toon, p1_toon, MAX(datetime_) FROM replay_metadata FORCE INDEX (idx_p2_player)
      WHERE p2_steamid64 > 0 GROUP BY p2_steamid64, p2_toon, p1_toon
  ) s GROUP BY sid, toon, opp
) l ON l.sid = pm.steamid64 AND l.toon = pm.toon AND l.opp = pm.opp_toon
SET pm.last_played = l.lp;

-- last played per opponent account and per name: one read of the table each
UPDATE player_opponents po JOIN (
  SELECT sid, toon, opp, MAX(dt) AS lp FROM (
    SELECT p1_steamid64 AS sid, p1_toon AS toon, p2_steamid64 AS opp, datetime_ AS dt
      FROM replay_metadata WHERE p1_steamid64 > 0 AND p2_steamid64 > 0 AND p1_steamid64 <> p2_steamid64
    UNION ALL
    SELECT p2_steamid64, p2_toon, p1_steamid64, datetime_
      FROM replay_metadata WHERE p1_steamid64 > 0 AND p2_steamid64 > 0 AND p1_steamid64 <> p2_steamid64
  ) s GROUP BY sid, toon, opp
) l ON l.sid = po.steamid64 AND l.toon = po.toon AND l.opp = po.opp_steamid64
SET po.last_played = l.lp;

UPDATE player_rivalries pr JOIN (
  SELECT LEAST(steamid64, opp_steamid64) a, GREATEST(steamid64, opp_steamid64) b, MAX(last_played) lp
    FROM player_opponents GROUP BY 1, 2
) l ON l.a = pr.a AND l.b = pr.b
SET pr.last_played = l.lp;

UPDATE player_names pn JOIN (
  SELECT sid, LEFT(nm, 64) AS nm, MAX(dt) AS lu FROM (
    SELECT p1_steamid64 AS sid, p1 AS nm, datetime_ AS dt FROM replay_metadata WHERE p1_steamid64 > 0
    UNION ALL
    SELECT p2_steamid64, p2, datetime_ FROM replay_metadata WHERE p2_steamid64 > 0
  ) s WHERE nm IS NOT NULL GROUP BY sid, LEFT(nm, 64)
) l ON l.sid = pn.steamid64 AND l.nm = pn.name
SET pn.last_used = l.lu;

-- each player's latest name and last game (002's rule: the name used last)
UPDATE players p JOIN (
  SELECT steamid64, name, last_used FROM (
    SELECT steamid64, name, last_used, ROW_NUMBER() OVER (PARTITION BY steamid64 ORDER BY last_used DESC) k FROM player_names
  ) s WHERE k = 1
) l ON l.steamid64 = p.steamid64
SET p.name = l.name, p.last_played = l.last_used;

DELETE FROM stats_cache;
