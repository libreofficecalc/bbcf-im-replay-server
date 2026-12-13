-- "Newest first (by upload time)" with no filter (2026-12-13): the website's and the mod's default order.
--
-- The v2 search orders by (upload_datetime_, filename). idx_sort is (upload_datetime_, datetime_):
-- its rows are not in that order, so an unfiltered upload-order page sorted the whole table
-- (1.3 M rows, past max_statement_time: "this search takes too long"). A secondary index carries
-- the primary key (filename) after its own columns, so (upload_datetime_) alone is that order, the
-- way idx_datetime serves the play-time order. Built online (the table stays readable and writable).
ALTER TABLE replay_metadata
  ADD KEY IF NOT EXISTS idx_upload (upload_datetime_),
  ALGORITHM=INPLACE, LOCK=NONE;
