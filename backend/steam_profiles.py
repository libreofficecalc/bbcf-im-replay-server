"""Steam names and avatars for the website (migrations/007_steam_profiles.sql).

    GET /api/v2/steam?ids=<steamid64>,...   (up to 60)
    -> {"profiles": {"<id>": {"name": "...", "avatar": "<hash>", "aliases": ["...", ...]}}, "pending": ["<id>", ...]}

aliases: their last names on Steam (up to 10), to complete the names a replay cut at 18 letters.

Answers from the steam_profiles table. Players not asked yet (or asked more than a week ago) are
asked of Steam's public profile page (steamcommunity.com/profiles/<id>?xml=1, no API key needed):
at most FETCH_PER_CALL per request, at most FETCH_PER_MINUTE for the whole process, so Steam is
never flooded; the rest come back in "pending" and the page asks again a moment later.
"""
import json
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
FETCH_PER_MINUTE = 30   # players asked per minute: two Steam requests each, 60 requests a minute at most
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


def _get(url, limit):
    req = urllib.request.Request(url, headers={"User-Agent": "bbcf-replay-database"})
    with urllib.request.urlopen(req, timeout=5) as r:
        return r.read(limit).decode("utf-8", "replace")


def _ask(sid):
    """(name, avatar hash, aliases json, ok) from Steam, or None when Steam did not answer"""
    try:
        xml = _get("https://steamcommunity.com/profiles/%s/?xml=1" % sid, 200000)
    except Exception:
        return None
    name = NAME.search(xml)
    if not name:
        return (None, None, None, 0)   # no such profile / not set up
    icon = ICON.search(xml)
    h = HASH.search(icon.group(1)) if icon else None
    aliases = []
    try:   # their last names (a second request: counted in the budget)
        aliases = [a["newname"][:64] for a in json.loads(_get("https://steamcommunity.com/profiles/%s/ajaxaliases" % sid, 20000))
                   if isinstance(a, dict) and a.get("newname")][:10]
    except Exception:
        pass
    return (name.group(1)[:64], h.group(1) if h else None, json.dumps(aliases, ensure_ascii=False), 1)


# Steam is asked in the background, never while a request waits: a request answers from the table
# at once and lists the rest as "pending"; one thread per worker process asks Steam for them
# (FETCH_PER_CALL at a time, within the per-minute budget) and stores the answers, and the page's
# next ask finds them. Before 2026-12-17 the request itself asked Steam (up to 8 profiles, two
# Steam requests each, 5 s timeout): 1-5 s per call while holding one of the server's workers.
_queue = []          # Steam IDs (strings) waiting, oldest first
_queued = set()
_wake = threading.Event()
_thread = None


def queue(ids):
    """Ask Steam for these accounts soon (in the background)."""
    global _thread
    with _lock:
        for x in ids:
            if ID.match(x) and x not in _queued and len(_queue) < 5000:
                _queue.append(x); _queued.add(x)
        if _thread is None or not _thread.is_alive():
            _thread = threading.Thread(target=_worker, name="steam_profiles", daemon=True)
            _thread.start()
    _wake.set()


def _store(rows):
    import mariadb
    from credentials.config import Config
    conn = mariadb.connect(host=Config.DB_HOST, port=getattr(Config, "DB_PORT", 3306), user=Config.DB_USER,
                           password=Config.DB_PASSWORD, database=Config.DATABASE, autocommit=True)
    try:
        cur = conn.cursor()
        for sid, (name, avatar, aliases, ok) in rows:
            cur.execute("INSERT INTO steam_profiles (steamid64, name, avatar, aliases, ok, fetched) VALUES (?, ?, ?, ?, ?, ?) "
                        "ON DUPLICATE KEY UPDATE name = VALUES(name), avatar = VALUES(avatar), aliases = VALUES(aliases), "
                        "ok = VALUES(ok), fetched = VALUES(fetched)", (int(sid), name, avatar, aliases, ok, datetime.utcnow()))
    finally:
        conn.close()


def _worker():
    while True:
        _wake.wait(30)
        _wake.clear()
        while True:
            with _lock:
                batch = _queue[:FETCH_PER_CALL]
            if not batch:
                break
            n = _budget(len(batch))
            if n == 0:
                time.sleep(2)
                continue
            batch = batch[:n]
            got = [(sid, ans) for sid, ans in zip(batch, _pool.map(_ask, batch)) if ans is not None]
            try:
                if got:
                    _store(got)
            except Exception as e:
                print("steam_profiles: not stored:", e)
            with _lock:
                for sid in batch:
                    if sid in _queued:
                        _queued.discard(sid)
                        _queue.remove(sid)


@steam.route("/api/v2/steam")
def profiles():
    ids = [x for x in (request.args.get("ids") or "").split(",") if x]
    if not ids or len(ids) > MAX_IDS or not all(ID.match(x) for x in ids):
        abort(400, "ids: 1 to %d Steam IDs (7656...)" % MAX_IDS)
    ids = list(dict.fromkeys(ids))
    conn = connect()
    try:
        cur = conn.cursor()
        cur.execute("SELECT steamid64, name, avatar, ok, fetched, aliases FROM steam_profiles WHERE steamid64 IN (%s)"
                    % ",".join("?" * len(ids)), [int(x) for x in ids])
        known = {str(r[0]): r for r in cur.fetchall()}
    finally:
        conn.close()
    now = datetime.utcnow()
    stale = [x for x in ids if x not in known or now - known[x][4] > (FRESH if known[x][3] else RETRY_MISSING)]
    queue(stale)
    out = {sid: {"name": r[1], "avatar": r[2], "aliases": json.loads(r[5]) if r[5] else []} for sid, r in known.items() if r[3]}
    # pending: not known yet (a stale one is answered with what is stored and refreshed quietly)
    pending = [x for x in stale if x not in known]
    resp = jsonify({"profiles": out, "pending": pending})
    resp.headers["Cache-Control"] = "public, max-age=%d" % (5 if pending else 3600)
    return resp
