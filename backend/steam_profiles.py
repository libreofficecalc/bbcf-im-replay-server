"""Steam names and avatars for the website (migrations/007_steam_profiles.sql).

    GET /api/v2/steam?ids=<steamid64>,...   (up to 60)
    -> {"profiles": {"<id>": {"name": "...", "avatar": "<hash>"}}, "pending": ["<id>", ...]}

Answers from the steam_profiles table. Players not asked yet (or asked more than a week ago) are
asked of Steam's public profile page (steamcommunity.com/profiles/<id>?xml=1, no API key needed):
at most FETCH_PER_CALL per request, at most FETCH_PER_MINUTE for the whole process, so Steam is
never flooded; the rest come back in "pending" and the page asks again a moment later.
"""
import re
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

from flask import Blueprint, abort, jsonify, request

from api_v2 import connect

steam = Blueprint("steam", __name__)

MAX_IDS = 60
FETCH_PER_CALL = 8
FETCH_PER_MINUTE = 60
FRESH = timedelta(days=7)
RETRY_MISSING = timedelta(days=1)
ID = re.compile(r"^7656\d{13}$")
CDATA = lambda tag: re.compile(r"<%s><!\[CDATA\[(.*?)\]\]></%s>" % (tag, tag), re.S)
NAME, ICON = CDATA("steamID"), CDATA("avatarIcon")
HASH = re.compile(r"/([0-9a-f]{40})(?:_\w+)?\.jpg")

_lock = threading.Lock()
_recent = []   # times of the last Steam requests (this process)
_pool = ThreadPoolExecutor(max_workers=FETCH_PER_CALL)


def _budget(n):
    """how many Steam requests may go out now (rolling minute)"""
    with _lock:
        now = time.time()
        while _recent and now - _recent[0] > 60:
            _recent.pop(0)
        k = max(0, min(n, FETCH_PER_MINUTE - len(_recent)))
        _recent.extend([now] * k)
        return k


def _ask(sid):
    """(name, avatar hash, ok) from Steam, or None when Steam did not answer"""
    try:
        req = urllib.request.Request("https://steamcommunity.com/profiles/%s/?xml=1" % sid,
                                     headers={"User-Agent": "bbcf-replay-database"})
        with urllib.request.urlopen(req, timeout=5) as r:
            xml = r.read(200000).decode("utf-8", "replace")
    except Exception:
        return None
    name = NAME.search(xml)
    if not name:
        return (None, None, 0)   # no such profile / not set up
    icon = ICON.search(xml)
    h = HASH.search(icon.group(1)) if icon else None
    return (name.group(1)[:64], h.group(1) if h else None, 1)


@steam.route("/api/v2/steam")
def profiles():
    ids = [x for x in (request.args.get("ids") or "").split(",") if x]
    if not ids or len(ids) > MAX_IDS or not all(ID.match(x) for x in ids):
        abort(400, "ids: 1 to %d Steam IDs (7656...)" % MAX_IDS)
    ids = list(dict.fromkeys(ids))
    conn = connect()
    try:
        cur = conn.cursor()
        cur.execute("SELECT steamid64, name, avatar, ok, fetched FROM steam_profiles WHERE steamid64 IN (%s)"
                    % ",".join("?" * len(ids)), [int(x) for x in ids])
        known = {str(r[0]): r for r in cur.fetchall()}
        now = datetime.utcnow()
        stale = [x for x in ids if x not in known or now - known[x][4] > (FRESH if known[x][3] else RETRY_MISSING)]
        ask = stale[:_budget(min(len(stale), FETCH_PER_CALL))]
        got = dict(zip(ask, _pool.map(_ask, ask))) if ask else {}
        for sid, ans in got.items():
            if ans is None:
                continue
            name, avatar, ok = ans
            cur.execute("INSERT INTO steam_profiles (steamid64, name, avatar, ok, fetched) VALUES (?, ?, ?, ?, ?) "
                        "ON DUPLICATE KEY UPDATE name = VALUES(name), avatar = VALUES(avatar), ok = VALUES(ok), fetched = VALUES(fetched)",
                        (int(sid), name, avatar, ok, now))
            known[sid] = (int(sid), name, avatar, ok, now)
        conn.commit()
    finally:
        conn.close()
    out = {sid: {"name": r[1], "avatar": r[2]} for sid, r in known.items() if r[3]}
    pending = [x for x in stale if x not in got or got[x] is None]
    resp = jsonify({"profiles": out, "pending": pending})
    resp.headers["Cache-Control"] = "public, max-age=%d" % (5 if pending else 3600)
    return resp
