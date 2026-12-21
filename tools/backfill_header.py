"""Fills the replay-header columns (migrations/009_replay_header.sql) of the replays already stored,
from their files in the upload folder, and makes their match times exact.

    python3 tools/backfill_header.py                 every row: the header columns
    python3 tools/backfill_header.py --limit 50000   stop after that many rows (run again to go on)
    python3 tools/backfill_header.py --dry-run       read and count, write nothing
    python3 tools/backfill_header.py --times         the header columns and the exact match times
    python3 tools/backfill_header.py --times-only    only the exact match times (header columns done)
    python3 tools/backfill_header.py --restart       forget where an interrupted run stopped
    python3 tools/backfill_header.py --restore times_columns.tsv.gz
                                                     undo: puts datetime_ and recorder_tz back as a
                                                     backup has them (filename, datetime_, recorder_tz
                                                     tab-separated, a header line first, as
                                                     `mariadb -e "SELECT ..."` writes them)
    ... --keep-indexes                               with --times / --restore: write the times under
                                                     the search indexes instead of dropping them (only
                                                     for a few rows: ~1 row/s on the local copy)

Header columns: rows are walked in filename order from a cursor kept in backfill_header.cursor
(backfill_times.cursor with --times; current directory), so an interrupted run goes on where it
stopped. Only the first 0x8CC bytes of each stored .gz are decompressed. A row whose file is
missing, or whose header holds values the game cannot write, keeps NULL (nothing is guessed).
Files are read by a few threads: on a disk the time is the seeks, not the parsing.

Match times (--times / --times-only). Every replay stamps the match end twice: as Unix time (UTC)
and as the recorder's local date and time (replay_header.match_time); their difference is the
recorder's exact UTC offset. Migration 006 estimated that offset from the upload time instead
(tools/backfill_utc.py), wrong or unknown for many rows. Two phases:

1. Read: each file's verdict goes into the work table backfill_times (filename, status, utc, tz),
   one batch per commit, resumable from the cursor. A time is only taken from a file that is
   whole and agrees with itself and with the row:
     0 ok
     1 no file                       4 the two stamps do not make a real time zone
     2 file unreadable / too short   5 the file's local time is not the row's recorder clock
     3 header checksum wrong         6 implausible clock (before 2016, or after the upload)
   Any status but 0: the row keeps what it has.
2. Write (once the whole table was read): the rows whose datetime_ or recorder_tz differ from
   the file get datetime_ = the file's UTC time and recorder_tz = its offset; datetime_recorder
   (the recorder's clock) is kept, filled from datetime_ if a row never had it. Short commits by
   primary key; running it again changes nothing. Then recorder_tz (the table) takes each
   recorder's offset of their latest exact match. The work table is dropped at the end.

After a --times run the summaries bucketed by match time are stale: run
tools/rebuild_time_summaries.sql (deploy/README.md, "Exact match times").
Undo: deploy/README.md, same section.
"""
import collections, concurrent.futures, datetime, gzip, os, struct, sys, time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "backend"))
import mariadb
from credentials.config import Config

# The server's config gives the folder relative to the backend's working directory
# ("../replays"); this tool runs from the deploy's work folder, so resolve it against backend/.
_BACKEND_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "backend")
UPLOAD_DIR = Config.UPLOAD_FOLDER if os.path.isabs(Config.UPLOAD_FOLDER) \
    else os.path.normpath(os.path.join(_BACKEND_DIR, Config.UPLOAD_FOLDER))
from replay_header import parse_header, match_time, HEADER_SIZE
from models import HEADER_COLUMNS

BATCH = 2000
THREADS = int(sys.argv[sys.argv.index("--threads") + 1]) if "--threads" in sys.argv else 8
WRITE_BATCH = 5000
EARLIEST = datetime.datetime(2016, 1, 1)     # BBCF came out in late 2015 (arcade), 2017 on Steam
UPLOAD_SLACK = datetime.timedelta(minutes=10)   # a match cannot end after its own upload
STATUS = {0: "ok", 1: "no file", 2: "unreadable", 3: "checksum wrong", 4: "stamps disagree",
          5: "file clock != row clock", 6: "implausible clock"}
KEEP_INDEXES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "backfill_times_indexes.sql")


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


dry = "--dry-run" in sys.argv
times_only = "--times-only" in sys.argv
times = "--times" in sys.argv or times_only
header = not times_only
keep_indexes = "--keep-indexes" in sys.argv
DROP_INDEXES_MIN = 2000   # more rows to correct than this: the date indexes go while they are written
limit = int(arg("--limit", "0")) or None
restore = arg("--restore")
if restore:
    times, header = True, False
CURSOR_FILE = "backfill_times.cursor" if times else "backfill_header.cursor"


def read_header(fname):
    path = os.path.join(UPLOAD_DIR, fname + ".gz")
    try:
        with gzip.open(path, "rb") as f:
            return f.read(HEADER_SIZE)
    except FileNotFoundError:
        return None
    except (OSError, EOFError):
        return b""   # unreadable: counted apart, row stays NULL


def checksum_ok(data):
    """the game's seal: the ones'-complement 16-bit sum of 0x008..0x397 is 0xFFFF"""
    s = sum(w for (w,) in struct.iter_unpack("<H", data[0x8:0x398]))
    while s >> 16:
        s = (s & 0xFFFF) + (s >> 16)
    return s == 0xFFFF


def time_verdict(data, clock, uploaded):
    """(status, utc, tz): status 0 and the exact time, or why the file's time is not used"""
    if data is None:
        return 1, None, None
    if len(data) < HEADER_SIZE:
        return 2, None, None
    if not checksum_ok(data):
        return 3, None, None
    utc, tz = match_time(data)
    if utc is None:
        return 4, None, None
    if clock is not None and utc + datetime.timedelta(minutes=tz) != clock:
        return 5, None, None
    # rows imported before 2026-02 have upload_datetime_ = the recorder's clock: no upload time to check against
    if utc < EARLIEST or (uploaded is not None and uploaded != clock and utc > uploaded + UPLOAD_SLACK):
        return 6, None, None
    return 0, utc, tz


def connect():
    return mariadb.connect(host=Config.DB_HOST, port=getattr(Config, "DB_PORT", 3306), user=Config.DB_USER,
                           password=Config.DB_PASSWORD, database=Config.DATABASE)


def retrying(conn, work):
    """work(cur) then commit; waits out a long statement elsewhere (a summary rebuild) holding the rows"""
    cur = conn.cursor()
    for attempt in range(360):
        try:
            work(cur)
            conn.commit()
            return
        except mariadb.OperationalError as e:
            conn.rollback()
            if "Lock wait timeout" not in str(e) and "Deadlock" not in str(e) or attempt == 359:
                raise
            print("rows locked, waiting:", e, flush=True)
            time.sleep(10)


conn = connect()
cur = conn.cursor()
if "--restart" in sys.argv:
    if os.path.exists(CURSOR_FILE):
        os.remove(CURSOR_FILE)
    if times and not dry:
        cur.execute("DROP TABLE IF EXISTS backfill_times")
cursor = open(CURSOR_FILE).read().strip() if os.path.exists(CURSOR_FILE) else ""
if times and not dry:
    cur.execute("CREATE TABLE IF NOT EXISTS backfill_times (filename VARCHAR(255) NOT NULL PRIMARY KEY, "
                "status TINYINT NOT NULL, utc DATETIME NULL, tz SMALLINT NULL) ENGINE=InnoDB")
    conn.commit()

sets = ", ".join(f"{c} = ?" for c in HEADER_COLUMNS)
update = f"UPDATE replay_metadata SET {sets} WHERE filename = ?"
stage = "REPLACE INTO backfill_times (filename, status, utc, tz) VALUES (?, ?, ?, ?)"
seen = parsed = missing = bad = partial = 0
verdicts = collections.Counter()
dry_moves = collections.Counter()
t0 = time.time()
pool = concurrent.futures.ThreadPoolExecutor(THREADS)

# ---- phase 1: read every file (or the backup to put back) ----
finished = False
if restore and not dry:
    cur.execute("TRUNCATE backfill_times")
    with (gzip.open if restore.endswith(".gz") else open)(restore, "rt") as f:
        cols = f.readline().rstrip("\n").split("\t")
        fi, di, zi = cols.index("filename"), cols.index("datetime_"), cols.index("recorder_tz")
        chunk = []
        for line in f:
            v = line.rstrip("\n").split("\t")
            dt = None if v[di] == "NULL" else datetime.datetime.strptime(v[di], "%Y-%m-%d %H:%M:%S")
            chunk.append((v[fi], 0, dt, None if v[zi] == "NULL" else int(v[zi])))
            if len(chunk) >= 20000:
                retrying(conn, lambda c: c.executemany(stage, chunk))
                seen += len(chunk)
                chunk = []
        if chunk:
            retrying(conn, lambda c: c.executemany(stage, chunk))
            seen += len(chunk)
    print("backup rows loaded:", seen, flush=True)
    finished = True
while not restore and (limit is None or seen < limit):
    n = BATCH if limit is None else min(BATCH, limit - seen)
    cur.execute("SELECT filename, COALESCE(datetime_recorder, datetime_), upload_datetime_, datetime_, recorder_tz "
                "FROM replay_metadata WHERE filename > ? ORDER BY filename LIMIT ?", (cursor, n))
    batch = cur.fetchall()
    conn.commit()   # no snapshot held between batches
    if not batch:
        finished = True
        break
    names = [r[0] for r in batch]
    rows, trows = [], []
    for (fname, clock, uploaded, cur_dt, cur_tz), data in zip(batch, pool.map(read_header, names)):
        seen += 1
        if times:
            st, utc, tz = time_verdict(data, clock, uploaded)
            verdicts[st] += 1
            trows.append((fname, st, utc, tz))
            if dry and st == 0 and (utc != cur_dt or tz != cur_tz):
                dry_moves["tz was unknown" if cur_tz is None else
                          "moved %+d min" % round((utc - cur_dt).total_seconds() / 60)] += 1
        if data is None:
            missing += 1
            continue
        if len(data) < HEADER_SIZE:
            bad += 1
            continue
        if header:
            h = parse_header(data)
            parsed += 1
            if any(h[c] is None for c in HEADER_COLUMNS):
                partial += 1
            rows.append(tuple(h[c] for c in HEADER_COLUMNS) + (fname,))
    if not dry and (rows or trows):
        def work(c):
            if rows:
                c.executemany(update, rows)
            if trows:
                c.executemany(stage, trows)
        retrying(conn, work)
    cursor = names[-1]
    if not dry:
        with open(CURSOR_FILE, "w") as f:
            f.write(cursor)
    rate = seen / max(time.time() - t0, 0.001)
    extra = (" times: " + ", ".join(f"{STATUS[k]} {v}" for k, v in sorted(verdicts.items()))) if times else ""
    print(f"{seen} rows, {missing} without a file, {bad} unreadable"
          + (f", {parsed} read, {partial} with a NULL field" if header else "")
          + f";{extra}; {rate:.0f}/s; at {cursor}", flush=True)
print(f"read: {seen} rows in {time.time() - t0:.0f} s; {missing} without a file, {bad} unreadable"
      + (f", {parsed} read, {partial} with at least one NULL field" if header else "")
      + (" (dry run)" if dry else ""), flush=True)
if dry and times:
    print("times this run would change:", sum(dry_moves.values()))
    for k, v in dry_moves.most_common(25):
        print("  %-20s %d" % (k, v))
if not times or dry or not finished:
    if times and not finished:
        print("stopped before the end: run again to go on (the times are written once every row was read)")
    sys.exit(0)

# ---- phase 2: write the exact times ----
t1 = time.time()
cur.execute("SELECT status, COUNT(*) FROM backfill_times GROUP BY status")
print("files:", ", ".join(f"{STATUS[s]} {n}" for s, n in cur.fetchall()))
diff = "NOT (r.datetime_ <=> t.utc AND r.recorder_tz <=> t.tz)"
cur.execute(f"SELECT CASE WHEN r.recorder_tz IS NULL THEN 'zone was unknown' "
            f"WHEN r.recorder_tz = t.tz THEN 'same zone, time moved' ELSE 'zone was wrong' END, "
            f"CASE WHEN ABS(TIMESTAMPDIFF(MINUTE, r.datetime_, t.utc)) < 1 THEN 'under 1 min' "
            f"WHEN ABS(TIMESTAMPDIFF(MINUTE, r.datetime_, t.utc)) < 15 THEN '1-14 min' "
            f"WHEN ABS(TIMESTAMPDIFF(MINUTE, r.datetime_, t.utc)) < 45 THEN '15-44 min' "
            f"WHEN ABS(TIMESTAMPDIFF(MINUTE, r.datetime_, t.utc)) <= 75 THEN '45-75 min' "
            f"WHEN ABS(TIMESTAMPDIFF(MINUTE, r.datetime_, t.utc)) < 180 THEN '76 min-3 h' "
            f"WHEN ABS(TIMESTAMPDIFF(MINUTE, r.datetime_, t.utc)) < 720 THEN '3-12 h' ELSE '12 h or more' END b, "
            f"COUNT(*) FROM backfill_times t JOIN replay_metadata r ON r.filename = t.filename "
            f"WHERE t.status = 0 AND {diff} GROUP BY 1, 2 ORDER BY 1, MIN(ABS(TIMESTAMPDIFF(MINUTE, r.datetime_, t.utc)))")
for kind, bucket, n in cur.fetchall():
    print("  %-22s %-12s %d" % (kind, bucket, n))
cur.execute(f"SELECT t.filename, t.utc, t.tz FROM backfill_times t JOIN replay_metadata r ON r.filename = t.filename "
            f"WHERE t.status = 0 AND {diff} ORDER BY t.filename")
work = cur.fetchall()
conn.commit()
print("rows to correct:", len(work), flush=True)

# datetime_ is in eleven search indexes. Rewritten under them, every row changes each index in
# place: random reads once the indexes outgrow the buffer pool, ~1 row/s on the local copy (1.6 GB
# of indexes, 1 GB pool). So they are dropped first (online) and built again in one sorted pass,
# as tools/backfill_utc.py does: minutes instead of days. The website's player and character
# searches name those indexes (FORCE INDEX) and fail until they are back.
if len(work) > DROP_INDEXES_MIN and not keep_indexes:
    cur.execute("SELECT index_name, non_unique, GROUP_CONCAT(CONCAT('`', column_name, '`', IF(sub_part IS NULL, '', "
                "CONCAT('(', sub_part, ')'))) ORDER BY seq_in_index SEPARATOR ', ') FROM information_schema.statistics "
                "WHERE table_schema = DATABASE() AND table_name = 'replay_metadata' AND index_name <> 'PRIMARY' "
                "GROUP BY index_name, non_unique HAVING SUM(column_name = 'datetime_') > 0")
    date_keys = cur.fetchall()
    saved = [l for l in (open(KEEP_INDEXES).read().splitlines() if os.path.exists(KEEP_INDEXES) else []) if l.strip()]
    for k, nu, cols in date_keys:   # one ADD per line; kept across a run that stopped halfway
        line = "ADD %sKEY IF NOT EXISTS `%s` (%s)" % ("" if nu else "UNIQUE ", k, cols)
        if line not in saved:
            saved.append(line)
    open(KEEP_INDEXES, "w").write("\n".join(saved) + "\n")
    if date_keys:
        cur.execute("SET SESSION lock_wait_timeout = 30")
        cur.execute("ALTER TABLE replay_metadata " + ", ".join("DROP KEY `%s`" % k for k, nu, cols in date_keys)
                    + ", ALGORITHM=INPLACE, LOCK=NONE")
        print("dropped %d date indexes (%.0f s)" % (len(date_keys), time.time() - t1), flush=True)

# only a row still as it was when compared: an upload or another run may have written it since
upd = ("UPDATE replay_metadata SET datetime_recorder = COALESCE(datetime_recorder, datetime_), datetime_ = ?, "
       "recorder_tz = ? WHERE filename = ? AND NOT (datetime_ <=> ? AND recorder_tz <=> ?)")
done = 0
for i in range(0, len(work), WRITE_BATCH):
    chunk = [(utc, tz, fn, utc, tz) for fn, utc, tz in work[i:i + WRITE_BATCH]]
    retrying(conn, lambda c: c.executemany(upd, chunk))
    done += len(chunk)
    if (i // WRITE_BATCH) % 10 == 0 or done == len(work):
        el = time.time() - t1
        print("  %d / %d rows (%.0f s, %.0f/s)" % (done, len(work), el, done / max(el, 0.001)), flush=True)

if os.path.exists(KEEP_INDEXES):   # the indexes again, exactly as they were
    adds = [l for l in open(KEEP_INDEXES).read().splitlines() if l.strip()]
    if adds:
        cur.execute("SET SESSION lock_wait_timeout = 30")
        cur.execute("ALTER TABLE replay_metadata " + ", ".join(adds) + ", ALGORITHM=INPLACE, LOCK=NONE")
        print("%d indexes built again (%.0f s)" % (len(adds), time.time() - t1), flush=True)
    os.remove(KEEP_INDEXES)

# each recorder's offset as of their latest exact match (the estimate for a future upload whose
# file has no usable stamps, and the zone a profile shows). It replaces the estimate: the rows
# migration 006's backfill wrote carry its run date in `updated`, not the evidence's.
if not restore:   # (a restore puts the table back from the summaries' backup)
    cur.execute("INSERT INTO recorder_tz (recorder_steamid64, tz, updated) "
                "SELECT rec, tz, up FROM (SELECT r.recorder_steamid64 rec, t.tz, r.upload_datetime_ up, "
                "ROW_NUMBER() OVER (PARTITION BY r.recorder_steamid64 ORDER BY t.utc DESC) k "
                "FROM backfill_times t JOIN replay_metadata r ON r.filename = t.filename "
                "WHERE t.status = 0 AND r.recorder_steamid64 > 0) s WHERE k = 1 "
                "ON DUPLICATE KEY UPDATE tz = VALUES(tz), updated = VALUES(updated)")
    print("recorder_tz rows written:", cur.rowcount)
conn.commit()
cur.execute("DROP TABLE backfill_times")
if os.path.exists(CURSOR_FILE):
    os.remove(CURSOR_FILE)
print("done: %d rows corrected, %.0f s writing, %.0f s in all. Next: tools/rebuild_time_summaries.sql"
      % (done, time.time() - t1, time.time() - t0))
