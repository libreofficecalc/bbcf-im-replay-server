"""Match times of the replays already stored, put in UTC (migrations/006_utc_times.sql).

    python3 tools/backfill_utc.py            reads every row, works out the offsets, rewrites
    python3 tools/backfill_utc.py --dry-run  only prints what it would do

A replay sent right after its match says the recorder's offset (clock - upload, rounded up to 15
minutes). One recorder's replays of one month nearly always share an offset, so each recorder and
month gets the offset most of their prompt uploads show (robust to an upload that came late), and
their replays sent long after the match (old ones in bulk) take it too; then the recorder's most
common offset overall; offline matches (no recorder) only their own. With none, a row keeps the
recorder's clock and recorder_tz NULL. Safe to run again: a row is done once datetime_recorder is
set. The old clock stays in datetime_recorder (migrations/undo_006.sql puts it back).
"""
import collections, math, os, sys, time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "backend"))
import mariadb
from credentials.config import Config

TZ_LOWEST, TZ_HIGHEST = -12 * 60, 14 * 60
BATCH = 5000
dry = "--dry-run" in sys.argv
redo = "--redo" in sys.argv   # every row again, from the clock kept in datetime_recorder


def connect():
    return mariadb.connect(host=Config.DB_HOST, port=getattr(Config, "DB_PORT", 3306), user=Config.DB_USER,
                           password=Config.DB_PASSWORD, database=Config.DATABASE)


def estimate(clock, uploaded):
    # Replays imported from the server before 2026-02 have upload_datetime_ = the match time exactly
    # (1.0 M rows, 2024-12 .. 2026-02): their upload time says nothing about the time zone.
    if clock == uploaded:
        return None
    diff = (clock - uploaded).total_seconds() / 60.0
    if TZ_LOWEST - 15 <= diff <= TZ_HIGHEST:
        return max(TZ_LOWEST, min(TZ_HIGHEST, int(math.ceil(diff / 15.0) * 15)))
    return None


def rows(conn):
    cur = conn.cursor(buffered=False)
    cur.execute("SELECT filename, recorder_steamid64, COALESCE(datetime_recorder, datetime_), upload_datetime_ FROM replay_metadata"
                + ("" if redo else " WHERE datetime_recorder IS NULL"))
    while True:
        chunk = cur.fetchmany(20000)
        if not chunk:
            break
        yield from chunk
    cur.close()


t0 = time.time()
conn = connect()
# pass 1: per recorder and month, per recorder: how often each offset shows
by_month, by_rec = collections.defaultdict(collections.Counter), collections.defaultdict(collections.Counter)
n = 0
for fn, rec, clock, up in rows(conn):
    n += 1
    if not rec or clock is None or up is None:
        continue
    e = estimate(clock, up)
    if e is not None:
        by_month[(rec, clock.strftime("%Y-%m"))][e] += 1
        by_rec[rec][e] += 1
print("pass 1: %d rows, %d recorders, %.0f s" % (n, len(by_rec), time.time() - t0))
mode_month = {k: c.most_common(1)[0][0] for k, c in by_month.items()}
mode_rec = {k: c.most_common(1)[0][0] for k, c in by_rec.items()}

# pass 2: each row's offset, into a work table
conn2 = connect()
w = conn2.cursor()
if not dry:
    w.execute("CREATE TABLE IF NOT EXISTS backfill_tz (filename VARCHAR(255) NOT NULL PRIMARY KEY, tz SMALLINT NULL) ENGINE=InnoDB")
    w.execute("TRUNCATE backfill_tz")
how = collections.Counter()
batch = []
for fn, rec, clock, up in rows(conn):
    tz = None
    if rec and clock is not None:
        tz = mode_month.get((rec, clock.strftime("%Y-%m")))
        if tz is not None:
            how["recorder+month"] += 1
        else:
            tz = mode_rec.get(rec)
            how["recorder" if tz is not None else "unknown"] += 1
    elif clock is not None and up is not None:
        tz = estimate(clock, up)
        how["own" if tz is not None else "unknown"] += 1
    else:
        how["unknown"] += 1
    batch.append((fn, tz))
    if len(batch) >= BATCH and not dry:
        w.executemany("INSERT INTO backfill_tz (filename, tz) VALUES (?, ?)", batch)
        conn2.commit()
        batch = []
if batch and not dry:
    w.executemany("INSERT INTO backfill_tz (filename, tz) VALUES (?, ?)", batch)
    conn2.commit()
print("pass 2: offsets from", dict(how), "%.0f s" % (time.time() - t0))
if dry:
    sys.exit(0)

# the reading connection's open transaction would hold the table's metadata lock: the index change waits for it
conn.commit()
conn.close()

# pass 3: rewrite in short transactions (uploads keep going), by filename ranges. datetime_ is in
# nine search indexes: rewriting it under them changes every index row by row (4 rows/s on the local
# copy: days). So those indexes go first (online), the rows are rewritten, and they are built again
# in one sorted pass (32 s on the server): searches are slower for those minutes, nothing stops.
# every secondary index holding datetime_, with its exact definition (to build it again identically)
w.execute("SELECT index_name, non_unique, GROUP_CONCAT(CONCAT('`', column_name, '`', IF(sub_part IS NULL, '', CONCAT('(', sub_part, ')'))) "
          "ORDER BY seq_in_index SEPARATOR ', ') FROM information_schema.statistics WHERE table_schema = DATABASE() "
          "AND table_name = 'replay_metadata' AND index_name <> 'PRIMARY' GROUP BY index_name, non_unique "
          "HAVING SUM(column_name = 'datetime_') > 0")
date_keys = w.fetchall()
keep = os.path.join(os.path.dirname(os.path.abspath(__file__)), "backfill_utc_indexes.sql")
saved = [l for l in (open(keep).read().splitlines() if os.path.exists(keep) else []) if l.strip()]
for k, nu, cols in date_keys:   # one ADD per line; kept across a run that stopped halfway
    line = "ADD %sKEY IF NOT EXISTS `%s` (%s)" % ("" if nu else "UNIQUE ", k, cols)
    if line not in saved:
        saved.append(line)
open(keep, "w").write("\n".join(saved) + "\n")
if date_keys:
    w.execute("SET SESSION lock_wait_timeout = 30")
    w.execute("ALTER TABLE replay_metadata " + ", ".join("DROP KEY `%s`" % k for k, nu, cols in date_keys) + ", ALGORITHM=INPLACE, LOCK=NONE")
    print("dropped %d date indexes (%.0f s)" % (len(date_keys), time.time() - t0), flush=True)
# by primary key, grouped by offset: a multi-table UPDATE ... JOIN backfill_tz got planned as a scan
# of the whole replay table per batch (100+ s for 5,000 rows)
w.execute("SELECT filename, tz FROM backfill_tz ORDER BY filename")
work = w.fetchall()
done = 0
for i in range(0, len(work), BATCH):
    groups = collections.defaultdict(list)
    for fn, tz in work[i:i + BATCH]:
        groups[tz].append(fn)
    w.execute("SET SESSION lock_wait_timeout = 10")
    for tz, fns in groups.items():
        marks = ",".join("?" * len(fns))
        if tz is None:
            w.execute("UPDATE replay_metadata SET datetime_recorder = COALESCE(datetime_recorder, datetime_), recorder_tz = NULL, "
                      "datetime_ = datetime_recorder WHERE filename IN (%s)%s" % (marks, "" if redo else " AND datetime_recorder IS NULL"), fns)
        else:
            # left to right: datetime_recorder is set first, datetime_ is then worked out from it
            w.execute("UPDATE replay_metadata SET datetime_recorder = COALESCE(datetime_recorder, datetime_), recorder_tz = ?, "
                      "datetime_ = datetime_recorder - INTERVAL ? MINUTE WHERE filename IN (%s)%s" % (marks, "" if redo else " AND datetime_recorder IS NULL"),
                      [tz, tz] + fns)
        done += w.rowcount
    conn2.commit()
    if (i // BATCH) % 20 == 0:
        print("  %d / %d rows (%.0f s)" % (done, len(work), time.time() - t0), flush=True)

# the indexes again, exactly as they were (tools/backfill_utc_indexes.sql keeps them if this stops halfway)
keep = os.path.join(os.path.dirname(os.path.abspath(__file__)), "backfill_utc_indexes.sql")
adds = [l for l in (open(keep).read().splitlines() if os.path.exists(keep) else []) if l.strip()]
if adds:
    w.execute("SET SESSION lock_wait_timeout = 30")
    w.execute("ALTER TABLE replay_metadata " + ", ".join(adds) + ", ALGORITHM=INPLACE, LOCK=NONE")
    os.remove(keep)
    print("%d indexes built again (%.0f s)" % (len(adds), time.time() - t0), flush=True)

# each recorder's latest offset, for their future bulk uploads
latest = {}
for (rec, ym), tz in mode_month.items():
    if rec not in latest or ym > latest[rec][0]:
        latest[rec] = (ym, tz)
w.executemany("INSERT INTO recorder_tz (recorder_steamid64, tz, updated) VALUES (?, ?, NOW()) "
              "ON DUPLICATE KEY UPDATE tz = VALUES(tz)", [(rec, tz) for rec, (ym, tz) in latest.items()])
conn2.commit()
w.execute("DROP TABLE backfill_tz")
print("done: %d rows rewritten, %d recorders' offsets kept, %.0f s" % (done, len(latest), time.time() - t0))
