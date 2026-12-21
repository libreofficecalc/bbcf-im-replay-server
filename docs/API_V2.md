# Replay database: API v2, faster queries, levels

Changes to the replay server (backend + front end). Built and tested on a local copy (MariaDB
11.8.6 like the server, the same table, indexes and 128 MB cache, 1.46 M replays from the
2026-11-14 dump).

## What changes

**Nothing breaks.** `/upload`, `/get_replays`, `/download/<file>` and the Dash page keep working
exactly as now. `/get_replays` lists its columns instead of `SELECT *`, so its answer stays the
same after the new columns are added (tested: identical JSON to the current code).

1. **New endpoints** (`backend/api_v2.py`, a Flask blueprint registered in `app.py`):

   | Endpoint | What |
   |---|---|
   | `GET /api/v2/replays` | replays by any combination of: player (Steam ID, either side or one side), name (any name the account used), character, opponent (Steam ID or name), opponent character, sides, result (win/loss of the searched side), winner side, min/max level of either side, match date range, upload date range, recorder. Sort newest / oldest / newest upload. Pages by cursor (`next_cursor`), `count=1` adds the number of matches. |
   | `GET /api/v2/players?q=` | accounts that used a name like it: latest name, every other name, replays, replays per character |
   | `GET /api/v2/players/<steamid>` | one player: names, per character replays, wins, highest and latest level, last played |
   | `GET /api/v2/characters/<c>/players` | who plays a character, by replays, level or last played (e.g. the best Ragna players) |
   | `GET /api/v2/players/<steamid>/replays?character=` | every replay of a player on one character in one answer, compact rows (what a bot build reads: one request instead of up to 400 pages) |
   | `GET /api/v2/filenames?after=` | every filename in order, 10,000 at a time (for mirrors) |
   | `GET/POST /api/v2/bundle` | up to 100 replay files by GET, 1,000 by POST, in one tar of the stored .gz files |
   | `GET /api/v2/stats/overview` | totals, replays per character and matchup, players by rank, matches per month (`stats.py`) |
   | `GET /api/v2/directory` | every player, sortable and filterable: the player list and every leaderboard in one |
   | `GET /api/v2/players/<steamid>/matchups`, `/history` | a player's record per matchup; rank and results over time |
   | `GET /api/v2/leaderboard` | the best players of a character, overall or against one character |

2. **Database** (`migrations/`, run in this order by `deploy/upgrade.sh`):
   - `001a_columns.sql`: columns `p1_level`, `p2_level` and the small summary tables
     (`players`, `player_names`, `player_characters`). Instant, no table rebuild.
   - `deploy/read_levels.py`: both players' ranks read from the replay files (only their first
     bytes), loaded 20,000 rows at a time.
   - `001b_indexes.sql`: indexes shaped for each kind of search, replacing four
     single-column indexes they start with. Online (`ALGORITHM=INPLACE, LOCK=NONE`): reads and
     uploads keep working.
   - `002_fill_summaries.sql`, `003_level_summaries.sql`, `004_stats.sql`, `005_uploads.sql`: the summary tables filled from the stored replays (a few minutes in all).
   - About a third of replays carry no level (both sides 0 in the file: player matches); those stay NULL.

   - `009_replay_header.sql` (2026-12-17): stage, music, both colours, Stylish flags, rounds to
     win, round timer, online/offline, rounds played, each round's winner and length, read from
     the replay header (`backend/replay_header.py`; layout in the mod repo,
     `docs/Decompilation/ReplayHeader.md`). Instant. `tools/backfill_header.py` fills the stored
     rows from their files (local copy: 1,461,586 rows in 30 min, every file found).
     `/api/v2/replays` returns them (`stage`, `bgm`, `p1_color`, `p2_color`, `p1_stylish`,
     `p2_stylish`, `rounds_to_win`, `round_time`, `netplay`, `match_frames`, `rounds`: one string,
     `"<winner>:<frames>,..."` per round, winner 1 or 2 and 0 for a draw, e.g. `"1:3510,2:2980,1:3011"`)
     and filters by `stage`, `rounds_to_win`, `netplay`. `rounds` is a string, not a JSON list,
     because the mod's replay list reader (`ReplayDb::ParseReplays`, in every released version)
     takes each row's values as scalars: a nested list made it drop the rest of the page.

3. **Uploads** record the levels and update the summary tables (a failure there never fails the
   upload).

4. **Front end fix (security):** the name box was pasted into the SQL
   (`p1 LIKE '%{p1}%'`): a name with a quote in it can run arbitrary SQL against the database.
   Now a parameter. Worth applying even without the rest.

5. **Server setting (biggest single speed-up, no code):** `innodb_buffer_pool_size` is the
   default 128 MB while the table and its indexes are ~920 MB, so most queries read the disk.
   The VM has 4 GB with ~2.4 GB free; 1 GB would hold everything:
   `/etc/mysql/mariadb.conf.d/50-server.cnf`, `[mysqld] innodb_buffer_pool_size = 1G`, restart
   MariaDB. Costs nothing.

## Speed (local copy, 128 MB cache like the server)

Milliseconds, cold cache (just restarted) / warm, on the local copy with the server's 128 MB
cache, measured while the PC was busy with other work (so real numbers should be lower).

| Question | Today (existing queries) | API v2 |
|---|---|---|
| a player's replays, page of 500 | 3,530 / 683 | 11 / 10 |
| a player's replays on one character, newest 100 | 2,896 / 4,414 | 132 / 69 |
| how many replays a player has on each character | 12,093 / 12,571 (36 queries) | 200 / 31 (one) |
| a character's replays, page 20 | 116,078 / 114,205 | ~1,500 / ~700 for any page |
| a character's replay count | 4,505 / 6,638 | 279 / 238 |
| name contains "heythan", first page | 5,951 / 4,396 | 3,949 / 470 |
| players whose name is like "heyth" | 6,718 / 7,175 | 326 / 144 |
| Ragna vs Kokonoe, both sides ranked 100+ | (no such filter) | 57 / 71 |

Why: pages continue from a cursor (no OFFSET); each kind of question reads one index in order
(the API names it: left alone the planner sometimes walks the whole table by date hoping to meet
a player's rows early: 10 s instead of 10 ms); the page is picked from the index alone and only
its rows are read (deferred join); opponent character, ranks and winner sit inside the indexes, so
those filters never read rows; names are looked up in a 28,000-row table, not 1.5 M replays.

**Bounded load.** Every v2 query stops after 5 seconds (`max_statement_time`) and answers 503
"add a player or a character" instead of keeping the database busy; counts stop at 10,000
("10,000+"). The website's queries get a 15 s limit and a message instead of running for
minutes (one of today's name searches ran 13 minutes on the local copy).

**Downloads.** `/download` sends the stored .gz as it is to clients that accept gzip (browsers,
the mod): no decompression on the server and ~4 KB instead of 64 KB per replay; clients that do
not ask get exactly what they get today. `/api/v2/bundle` sends up to 100 replays in one answer:
100 replays = 430 KB in one request instead of 6.5 MB in 100.

## Cost

No new services, no new storage worth mentioning (+~60 MB of indexes, three small tables). Every
v2 query reads an index range instead of scanning, so the database does less work than today for
the same questions. Rate limiting stays as it is (30 per minute per address).

## Bugs found in the current code (fixed here)

- Front end name box pasted into SQL (injection).
- A failed query left its connection open with an open transaction (no close on error, no
  autocommit): that transaction holds the table's metadata lock until the process ends, and a
  schema change waiting on it makes every later query wait too. Now autocommit and always closed.

## Player profile (2026-12-17, migration 010)

`GET /api/v2/players/<steamid>/profile[?character=c][&opponents=n]`: everything the player page
shows in one answer: names, games and win rate (on the character when one is given), every
character with its highest rank (the ranked level from the replays) and when it was first reached,
the highest rank overall with how many ranked players reached a higher one, the record against
each character (all games and ranked games), best and worst matchup (at least 20 games, 5 when
fewer than two matchups reach 20), the players met most (first 100 by games, max 300) and games
by hour of the day in UTC with the player's own UTC offset when they uploaded replays themselves.
The match history is `/api/v2/replays?player=<id>[&character=c]&sort=newest`.

**A player with nothing on the database** (2026-12-20): `/api/v2/players/<steamid>` and
`/api/v2/players/<steamid>/profile` answer **404** with
`{"error": "player_not_found", "message": "no replays of this player"}` when no replay of that
account was ever uploaded. Each kind of failure stays its own:

| Answer | Means |
|---|---|
| 200 + the profile | on the database (with `?character=c` they may have 0 games on it: still 200) |
| 404 + `"error": "player_not_found"` | not on the database: nobody with uploads on has played them online yet |
| 404 without that code | the endpoint is missing (an older server) |
| 500 / 503 + `"error": "..."` | the database failed or the query ran too long |

Servers before this answered the same 404 as an HTML page (`<p>no replays of this player</p>`);
the mod and the website treat a 404 carrying that text as "not found" too, so either server works.

`GET /api/v2/capabilities`: `{"player_profile": 1}` (more flags since: see migration 012 below). The mod asks it before using the profile;
a server without it answers 404 and the mod keeps its older profile.

`migrations/010_player_profile.sql` (undo: `undo_010.sql`): two summary tables, filled once from
the replays and kept current by every upload (`record_summaries`):
- `player_opponents` (account, character, opponent account: games, wins, last played): 376k rows,
  ~27 MB on disk. Matches between two Steam accounts only, never an account against itself.
- `player_hours` (account, character, UTC hour: games): 161k rows, ~13 MB on disk. Only matches
  whose UTC time is known (`recorder_tz` set, migration 006).
Fill on the local copy (1.46 M replays, 1 GB cache, another job writing the table at the same
time): 383 s for both. Online (the replays are only read).

Speed on the local copy, warm cache: 15-45 ms per profile (all characters or one), the largest
accounts (12,500 replays) included; the first hit on a cold cache up to ~1 s.

### Faster profile (2026-12-17, migration 011)

Measured end to end with headless Edge (DevTools network timing, browser cache off) on the local
copy, whose disk is slow when cold (~50-350 ms per random page read under load; the server's SSD
is far faster, so cold numbers there are smaller, but the shape is the same):

| | before | after |
|---|---|---|
| calls to open a profile | 6-14 (profile, history, replays, Steam names x3-10) | 1 on first paint (profile), +1 match history when it comes into view, Steam names only for the ones not stored yet |
| cold: profile + rank chart | 0.95 s + 2.5 s (history read the replay indexes) | 0.64 s server, both in one answer |
| cold: Steam names | 1-10 s per call (the request itself asked Steam) | < 0.1 s (stored ones answered at once; Steam asked in the background) |
| cold: match history (30) | 5.3 s, 503 "could not load" | 4.0 s (30 row reads; lazy, below the fold) |
| cold: a matchup's replays | 5.0 s, 503 | count from the summaries; a 503 is asked again (twice) and the retry, now cached, answers |
| warm page ready | 0.65-0.85 s, 6 calls | 0.8 s, 3 calls |

What changed:
- `migrations/011_player_rank_days.sql` (undo: `undo_011.sql`): `player_rank_days` (account,
  character, UTC day: games, wins, last rank of the day and when, highest rank of the day and the
  first time at it), 356k rows / 18 MB, filled from the covering player indexes (24 min on the
  local copy under load) and kept current by `record_summaries`. `/history` and "first reached"
  read it instead of a player's whole range of the replay indexes.
- `/profile` also returns `rank_history` (the chart of the chosen / highest-ranked / most played
  character, same format as `/history`; dropped 2026-12-18, see "Rank over time" below) and `steam` (stored Steam names and avatars of the player
  and the opponents listed).
- The rank standing ("Top 3% of ...") comes from per-rank counts worked out at most every 10 minutes
  per worker, not a 61k-row pass per profile.
- `/api/v2/steam` never waits for Steam: unknown accounts are "pending" and one background thread
  per worker asks Steam within the same per-minute budget.
- `/api/v2/replays?count=1` for a player alone, on a character, against a character or against
  one account takes the count from the summaries instead of a second pass over the replays.
- A database timeout is a 503 on every blueprint (was a 500 outside `api_v2`). The website and the
  mod ask again twice on a 503.
- `Server-Timing: app;dur=<ms>` on every `/api/v2` answer.

## Rivalries, match settings, favourites (2026-12-18, migration 012)

`migrations/012_rivalries_and_tastes.sql` (undo: `undo_012.sql`), after 009 and 010. Two summary
tables, kept current by every upload (`api_v2.record_summaries`):

- `player_rivalries`: the pairs of accounts with at least 50 games against each other
  (`RIVALRY_MIN_GAMES`), `a < b`, games, each side's wins, last game. Only the pairs the overview
  can show: every pair would be ~137k rows on the local copy (and ~180 MB on the server, the
  profile work measured); this is 4,553 rows, 0.4 MB. Filled from `player_opponents` in seconds;
  an upload counts a pair up, or adds it when `player_opponents` says it just reached 50.
- `player_tastes`: per account (0 = every player without a Steam ID) and match setting of the
  replay header, games: kind 1 stage, 2 music, 3 colour per character, 4 online / local, 5
  Stylish per character. 860,921 rows, 18.5 MB on the local copy. The fill reads the replay table
  once: 13 minutes on the local copy (1.46M rows, a cold disk); it runs online.

Endpoints:

- `GET /api/v2/stats/rivalries?limit=10` (max 100): `{"rivalries": [{"a", "b", "a_name",
  "b_name", "a_character", "b_character" (the one each used most against the other), "games",
  "a_wins", "b_wins", "last_played"}], "pairs", "min_games", "steam"}`. 25-80 ms. The replays of a
  pair: `/api/v2/replays?player=<a>&opponent=<b>`.
- `/api/v2/stats/overview` adds `stages` (`[stage id, matches]`), `music` (`[bgm id, matches]`),
  `colours` (`[character, colour slot, appearances]`), `online_matches`, `local_matches`,
  `stylish` (`[character, Stylish, Technical]`). Building the overview (once an hour) takes 3.9 s
  instead of 2 s: the extra second and a half is the sum over `player_tastes`.
- `/api/v2/players/<id>/profile` adds `tastes`: `[[kind, k1, k2, games]]`, most played first
  (kinds as above: stage k1, music k1, colour k1 = character and k2 = slot, online k1 = 1 / 0,
  Stylish k1 = character and k2 = 1 / 0). One indexed read of the player's rows (~40 for most).
- `/api/v2/capabilities`: `{"player_profile": 1, "match_settings": 1, "rivalries": 1, "tastes": 1}`.
  The mod shows the new parts only when the server says it has them.

The names of stages and music are the mod's (`src/Game/StageCatalog.cpp`,
`src/Audio/MusicCatalog.cpp`); `tools/make_game_data.py` writes them to
`frontend/web/gamedata.js` with the stage pictures (`frontend/web/img/stages/<id>.webp`, the game's
stage select art, ~17 KB each).

## Mod version of each replay (2026-12-18, migration 013)

From mod 9.0 on, an upload carries the version of the mod that recorded it in the
`X-BBCF-IM-Version` request header (`9.0`, `9.0.1`). The 64 KiB body is unchanged, so the
current production code (which reads only `request.data`) and every older mod keep working. The
mod has one upload path and it sends the replay the game has just recorded, so the running
version is the recording version; a mod that some day uploads old files from disk must not send
the header for them.

- `migrations/013_im_version.sql` (undo: `undo_013.sql`): `replay_metadata.im_version SMALLINT
  UNSIGNED NULL` (instant), stored as `major * 1000 + minor * 10 + patch` (9.0 = 9000, 9.0.1 =
  9001, 9.10 = 9100), and `im_version_days (day, im_version, uploads)`, one row per UTC day and
  version, counted by every stored upload. No backfill: NULL means not sent (every replay from
  before, every mod before 9.0).
- `backend/im_version.py`: the header is accepted only as `[v]<major>.<minor>[.<patch>]` (major
  9-64, minor 0-99, patch 0-9, at most 16 characters); anything else is stored as NULL. Reading
  it never fails an upload, and a failed `im_version_days` count never undoes the other summaries.
- `/api/v2/replays` rows (every endpoint that returns them) add `im_version`: `"9.0"` or null.
- `GET /api/v2/stats/im_versions?days=90` (1-3650): `{"since", "versions": [{"version",
  "replays"}], "days": [{"day", "version", "replays"}]}`, newest version first. One replay counts
  once (the first upload of a match; the opponent's copy of the same match is not stored again).
  Reads only `im_version_days` (a few rows per day). Deploy order: the migration before the code
  (the new code writes the column on every upload).

## Searchable rivalries, more replay filters (2026-12-18, migration 014)

- `GET /api/v2/stats/rivalries` also takes `q` (a name part, 2+ characters: the pairs with a player
  who used it, that player put on the left), `sort=games|player|record|opponent|last` (record = the
  left player's share of the wins), `order=asc|desc` and `offset` (max 5000). Each pair adds
  `rank` (its place by games, the "#" column whatever the order); the answer adds `matched` (the
  pairs this `q` lists). 10-80 ms locally (a name search reads that player's pairs only).
- `/api/v2/replays` also filters `stylish=0|1` (the searched side's controls; with no player,
  name or character: 1 = either side played Stylish, 0 = neither), `round_time=<seconds>` (0 = no
  timer) and `recorder_name=<name part>` (who uploaded it, any name the account used).
- Fixed: a player's count (`count=1`) was read from the summaries even with `stage`,
  `rounds_to_win` or `netplay` set, so the page showed the player's total instead of the
  filtered number.
- `/api/v2/capabilities` adds `"rivalry_search": 1, "replay_filters": 2`; the mod shows the
  search, the sorting and the new filters only when the server says it has them.
- `migrations/014_rule_indexes.sql` (undo: `undo_014.sql`): indexes on (rounds_to_win, round_time,
  upload_datetime_) and (netplay, stage, upload_datetime_). Without them a rare rules value (a
  60 s timer) or local versus on one stage reads the whole table and can hit the 5 s statement
  limit on a cold cache. Not applied to the local copy yet.

## Rank over time, match by match (2026-12-18)

The profile's chart is one line through every ranked match (it was two lines over stretches of
days from `player_rank_days`: the last rank and the highest rank of each stretch).

- `GET /api/v2/players/<steamid>/rank_series[?character=<n>]`: every match where the player's own
  rank is in the replay, oldest first, as columns: `t0` (unix time of the first, UTC), `dt`
  (seconds since the match before), `lv` (their rank), `oc` / `ol` (the opponent's character and
  rank, 0 unknown), `w` (a "1"/"0" string, won), and without `character` also `ch` (their
  character). Gzip when asked (the mod's WinHTTP and every browser do). Read from the covering
  player indexes (`idx_pN_player` per character, `idx_pN_steam_date` for all), no table rows and no
  new index or summary.
- Measured locally: Kam (8,828 ranked matches) 144 KB / 23.6 KB gzip, 45-55 ms on the server
  warm (Kokonoe alone: 7,840, 105 KB / 20.9 KB, 27-32 ms); the 12k-replay account (11,342) 189 KB /
  29.8 KB, 38-43 ms. Cold: 29-61 index pages, 0.7-4.7 s on this disk (~45 ms per random page
  read here; the server's SSD reads them in a few ms each); the query alone is 13-19 ms warm.
- `/profile` no longer returns `rank_history` (it cost a `player_rank_days` read on every profile).
  `/history` stays for mod builds from before this change. `player_rank_days` stays: "first
  reached" (the highest rank's date, per character) reads it.
- `/api/v2/capabilities` adds `"rank_series": 1`; the mod draws the new chart only then.

## Rollout

`deploy/README.md`: `deploy/make_package.sh` builds one archive; on the server `sudo bash
upgrade.sh` backs up the table and the files it replaces, then asks before each step (with what it
does and what it costs), remembers finished steps if stopped, and `upgrade.sh --undo` puts the
code, the settings and the database back as they were. About 30 minutes, the site up throughout
apart from a few seconds per service restart. Backend: `gunicorn -w 2 --threads 8` lets downloads go
on while a slow query runs (today 2 workers, so two slow queries stop every download).

## Tests (`tests/`)

`tests/test_api.py` against the local copy:
1. 62 random combinations of every filter, every page followed by cursor, compared row by row
   (and in order) with the same filter worked out in Python over all 1.46 M replays; counts too.
2. Players, per-character summaries (25 random players against a full recount), filename walk.
3. `/get_replays` answers compared with the current server code on the same database.
4. Upload: a replay removed and uploaded again comes back identical plus its ranks; summaries
   move by exactly one; the same upload again changes nothing.
5. Downloads: plain download byte-identical to the current code; gzip download decodes to the
   same bytes; bundles hold exactly the stored files; bad names and lists over 100 refused.
The timings above were measured on the local copy with the server's 128 MB cache.
