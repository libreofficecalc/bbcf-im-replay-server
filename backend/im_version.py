"""The Improvement Mod version that recorded a replay (migrations/013_im_version.sql).

The mod (9.0 on) sends it with each upload as the X-BBCF-IM-Version header, e.g. "9.0" or
"9.0.1"; it only uploads the replay the game has just recorded, so it is the recording version.
Older mods send nothing. Stored as one SMALLINT: major * 1000 + minor * 10 + patch.

Anything else in the header (too long, other characters, a version before 9.0, which never
sent it) is ignored: the replay is stored with no version. Reading the header can never fail
an upload.

/api/v2/stats/im_versions: stored uploads per version, in total and per UTC day, from the
im_version_days summary (one row per day and version), never from the replays.
"""
import re
from datetime import datetime, timedelta
from flask import Blueprint, jsonify

HEADER = "X-BBCF-IM-Version"
FIRST_MAJOR = 9          # the first version that sends the header
VERSION = re.compile(r"[vV]?(\d{1,2})\.(\d{1,2})(?:\.(\d))?")

im_versions = Blueprint("im_versions", __name__)


def parse(value):
    """Header text -> stored number, or None for no header or anything implausible."""
    try:
        if not value or len(value) > 16:
            return None
        m = VERSION.fullmatch(value.strip())
        if not m:
            return None
        major, minor, patch = int(m.group(1)), int(m.group(2)), int(m.group(3) or 0)
        if not FIRST_MAJOR <= major <= 64:   # 64 * 1000 + 999 still fits SMALLINT UNSIGNED
            return None
        return major * 1000 + minor * 10 + patch
    except Exception:
        return None


def text(code):
    """Stored number -> "9.0" / "9.0.1"; None stays None."""
    if code is None:
        return None
    major, rest = divmod(int(code), 1000)
    minor, patch = divmod(rest, 10)
    return "%d.%d" % (major, minor) + (".%d" % patch if patch else "")


def record(cur, code, uploaded):
    """Count one stored upload (in the upload's summaries transaction). A failed statement is
    undone on its own and leaves the transaction's other summaries as they are."""
    if code is None:
        return
    try:
        cur.execute("INSERT INTO im_version_days (day, im_version, uploads) VALUES (?, ?, 1) "
                    "ON DUPLICATE KEY UPDATE uploads = uploads + 1", (uploaded.date(), code))
    except Exception as e:
        print("im_version_days not updated:", e)


@im_versions.route("/api/v2/stats/im_versions")
def stats():
    """Stored replays per mod version: "versions" in total over the last `days` days (default
    90, up to 3650) and "days" per UTC day. Counts one per replay stored (the first upload of a
    match; the second player's copy of the same match is not stored again), from 9.0 on only:
    replays with no version are not counted here."""
    from api_v2 import connect, arg_int   # here: api_v2 imports this module for its replay rows
    days = arg_int("days", 1, 3650) or 90
    since = (datetime.utcnow() - timedelta(days=days - 1)).date()
    cur = connect().cursor(dictionary=True)
    cur.execute("SELECT day, im_version, uploads FROM im_version_days WHERE day >= ? ORDER BY day, im_version", (since,))
    rows = cur.fetchall()
    totals = {}
    for r in rows:
        totals[r["im_version"]] = totals.get(r["im_version"], 0) + r["uploads"]
    return jsonify({
        "since": since.isoformat(),
        "versions": [{"version": text(v), "replays": n} for v, n in sorted(totals.items(), reverse=True)],
        "days": [{"day": r["day"].isoformat(), "version": text(r["im_version"]), "replays": r["uploads"]} for r in rows],
    })
