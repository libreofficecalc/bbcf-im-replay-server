"""Fills the replay-header columns (migrations/009_replay_header.sql) of the replays already stored,
from their files in the upload folder.

    python3 tools/backfill_header.py                 every row whose header was not read yet
    python3 tools/backfill_header.py --limit 50000   stop after that many rows (run again to go on)
    python3 tools/backfill_header.py --dry-run       read and count, write nothing
    python3 tools/backfill_header.py --times         also put each match time in UTC from the file's
                                                     own stamps (replay_header.match_time): datetime_
                                                     and recorder_tz become exact, the recorder's
                                                     clock stays in datetime_recorder

Rows are walked in filename order from a cursor kept in backfill_header.cursor (current
directory), so an interrupted run goes on where it stopped; --restart forgets it. Only the first
0x8CC bytes of each stored .gz are decompressed. A row whose file is missing, or whose header
holds values the game cannot write, keeps NULL (nothing is guessed). Files are read by a few
threads: on a disk the time is the seeks, not the parsing.
"""
import concurrent.futures, gzip, os, sys, time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "backend"))
import mariadb
from credentials.config import Config
from replay_header import parse_header, match_time, HEADER_SIZE
from models import HEADER_COLUMNS

BATCH = 2000
THREADS = 8
CURSOR_FILE = "backfill_header.cursor"


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


dry = "--dry-run" in sys.argv
times = "--times" in sys.argv
limit = int(arg("--limit", "0")) or None
if "--restart" in sys.argv and os.path.exists(CURSOR_FILE):
    os.remove(CURSOR_FILE)
cursor = open(CURSOR_FILE).read().strip() if os.path.exists(CURSOR_FILE) else ""


def read_header(fname):
    path = os.path.join(Config.UPLOAD_FOLDER, fname + ".gz")
    try:
        with gzip.open(path, "rb") as f:
            return f.read(HEADER_SIZE)
    except FileNotFoundError:
        return None
    except (OSError, EOFError):
        return b""   # unreadable: counted apart, row stays NULL


conn = mariadb.connect(host=Config.DB_HOST, port=getattr(Config, "DB_PORT", 3306), user=Config.DB_USER,
                       password=Config.DB_PASSWORD, database=Config.DATABASE)
cur = conn.cursor()
sets = ", ".join(f"{c} = ?" for c in HEADER_COLUMNS)
update = f"UPDATE replay_metadata SET {sets} WHERE filename = ?"
update_time = ("UPDATE replay_metadata SET datetime_recorder = COALESCE(datetime_recorder, datetime_), "
               "datetime_ = ?, recorder_tz = ? WHERE filename = ?")
seen = parsed = missing = bad = partial = 0
t0 = time.time()
pool = concurrent.futures.ThreadPoolExecutor(THREADS)
while limit is None or seen < limit:
    n = BATCH if limit is None else min(BATCH, limit - seen)
    cur.execute("SELECT filename FROM replay_metadata WHERE filename > ? ORDER BY filename LIMIT ?", (cursor, n))
    names = [r[0] for r in cur.fetchall()]
    if not names:
        break
    rows, trows = [], []
    for fname, data in zip(names, pool.map(read_header, names)):
        seen += 1
        if data is None:
            missing += 1
            continue
        if len(data) < HEADER_SIZE:
            bad += 1
            continue
        h = parse_header(data)
        parsed += 1
        if any(h[c] is None for c in HEADER_COLUMNS):
            partial += 1
        rows.append(tuple(h[c] for c in HEADER_COLUMNS) + (fname,))
        if times:
            utc, tz = match_time(data)
            if utc is not None:
                trows.append((utc, tz, fname))
    if rows and not dry:
        for attempt in range(360):   # a long statement elsewhere (a summary rebuild) can hold the rows a while
            try:
                cur.executemany(update, rows)
                if trows:
                    cur.executemany(update_time, trows)
                conn.commit()
                break
            except mariadb.OperationalError as e:
                conn.rollback()
                if "Lock wait timeout" not in str(e) and "Deadlock" not in str(e) or attempt == 359:
                    raise
                print("rows locked, waiting:", e, flush=True)
                time.sleep(10)
    cursor = names[-1]
    if not dry:
        with open(CURSOR_FILE, "w") as f:
            f.write(cursor)
    rate = seen / max(time.time() - t0, 0.001)
    print(f"{seen} rows, {parsed} read, {missing} without a file, {bad} unreadable, {partial} with a NULL field; "
          f"{rate:.0f}/s; at {cursor}", flush=True)
print(f"done: {seen} rows in {time.time() - t0:.0f} s; {parsed} read, {missing} without a file, {bad} unreadable, "
      f"{partial} with at least one NULL field{' (dry run)' if dry else ''}")
