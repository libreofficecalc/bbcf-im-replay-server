-- Indexes for the Replays page's rarer filters (2026-12-18): the rules of the match (rounds to
-- win, round timer) and where it was played (online / one PC, stage). Without them a search for a
-- rare value (a 60 s timer: 72 of 1.46M replays locally; local versus on one stage) reads the
-- whole table and runs into the 5 s statement limit; with them it is an index range read.
-- Undo: undo_014.sql. Online: InnoDB adds them without locking the table (ALGORITHM=INPLACE),
-- a few minutes each on the local copy. Run after 009 (the header columns).
--
-- NOT applied to the local copy yet (2026-12-18): another import was refreshing replay_metadata.
ALTER TABLE replay_metadata
  ADD INDEX IF NOT EXISTS idx_rules (rounds_to_win, round_time, upload_datetime_),
  ADD INDEX IF NOT EXISTS idx_netplay_stage (netplay, stage, upload_datetime_),
  ALGORITHM=INPLACE, LOCK=NONE;
