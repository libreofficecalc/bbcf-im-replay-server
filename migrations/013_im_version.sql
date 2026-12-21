-- The Improvement Mod version that recorded each replay (2026-12-18), from mod 9.0 on.
--
-- The mod sends it as the upload's X-BBCF-IM-Version header ("9.0", "9.0.1"); the 64 KiB body
-- is unchanged, so older servers simply ignore it. Stored as one number:
--   major * 1000 + minor * 10 + patch   (9.0 = 9000, 8.9.3 = 8093, 9.10 = 9100)
-- NULL = not sent: every replay uploaded before this, every upload from a mod before 9.0, and
-- any upload whose header was not a plausible version (backend/im_version.py). No backfill:
-- the version of an old replay cannot be known.
--
-- im_version_days: uploads stored per UTC day and version, kept by every upload, so the
-- "replays per mod version over time" statistic reads a few hundred rows instead of the
-- replays. Starts empty, like the column.
-- Undo: undo_013.sql.

-- a nullable column at the end: instant, no table copy, the table stays usable
ALTER TABLE replay_metadata ADD COLUMN IF NOT EXISTS im_version SMALLINT UNSIGNED NULL, ALGORITHM=INSTANT;

CREATE TABLE IF NOT EXISTS im_version_days (
  day DATE NOT NULL,
  im_version SMALLINT UNSIGNED NOT NULL,
  uploads INT NOT NULL DEFAULT 0,
  PRIMARY KEY (day, im_version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;
