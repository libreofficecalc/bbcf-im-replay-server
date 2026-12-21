# Replay server upgrade

Faster searches, each player's rank stored with their replays, player and statistics pages
(`/api/v2/...`), and two bug fixes. Everything that works today keeps answering exactly the same:
`/upload`, `/get_replays`, `/download` and the website (tested route by route on a full copy of
the database). The mod uses the new API only when it is there; it keeps working either way.

## Run it

Copy this folder to the server, then:

```
sudo bash upgrade.sh
```

That's all. Each change is shown with why it's done and what it costs, and asked one by one;
answer `n` to skip any of them. To make every change without being asked:

```
sudo bash upgrade.sh --all
```

It takes about 30 minutes, most of it reading the ranks out of the replay files. The
site stays up throughout, apart from a few seconds whenever a service restarts.

If anything stops it, run it again: finished steps are remembered and skipped. A log, the
backups and that memory are in `/root/replay-server-upgrade`.

## What it asks

| # | Change | Why | Cost |
|---|---|---|---|
| 1 | Back up the replay table | to put it back if anything goes wrong | ~1 min, ~100 MB of disk |
| 2 | Database cache 128 MB -> 1 GB | the table and its indexes are ~920 MB, so most searches read from disk. With 4,000 uploads coming in, a search took 20.5 s with 128 MB and 3.9 s with 1 GB | MariaDB restarts (~10 s). No cost: memory the server already has (~2.4 GB free) |
| 3 | Rank columns + small summary tables | where the ranks and the player summaries go | instant |
| 4 | New code | the new API and statistics; uploads store ranks; fixes an SQL injection in the website's name box and connections left open after a failed query | services restart (a few seconds) |
| 5 | Backend: 4 workers (was 8 threads per worker until 2026-12-06: threads never time out a stalled upload, and the backend stopped answering after ~23 hours) | today 2 slow searches stop every upload and download until they finish | backend restarts (a few seconds), ~150 MB |
| 6 | Read the ranks from the stored replay files | the ranks of replays uploaded before today (new uploads store theirs from step 4 on) | ~20 min reading files at the lowest disk/CPU priority, ~2 min writing |
| 7 | Search indexes | a character's replays page 20: 114 s -> 0.7 s; a player's replays per character: 12.6 s -> 0.03 s | online, ~3 min, +60 MB |
| 8 | Work out the summaries | player pages, leaderboards and statistics read these small tables instead of the 1.4 M replays | online, ~2 min |

Then it checks the old routes and the new ones and prints how long each answer took. The new
`/api/v2` searches answer from step 7 on (the mod uses the old routes until then).

The new code needs step 3 and the summaries need step 6; skipping 1, 2 or 5 changes nothing else.
The ranks are read before the indexes are built on purpose: the other way round, every rank
written would update ten indexes one row at a time (days instead of minutes).

Timings above are from a full rehearsal on a copy of this database (1.46 M replays), from the
current code to the end, checked against a recount of every rank from the files.

## What it changes on the server

- `backend/`: `app.py` and `models.py` replaced, `api_v2.py` and `stats.py` added.
  `frontend/alt_front.py` replaced. Before replacing anything it checks the files are the versions
  this was made from (commit `6b986e8`), and stops to ask if one was changed since.
- `/etc/mysql/mariadb.conf.d/99-replay-server.cnf` (step 2: one setting).
- `/etc/systemd/system/bbcf-backend.service.d/replay-upgrade.conf` (step 5: the same start
  command with `-w 4 --timeout 30`).
- Database `test_db`: two columns and new indexes on `replay_metadata`, and new small tables
  (`players`, `player_names`, `player_characters`, `player_matchups`, `stats_cache`,
  `activity_months`, `activity_days`).

No new services, no new packages, no open ports, no credentials stored anywhere.

## Stages two and three and the exact times in one run: `deploy_unified.sh`

The three sections below (second stage, third stage, exact match times, plus migration 014) are
done by one script, in an order that reads the replay files once: `deploy/DEPLOY_CHECKLIST.md`
says how to run it (`--dry-run` first, then `--yes`), what to expect and how long each step takes.
It backs up the whole database first, skips what is already done, stops at the first error and
writes the rollback commands to `/root/replay-server-unified/ROLLBACK.txt`. The sections below
stay as the reference for what each step does.

What third-party sites read keeps answering as before: `tests/compat_old_routes.py` asks the
server before and after the deploy the same 71 questions (`/get_replays` with every filter,
`/download`, `/upload`, the first stage's `/api/v2`, the old page's addresses) and compares the
answers. `/get_replays` and the old page still give `datetime_` as the recorder's clock (the
column itself is UTC from 006 on); the old page's data calls also answer at the root. What
differs, on purpose: the root is the new website, unknown paths there are a 404, `/api/v2` times
are UTC (with `recorder_tz`), `/api/v2/players/<id>/history` is one point a day, and error bodies
(404 player, 500 database error) are JSON instead of Flask's HTML page, with the same status.

## Second stage: UTC match times and the new website (not deployed yet)

Everything after the first stage (`upgrade.sh`) is in this repository but not on the server: match
times in UTC, Steam names and avatars, the new website at the site's address (the old table page
moves to `/legacy/`), and the index the website's default order needs. Order matters: the
database first, the code last (the new code reads the new columns and tables).

1. Back up first: `mariadb-dump test_db > /root/pre_stage2.sql`, and a tar of the service's
   `backend/` and `frontend/` folders.
2. Database, all online (`mariadb test_db < file`):
   - `migrations/006_utc_times.sql`: two columns and the `recorder_tz` table (instant).
   - `migrations/007_steam_profiles.sql`: the `steam_profiles` table.
   - `migrations/008_upload_index.sql`: the index for "newest upload first" with no filter. It
     reads the whole table (the first stage's indexes took about 30 s on the server; more than
     10 minutes on a slow disk); the site keeps working meanwhile. Without it that order answers "this search takes
     too long".
3. Code: `backend/` (`app.py`, `models.py`, `api_v2.py`, `stats.py`, `steam_profiles.py`,
   `web.py`), `frontend/alt_front.py`, `frontend/website.py` and the whole `frontend/web/` folder.
   Restart both services.
4. `python3 tools/backfill_utc.py --dry-run`, then without `--dry-run`: works out every recorder's
   time zone and moves the old match times to UTC (rows imported before 2026-02 have no usable
   upload time and stay on the recorder's clock). Uploads arriving meanwhile are converted by the
   new `app.py` itself.
5. Check: `/api/v2/replays?limit=1` has `recorder_tz`; `/api/v2/replays?limit=50&sort=uploaded`
   answers in well under a second; the site's address opens the new website, `/legacy/` the old page.

Undo: put the backed-up code back and restart first (the new code writes UTC times), then
`undo_008.sql` and `undo_006.sql` (it moves every match time back to the recorder's clock, kept in
`datetime_recorder`). 007's table can stay: the old code never reads it.

## Third stage: replay header, profiles, rivalries (not deployed yet)

Everything after the second stage, merged on `local/unified`: what each replay file says about its
match (stage, music, colours, rules, rounds), player profile pages, the overview's rivalries and
match-setting statistics, the seasonal looks and the colour pictures. The migrations go in number
order, the database before the code (the new code reads the new columns and tables):

1. Back up first: `mariadb-dump test_db > /root/pre_stage3.sql`, and a tar of `backend/` and
   `frontend/`.
2. `migrations/009_replay_header.sql`: the header columns (instant).
3. `python3 tools/backfill_header.py --dry-run`, then without `--dry-run`: reads every stored
   file's header into those columns (local copy: 30 minutes). It must run before 012, whose fill
   counts those columns. The match times are a separate step after the code (next section).
4. `migrations/010_player_profile.sql` (needs 006's `recorder_tz`), then
   `migrations/011_player_rank_days.sql`: the profile's summary tables (a few minutes each).
5. `migrations/012_rivalries_and_tastes.sql`: rivalries (seconds) and match-setting favourites (one
   read of the replay table: 13 minutes on the local copy). Online.
   Then `migrations/013_im_version.sql`: the mod version column (instant) and its small daily
   table. It must run before the code below, which writes that column on every upload.
6. Code: `backend/` (`app.py`, `models.py`, `api_v2.py`, `stats.py`, `steam_profiles.py`,
   `web.py`, `replay_header.py`, `im_version.py`), `frontend/website.py` and the whole `frontend/web/` folder
   (with `gamedata.js`, `img/colors/` and `img/stages/`). Restart both services.
7. Check: `/api/v2/capabilities` lists `player_profile`, `match_settings`, `rivalries`, `tastes`;
   `/api/v2/stats/rivalries` answers; a replay row has `stage` and `p1_color`.

Uploads that arrive between step 5 and step 6 are not counted in 012's tables (the old code does
not know them); running step 5 again after step 6 counts everything (its INSERTs replace the
counts). Undo: the old code back first, then `undo_013.sql`, `undo_012.sql`, `undo_011.sql`, `undo_010.sql`,
`undo_009.sql`, in that order.

## Exact match times (after the third stage)

Every replay file stamps the match end twice: in UTC and on the recorder's own clock. Their
difference is the recorder's exact UTC offset (the mod repo's `docs/Decompilation/ReplayHeader.md`).
Migration 006 had to estimate that offset from the upload time; on the local copy the estimate was
wrong for 254,869 (17%: mostly 60 min, summer time, or 15 min, the round-up) and unknown for
429,593 (29%) of the 1.46 M older replays. The third stage's `app.py` already stores the exact
time of every new upload; this corrects the stored ones and rebuilds what is counted by match time. Rehearsed on the local copy (1.6 M rows) on 2026-12-18.

When: after the whole third stage (the code of its step 6 must be live, so every replay uploaded
while the files are read is either read or already exact), and after the second stage's
`tools/backfill_utc.py` (which fills `datetime_recorder`). Never run `backfill_utc.py --redo`
afterwards: it would put the estimates back.

1. Back up the time columns and the summaries (seconds to minutes, ~250 MB):
   ```
   mkdir -p /root/times-backup && cd /root/times-backup
   mariadb test_db -e "SELECT filename, datetime_, recorder_tz, datetime_recorder FROM replay_metadata" | gzip -1 > times_columns.tsv.gz
   mariadb-dump --single-transaction test_db activity_months player_hours player_rank_days player_names players \
     player_characters player_matchups player_opponents player_rivalries recorder_tz stats_cache | gzip -1 > summaries.sql.gz
   mariadb-dump test_db recorder_tz > recorder_tz.sql
   ```
2. From the app folder, in `tmux` or `screen` (it runs for a while; if it stops, run it again and it
   goes on where it stopped):
   ```
   nice -n 19 ionice -c3 python3 tools/backfill_header.py --times-only --dry-run --limit 20000
   nice -n 19 ionice -c3 python3 tools/backfill_header.py --times-only
   ```
   The dry run prints how many of those rows would move and by how much. The real run first reads
   every file (only the first 2 KB of each; nothing written to the replay table yet) and keeps a
   work table `backfill_times`, then corrects the rows that differ, then sets each recorder's
   offset in `recorder_tz` from their latest match. It never takes a time from a file that is
   missing, unreadable, fails the header checksum, has two stamps that disagree, does not match
   the row's recorder clock, or claims a time before 2016 or after its own upload: those rows keep
   what they have. (Local copy: 315 failed the checksum and 519 had an implausible clock, of 1.6 M;
   87 rows still have no known zone.)
   Measured on the local copy: 31 min reading (1.6 M files, ~850/s, a disk image on a hard disk
   shared with other work), then 10 min writing 684,462 corrected rows (1 min comparing, 2.5 min
   writing, 5 min building the indexes again). The server read the 1.46 M files for the ranks
   in ~20 minutes (first stage, step 6), so expect 20-30 minutes for the read, and built the first
   stage's indexes in ~30 s, so expect a few minutes for the write (plan for 10).
   **During the write** (the last minutes only) the eleven search indexes that hold `datetime_` are
   dropped and built again: rewriting the times under them goes about one row per second (days),
   without them ~3,200 rows/s. Meanwhile (7.5 min on the local copy) the website's player and
   character searches answer "database error" (they name those indexes); everything else, uploads
   and downloads keep working. If the script stops in that window, run it again: it finishes the
   rows and builds the indexes back from `tools/backfill_times_indexes.sql` (written before they
   are dropped).
3. Rebuild every summary counted by match time and clear the statistics cache (online;
   local copy: 7 min with a cold cache, 1 min warm; the longest transaction, `player_rank_days`,
   holds its table 16 s warm):
   ```
   mariadb test_db < tools/rebuild_time_summaries.sql
   ```
   It refills `activity_months`, `player_hours` and `player_rank_days`, recomputes the
   last-played dates (and latest name and rank) in `players`, `player_names`,
   `player_characters`, `player_matchups`, `player_opponents` and `player_rivalries`, and empties
   `stats_cache`. Counts in those tables do not change; `player_hours` grows by every match whose
   zone was unknown before. It also corrects what the second stage's `backfill_utc.py` moved
   without recounting (the first stage's months and last-played dates).
4. Check: `SELECT COUNT(*) FROM replay_metadata` and the
   sum of `activity_months.matches` are equal; a player's profile shows "Play times"; the
   overview's matches per month add up to the replay count. (Running step 2 again corrects 0 rows,
   but reads every file again.)

Undo (only the times; the summaries follow from them):
```
python3 tools/backfill_header.py --restore /root/times-backup/times_columns.tsv.gz
mariadb test_db < tools/rebuild_time_summaries.sql
mariadb test_db < /root/times-backup/recorder_tz.sql
```
`--restore` puts `datetime_` and `recorder_tz` back for every row in the backup, the same way
(indexes dropped for the write), so it takes about as long as the write above. Replays uploaded
after the backup are not in it and keep their (exact) times. `summaries.sql.gz` is the last resort
(restoring it instead of rebuilding loses the counts of every upload since the backup).

## Undo

```
sudo bash upgrade.sh --undo
```

It asks for each part: the old code, the threads setting, the cache setting, and last the database
(columns, indexes and tables removed, old indexes back; online). The old code also works with the
new database in place, so putting the code back alone is enough to be exactly as before.

## If the database is not reachable as root

The script runs `mariadb test_db` as root (the Debian default lets root in without a password).
If that fails it stops before changing anything; give it the login instead:

```
sudo MYSQL_CMD="mariadb -u root -pPASSWORD" DUMP_CMD="mariadb-dump -u root -pPASSWORD" bash upgrade.sh
```

## If the server is set up differently

The script expects the app in `/root/flask_app/bbcf-im-replay-server`, the database `test_db`,
the backend answering on `http://127.0.0.1:5000` and the systemd services `bbcf-backend` and
`bbcf-frontend`. It checks all of these before changing anything and stops with the setting to
use if one does not match:

```
sudo APP_DIR=/path/to/app DB_NAME=test_db BACKEND_URL=http://127.0.0.1:5000 \
     BACKEND_UNIT=backend-service FRONTEND_UNIT=website-service bash upgrade.sh
```
