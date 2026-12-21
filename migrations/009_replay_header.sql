-- Match settings and round results from the replay file's own header (2026-12-17).
--
-- Every replay file carries more than the server read from it: the stage, both colours, the
-- music, the match rules (rounds to win, round timer), whether it was an online match, each
-- side's Stylish flag, and per round who won and how long it took. backend/replay_header.py
-- reads them on upload; tools/backfill_header.py fills the rows already stored from their files.
-- The layout, the game functions that write each field and how each was checked are in the mod
-- repo, docs/Decompilation/ReplayHeader.md.
--
-- NULL = not known: the file was not there for the backfill, or the value was outside what the
-- game can write (a corrupt or edited file). Nothing is guessed.
--
--   stage           stage id (0x3A0)
--   bgm             music id (0x3A4)
--   rounds_to_win   rounds needed to win the match, 1-5 (0x398; 2 is the default)
--   round_time      round timer in seconds, 0 = no timer (0x39C)
--   netplay         1 online match, 0 local versus on one PC (0x304)
--   p1/p2_color     colour slot 0-23 (0x3BC / 0x428)
--   p1/p2_flags     the side's character select byte (0x3A8 / 0x414): 0x02 Stylish,
--                   0x04 button-profile flag, 0xC0 character-specific option
--   rounds_played   rounds played, 1-6 (0x840)
--   round_winners   2 bits per round, round 1 lowest: 0 side 1 won, 1 side 2 won, 2 draw
--   round_frames    frames of each round, 16-bit little-endian, rounds_played of them
--   match_frames    sum of round_frames (60 per second)
--
-- INSTANT: only the table definition changes, the rows are not rewritten.
ALTER TABLE replay_metadata
  ADD COLUMN IF NOT EXISTS stage TINYINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS bgm TINYINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS rounds_to_win TINYINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS round_time TINYINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS netplay TINYINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS p1_color TINYINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS p2_color TINYINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS p1_flags TINYINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS p2_flags TINYINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS rounds_played TINYINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS round_winners SMALLINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS round_frames VARBINARY(12) NULL,
  ADD COLUMN IF NOT EXISTS match_frames MEDIUMINT UNSIGNED NULL,
  ALGORITHM=INSTANT;
