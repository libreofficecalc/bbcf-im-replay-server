"""Old public routes: the server before this deploy against the server after it, request by request.

Third-party sites (ELO pages, scripts) read the routes the server had before the second stage:
/get_replays, /upload, /download/<file>, the first stage's /api/v2, and the old Dash page that was
at the frontend's root. This asks every one of them the same questions on two running servers and
compares the answers: status, content type, the headers a client acts on, and the body (JSON field
by field, anything else byte for byte).

  python tests/compat_old_routes.py capture BACKEND FRONTEND out.json [inputs.json]
  python tests/compat_old_routes.py compare old.json new.json

capture with no inputs.json picks the inputs (players, characters, files, names, times) from the
server it is asking and writes them next to out.json (out.inputs.json); give that file to the
second capture so both are asked exactly the same. Run the backends with the rate limiter off (the
limits are the same in both versions, and 30 per minute would stop the run).

compare: "same", "additive" (only new fields in JSON objects) or "DIFF" with the first differences.
Exit status 1 when anything is DIFF that is not listed in EXPECTED below.
"""
import gzip, hashlib, json, sys, urllib.error, urllib.parse, urllib.request
from email.utils import parsedate_to_datetime

HEADERS = ("Content-Type", "Content-Disposition", "Content-Encoding", "Access-Control-Allow-Origin",
           "Access-Control-Allow-Methods", "Access-Control-Allow-Headers", "Location", "Retry-After")
FRONT_HOST = "127.0.0.1:2000"   # the same Host on both frontends: the old page builds its links from it

# Differences that are the point of the deploy, not regressions (request name -> why).
EXPECTED = {
    "front /": "the site's address opens the new website; the old page is at /legacy/",
    "front /assets/front_replay_db.css": "the old page's stylesheet moved with it to /legacy/assets/",
    "front /download (through the frontend)": "the old frontend answered every path with its page; it now passes /download to the backend",
    "front /api/v2/capabilities (through the frontend)": "the old frontend answered every path with its page; it now passes /api/v2 to the backend",
    "front /some/old/path": "the old page answered every path; the new site only its own",
}


def fetch(base, path, method="GET", body=None, headers=None):
    h = {"Accept-Encoding": "identity"}
    h.update(headers or {})
    req = urllib.request.Request(base + path, data=body, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            status, data, src = r.status, r.read(), r.headers
    except urllib.error.HTTPError as e:
        status, data, src = e.code, e.read(), e.headers
    out = {"status": status, "headers": {k: src[k] for k in HEADERS if src.get(k) is not None}}
    ctype = (src.get("Content-Type") or "").split(";")[0]
    if ctype == "application/json":
        try:
            out["json"] = json.loads(data)
            return out
        except ValueError:
            pass
    out["sha256"], out["bytes"] = hashlib.sha256(data).hexdigest(), len(data)
    if ctype.startswith("text/"):
        out["text"] = data[:300].decode("utf-8", "replace")
    return out


def sql_time(rfc1123):
    """'Sun, 14 Dec 2026 10:00:00 GMT' (how jsonify writes a DATETIME) -> '2026-12-14 10:00:00'"""
    return parsedate_to_datetime(rfc1123).strftime("%Y-%m-%d %H:%M:%S")


def pick_inputs(backend):
    rows = fetch(backend, "/get_replays?page_size=100")["json"]["results"]
    named = [r for r in rows if r["p1"] and r["p2"] and r["p1_steamid64"] and r["p2_steamid64"]]
    a, b = named[0], named[1]
    gz = None
    for r in rows:   # a stored file, for /download and /upload
        d = fetch(backend, "/download/" + r["filename"], headers={"Accept-Encoding": "identity"})
        if d["status"] == 200:
            gz = r["filename"]
            break
    name_x = a["p1"][:5].strip() or a["p1"]
    return {
        "steam": a["p1_steamid64"], "steam2": a["p2_steamid64"], "recorder_steam": a["recorder_steamid64"],
        "toon": a["p1_toon"], "toon2": a["p2_toon"], "file": gz, "file2": b["filename"],
        "recorder": a["recorder"], "name_x": name_x, "name_y": (a["p2"][:5].strip() or a["p2"]),
        "datetime": sql_time(a["datetime_"]), "uploaded": sql_time(a["upload_datetime_"]),
        "day": sql_time(a["datetime_"])[:10],
    }


def requests_for(i):
    q = urllib.parse.urlencode
    s, s2, t, t2, f, f2 = i["steam"], i["steam2"], i["toon"], i["toon2"], i["file"], i["file2"]
    back = [
        ("/get_replays", {}), ("/get_replays?page=2", {}), ("/get_replays?page_size=7", {}),
        ("/get_replays?page_size=1000", {}), ("/get_replays?page=0", {}), ("/get_replays?page=abc", {}),
        ("/get_replays?foo=bar", {}),
        ("/get_replays?" + q({"p1_steamid64": s}), {}), ("/get_replays?" + q({"p2_steamid64": s2}), {}),
        ("/get_replays?" + q({"recorder_steamid64": i["recorder_steam"]}), {}),
        ("/get_replays?" + q({"p1_toon": t}), {}), ("/get_replays?" + q({"p2_toon": t2, "page": 3, "page_size": 5}), {}),
        ("/get_replays?winner=0", {}), ("/get_replays?winner=1&page_size=20", {}),
        ("/get_replays?" + q({"filename": f2}), {}),
        ("/get_replays?" + q({"datetime_": i["datetime"]}), {}),
        ("/get_replays?" + q({"upload_datetime_": i["uploaded"]}), {}),
        ("/get_replays?" + q({"recorder": i["recorder"]}), {}),
        ("/get_replays?" + q({"player_x": i["name_x"]}), {}), ("/get_replays?" + q({"player_y": i["name_y"]}), {}),
        ("/get_replays?" + q({"player_x": i["name_x"], "player_y": i["name_y"]}), {}),
        ("/get_replays?" + q({"p1_steamid64": s, "p1_toon": t}), {}),
        ("/download/" + f, {"Accept-Encoding": "identity"}), ("/download/" + f, {"Accept-Encoding": "gzip"}),
        ("/download/" + f + "?raw=1", {"Accept-Encoding": "gzip"}), ("/download/" + f + ".gz", {}),
        ("/download/0000000000000000000000000.dat", {}), ("/download/bad%20name.dat", {}), ("/download/a/b.dat", {}),
        ("/upload", {}),   # GET: 405
        # the first stage's /api/v2 (live since 2026-12-05)
        ("/api/v2/replays", {}), ("/api/v2/replays?limit=5", {}), ("/api/v2/replays?limit=5&" + q({"player": s}), {}),
        ("/api/v2/replays?limit=5&" + q({"player": s, "side": 1, "character": t}), {}),
        ("/api/v2/replays?limit=5&" + q({"character": t, "opponent_character": t2}), {}),
        ("/api/v2/replays?limit=5&sort=oldest", {}), ("/api/v2/replays?limit=5&sort=uploaded", {}),
        ("/api/v2/replays?limit=5&count=1&" + q({"player": s}), {}),
        ("/api/v2/replays?limit=5&" + q({"name": i["name_x"]}), {}),
        ("/api/v2/replays?limit=5&" + q({"from": i["day"], "to": i["day"]}), {}),
        ("/api/v2/replays?limit=5&" + q({"uploaded_from": i["uploaded"][:10], "uploaded_to": i["uploaded"][:10]}), {}),
        ("/api/v2/replays?limit=5&winner=1&min_level=10", {}), ("/api/v2/replays?limit=abc", {}),
        ("/api/v2/replays?offset=5&cursor=x", {}),
        ("/api/v2/players?" + q({"q": i["name_x"]}), {}), ("/api/v2/players/%s" % s, {}), ("/api/v2/players/1", {}),
        ("/api/v2/players/%s/replays?limit=5" % s, {}), ("/api/v2/players/%s/replays?" % s + q({"character": t}), {}), ("/api/v2/characters/%s/players" % t, {}),
        ("/api/v2/filenames?" + q({"after": f2[:3]}), {}),
        ("/api/v2/bundle?" + q({"files": f + "," + f2}), {"Accept-Encoding": "identity"}),
        ("/api/v2/stats/overview", {}), ("/api/v2/directory", {}), ("/api/v2/directory?sort=name&order=asc&ranked=1", {}),
        ("/api/v2/players/%s/matchups" % s, {}), ("/api/v2/players/%s/history" % s, {}),
        ("/api/v2/leaderboard", {}), ("/api/v2/leaderboard?" + q({"character": t}), {}), ("/api/v2/leaderboard?" + q({"character": t, "games": "all"}), {}),
        ("/api/v2/nothing", {}),
    ]
    dash_state = [
        {"id": "query-button", "property": "n_clicks", "value": 1},
        {"id": "date-range", "property": "start_date", "value": None},
        {"id": "date-range", "property": "end_date", "value": None},
        {"id": "p1-input", "property": "value", "value": None},
        {"id": "p1-steamid64-input", "property": "value", "value": str(s)},
        {"id": "p1-toon", "property": "value", "value": t},
    ]
    dash_call = {
        "output": "..query-results.children...warning-text-latest.children...page-num.data..",
        "outputs": [{"id": "query-results", "property": "children"}, {"id": "warning-text-latest", "property": "children"},
                    {"id": "page-num", "property": "data"}],
        "inputs": [{"id": "page-request", "property": "data", "value": {"page": 0}}],
        "changedPropIds": ["page-request.data"], "state": dash_state,
    }
    front = [
        ("GET", "/", None, "front /"),
        ("GET", "/_dash-layout", None, "front /_dash-layout"),
        ("GET", "/_dash-dependencies", None, "front /_dash-dependencies"),
        ("POST", "/_dash-update-component", json.dumps(dash_call).encode(), "front /_dash-update-component (search by Steam ID)"),
        ("GET", "/assets/front_replay_db.css", None, "front /assets/front_replay_db.css"),
        ("GET", "/download/" + f, None, "front /download (through the frontend)"),
        ("GET", "/api/v2/capabilities", None, "front /api/v2/capabilities (through the frontend)"),
        ("GET", "/some/old/path", None, "front /some/old/path"),
    ]
    return back, front


def capture(backend, frontend, out, inputs_file=None):
    if inputs_file:
        inputs = json.load(open(inputs_file))
    else:
        inputs = pick_inputs(backend)
        json.dump(inputs, open(out.rsplit(".", 1)[0] + ".inputs.json", "w"), indent=1)
    back, front = requests_for(inputs)
    res = {}
    for path, hdr in back:
        res["back " + path + (" [%s]" % hdr["Accept-Encoding"] if "Accept-Encoding" in hdr else "")] = fetch(backend, path, headers=hdr)
    # /upload: the same replay twice (already stored: nothing changes, the answer is the same)
    raw = urllib.request.urlopen(urllib.request.Request(backend + "/download/" + inputs["file"], headers={"Accept-Encoding": "identity"})).read()
    res["back POST /upload (a stored replay)"] = fetch(backend, "/upload", "POST", raw, {"Content-Type": "application/octet-stream"})
    res["back POST /upload (empty body)"] = fetch(backend, "/upload", "POST", b"", {"Content-Type": "application/octet-stream"})
    for method, path, body, name in front:
        h = {"Host": FRONT_HOST}
        if body is not None:
            h["Content-Type"] = "application/json"
        res[name] = fetch(frontend, path, method, body, h)
    json.dump(res, open(out, "w"), indent=1, default=str)
    print("%d answers -> %s" % (len(res), out))


def diff(old, new, path="", extra=None, out=None):
    """differences old -> new; keys only in new go to extra (additive)"""
    if isinstance(old, dict) and isinstance(new, dict):
        for k in old:
            if k not in new:
                out.append("%s.%s missing" % (path, k))
            else:
                diff(old[k], new[k], "%s.%s" % (path, k), extra, out)
        for k in new:
            if k not in old:
                extra.add("%s.%s" % (path, k) if path.count(".") < 1 else "%s[].%s" % (path.split("[")[0], k))
    elif isinstance(old, list) and isinstance(new, list):
        if len(old) != len(new):
            out.append("%s: %d items, now %d" % (path, len(old), len(new)))
        for n, (a, b) in enumerate(zip(old, new)):
            diff(a, b, "%s[%d]" % (path, n), extra, out)
    elif old != new:
        out.append("%s: %r -> %r" % (path, old if len(repr(old)) < 80 else repr(old)[:80], new if len(repr(new)) < 80 else repr(new)[:80]))


def compare(a, b):
    old, new = json.load(open(a)), json.load(open(b))
    bad = 0
    for name, o in old.items():
        n = new.get(name)
        if n is None:
            print("MISSING  %s" % name); bad += 1; continue
        out, extra = [], set()
        diff({k: v for k, v in o.items() if k != "text"}, {k: v for k, v in n.items() if k != "text"}, "", extra, out)
        if not out:
            print(("additive %s   new: %s" % (name, ", ".join(sorted(extra))[:200])) if extra else "same     %s" % name)
            continue
        why = EXPECTED.get(name)
        print("%s %s  (%d)\n      %s" % ("expected" if why else "DIFF    ", name, len(out), "\n      ".join(out[:6])))
        if why:
            print("      why: " + why)
        else:
            bad += 1
    print("\n%d unexpected differences" % bad)
    return 1 if bad else 0


if __name__ == "__main__":
    if sys.argv[1] == "capture":
        capture(*sys.argv[2:6])
    elif sys.argv[1] == "compare":
        sys.exit(compare(sys.argv[2], sys.argv[3]))
