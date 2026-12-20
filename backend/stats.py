"""Statistics for the replay browser and website (API v2): players, matchups, leaderboards.

Registered in app.py next to api_v2. Everything here reads the small summary tables
(players 23k rows, player_characters 61k, player_matchups ~300k), never scans the replays,
except:
  - /api/v2/stats/overview: database-wide numbers, worked out at most once an hour by the
    first request that finds them stale (one at a time: GET_LOCK) and read from stats_cache by
    everyone else, so a thousand visitors cost what one does;
  - /api/v2/players/<id>/rank_series: one player's ranked matches, read from the player indexes only.

Characters are numbers (the game's order: 0 Ragna ... 35 Es); ranks are the visible rank,
1-35 = LV1-LV35, 36 Leader, 37 Hero, 38 Kisshin, 39 Hades, 40 Ruler. Win rates come with the
games they are from; leaderboards sort by a confidence-adjusted rate (the lower end of the Wilson
interval) so that 3 wins out of 3 does not beat 70 out of 100.
"""
import gzip
import json
import threading
from datetime import datetime, timedelta
from flask import Blueprint, Response, request, jsonify, abort
import mariadb

from api_v2 import connect, arg_int, escape_like, player_not_found, RIVALRY_MIN_GAMES
from steam_profiles import queue as steam_queue, FRESH, RETRY_MISSING

stats = Blueprint("stats", __name__)

CACHE_MINUTES = 60
CHARACTERS = 36

# Lower end of the 95% Wilson interval of wins / games, in SQL (z = 1.96).
WILSON = ("(({w}) / ({g}) + 1.9208 / ({g}) - 1.96 * SQRT(({w}) / ({g}) * (1 - ({w}) / ({g})) / ({g}) + 0.9604 / (({g}) * ({g})))) "
          "/ (1 + 3.8416 / ({g}))")


def wilson(w, g):
    return WILSON.format(w=w, g=g)


def rows(cur):
    cols = [c[0] for c in cur.description]
    out = []
    for r in cur.fetchall():
        d = {}
        for k, v in zip(cols, r):
            if isinstance(v, datetime):
                v = v.isoformat(sep=" ")
            elif hasattr(v, "__float__") and not isinstance(v, (int, float)):   # SUM() gives Decimal
                v = int(v) if v == int(v) else float(v)
            d[k] = v
        out.append(d)
    return out


# ---- database-wide numbers ------------------------------------------------------------------

def build_overview(cur):
    """Every database-wide number, in one JSON. Run at most once an hour."""
    cur.execute("SET SESSION max_statement_time = 30")
    o = {"made": datetime.utcnow().isoformat(sep=" ")}
    cur.execute("SELECT month, matches FROM activity_months ORDER BY month")
    months = [[m, n] for m, n in cur.fetchall()]
    o["replays"] = sum(n for _, n in months)
    o["matches_per_month"] = months
    cur.execute("SELECT COUNT(*), SUM(country IS NOT NULL) FROM players"); n, c = cur.fetchone()
    o["players"] = n; o["players_with_country"] = int(c or 0)
    cur.execute("SELECT COUNT(DISTINCT steamid64) FROM player_characters WHERE max_level IS NOT NULL")
    o["ranked_players"] = cur.fetchone()[0]
    cur.execute("SELECT day, uploads FROM activity_days WHERE day >= UTC_DATE() - INTERVAL 60 DAY ORDER BY day")
    days = [[str(d), n] for d, n in cur.fetchall()]
    o["uploads_per_day"] = days
    today = datetime.utcnow().date()
    for span in (1, 7, 30):
        o["uploads_%dd" % span] = sum(n for d, n in days if (today - datetime.strptime(d, "%Y-%m-%d").date()).days < span)
    # characters: appearances (a mirror match counts twice), wins, players
    cur.execute("SELECT toon, SUM(games) g, SUM(wins) w FROM player_matchups GROUP BY toon")
    per = {t: {"character": t, "games": int(g), "wins": int(w)} for t, g, w in cur.fetchall()}
    cur.execute("SELECT toon, COUNT(*) players, SUM(max_level >= 36) top_players FROM player_characters GROUP BY toon")
    for t, p, tp in cur.fetchall():
        per.setdefault(t, {"character": t, "games": 0, "wins": 0}).update(players=p, top_players=int(tp or 0))
    o["characters"] = sorted(per.values(), key=lambda x: -x["games"])
    # every matchup: games and wins of the row character against the column character
    # [character, opponent, games, wins, ranked games, ranked wins]
    cur.execute("SELECT toon, opp_toon, SUM(games), SUM(wins), SUM(ranked_games), SUM(ranked_wins) FROM player_matchups GROUP BY toon, opp_toon")
    o["matchups"] = [[t, ot, int(g), int(w), int(rg), int(rw)] for t, ot, g, w, rg, rw in cur.fetchall()]
    # players by highest rank on any character
    cur.execute("SELECT m, COUNT(*) FROM (SELECT steamid64, MAX(max_level) m FROM player_characters "
                "WHERE max_level IS NOT NULL GROUP BY steamid64) s GROUP BY m ORDER BY m")
    o["players_by_rank"] = [[m, n] for m, n in cur.fetchall()]
    # the players with the most replays
    cur.execute("SELECT p.steamid64, p.name, p.replays FROM players p ORDER BY p.replays DESC LIMIT 10")
    o["most_replays"] = rows(cur)
    # match settings from the replay headers (migration 012's player_tastes, both sides of every
    # match): stages and music by matches, colours and Stylish by appearances, online vs local
    cur.execute("SELECT kind, k1, k2, SUM(games) FROM player_tastes GROUP BY kind, k1, k2")
    t = {1: [], 2: [], 3: [], 4: {}, 5: []}
    for kind, k1, k2, n in cur.fetchall():
        n = int(n)
        if kind in (1, 2):
            t[kind].append([k1, n // 2])
        elif kind == 3:
            t[3].append([k1, k2, n])
        elif kind == 4:
            t[4][k1] = n // 2
        elif kind == 5:
            t[5].append([k1, k2, n])
    o["stages"] = sorted(t[1], key=lambda x: -x[1])                     # [stage id, matches]
    o["music"] = sorted(t[2], key=lambda x: -x[1])                      # [bgm id, matches]
    o["colours"] = sorted(t[3], key=lambda x: (x[0], -x[2]))            # [character, colour slot, appearances]
    o["online_matches"], o["local_matches"] = t[4].get(1, 0), t[4].get(0, 0)
    sty = {}
    for c, k2, n in t[5]:
        sty.setdefault(c, [c, 0, 0])[1 if k2 else 2] += n
    o["stylish"] = sorted(sty.values())                                 # [character, Stylish, Technical]
    return o


@stats.route("/api/v2/stats/overview")
def overview():
    cur = connect().cursor()
    cur.execute("SELECT made, body FROM stats_cache WHERE name = 'overview'")
    have = cur.fetchone()
    if have and have[0] > datetime.utcnow() - timedelta(minutes=CACHE_MINUTES):
        return cached(have[1])
    # Stale or missing: one request rebuilds it, the others serve the old one meanwhile.
    cur.execute("SELECT GET_LOCK('stats_overview', 0)")
    if cur.fetchone()[0] != 1:
        if have:
            return cached(have[1])
        abort(503, "the statistics are being worked out, try again in a minute")
    try:
        body = json.dumps(build_overview(cur), separators=(",", ":"))
        cur.execute("REPLACE INTO stats_cache (name, made, body) VALUES ('overview', ?, ?)", (datetime.utcnow(), body))
    finally:
        cur.execute("DO RELEASE_LOCK('stats_overview')")
    return cached(body)


def cached(body):
    from flask import Response
    return Response(body, mimetype="application/json", headers={"Cache-Control": "public, max-age=300"})


# ---- players --------------------------------------------------------------------------------

# Upper end of the Wilson interval: for "worst first", so that 0 out of 2 does not come before
# 300 out of 1000.
WILSON_UP = ("(({w}) / ({g}) + 1.9208 / ({g}) + 1.96 * SQRT(({w}) / ({g}) * (1 - ({w}) / ({g})) / ({g}) + 0.9604 / (({g}) * ({g})))) "
             "/ (1 + 3.8416 / ({g}))")

DIRECTORY_SORTS = {   # column, its direction when "desc" is asked for
    "games": "games {d}",
    "win_rate": "score {d}",
    "rank": "max_level IS NULL, max_level {d}, games DESC",
    "recent": "last_played {d}",
    "name": "name {d}",
    "characters": "n_chars {d}, games DESC",
    "uploads": "uploads {d}, games DESC",   # replays they uploaded themselves (migration 006)
}


@stats.route("/api/v2/directory")
def directory():
    """Every player, sortable and filterable: the player list and every leaderboard in one.
    character (numbers on that character only), opponent (numbers against that character only),
    ranked (1: only games where both players had a rank), min_games, min_rank / max_rank (the
    highest rank reached, on the character when one is given), active_days, q (any name they
    used contains it), plays (comma list of characters: also everyone who played one of them; the
    search box sends it when the text names a character), sort (games, win_rate, rank, recent,
    name, characters, uploads), order (desc, asc), limit (<= 200), offset, steam (comma list of Steam IDs,
    up to 100: only those accounts).
    Each player comes with every character they play (most played first) and their other names."""
    character = arg_int("character", 0, CHARACTERS - 1)
    opponent = arg_int("opponent", 0, CHARACTERS - 1)
    ranked = request.args.get("ranked", "0") == "1"
    min_games = arg_int("min_games", 0) or 0
    min_rank, max_rank = arg_int("min_rank", 1, 40), arg_int("max_rank", 1, 40)
    active_days = arg_int("active_days", 1)
    sort = request.args.get("sort", "games")
    if sort not in DIRECTORY_SORTS:
        abort(400, "sort: " + ", ".join(DIRECTORY_SORTS))
    desc = request.args.get("order", "desc") != "asc"
    limit = min(arg_int("limit", 1) or 50, 200)
    offset = min(arg_int("offset", 0) or 0, 100000)
    q = (request.args.get("q") or "").strip()
    plays = []
    for t in (request.args.get("plays") or "").split(","):
        if t.strip().isdigit() and int(t) < CHARACTERS:
            plays.append(int(t))
    # steam: only these accounts (comma list, up to 100): a Steam ID typed in the search, or the
    # asker's Steam friends a chunk at a time.
    steams = []
    for t in (request.args.get("steam") or "").split(","):
        if t.strip().isdigit():
            steams.append(int(t))
    steams = steams[:100]

    # Games and wins per player: from the per-character summary when that is enough (all games,
    # any opponent), else from the per-matchup one.
    if not ranked and opponent is None:
        src = ("SELECT steamid64, SUM(replays) games, SUM(wins) wins, MAX(last_played) last_played "
               "FROM player_characters" + (" WHERE toon = ?" if character is not None else "") + " GROUP BY steamid64")
        args = [character] if character is not None else []
    else:
        g_col, w_col = ("ranked_games", "ranked_wins") if ranked else ("games", "wins")
        where, args = [], []
        if character is not None:
            where.append("toon = ?"); args.append(character)
        if opponent is not None:
            where.append("opp_toon = ?"); args.append(opponent)
        src = (f"SELECT steamid64, SUM({g_col}) games, SUM({w_col}) wins, MAX(last_played) last_played FROM player_matchups"
               + (" WHERE " + " AND ".join(where) if where else "") + " GROUP BY steamid64")
    # Rank and how many characters: on the character, or over all of them.
    if character is not None:
        rank_src = "SELECT steamid64, max_level, 1 n_chars FROM player_characters WHERE toon = ?"
        rank_args = [character]
    else:
        rank_src = "SELECT steamid64, MAX(max_level) max_level, COUNT(*) n_chars FROM player_characters GROUP BY steamid64"
        rank_args = []
    where, wargs = ["s.games >= ?", "s.games > 0"], [min_games]
    if min_rank is not None:
        where.append("r.max_level >= ?"); wargs.append(min_rank)
    if max_rank is not None:
        where.append("r.max_level <= ?"); wargs.append(max_rank)
    if active_days:
        where.append("s.last_played >= ?"); wargs.append(datetime.utcnow() - timedelta(days=active_days))
    # A name search lists the closest matches first: a name that is the text, then one that
    # starts with it, then one that contains it (any name the player used); the sort chosen
    # orders each group. Players found only through a character's name ("plays") come last.
    match_src, match_args = "", []
    if q:
        like = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        match_src = (" LEFT JOIN (SELECT steamid64, MIN(CASE WHEN name = ? THEN 0 WHEN name LIKE ? THEN 1 ELSE 2 END) closeness "
                     "FROM player_names WHERE name LIKE ? GROUP BY steamid64) m ON m.steamid64 = s.steamid64")
        match_args = [q, like + "%", "%" + like + "%"]
    if q or plays:
        any_of = []
        if q:
            any_of.append("m.steamid64 IS NOT NULL")
        if plays:
            any_of.append("s.steamid64 IN (SELECT steamid64 FROM player_characters WHERE toon IN (" + ",".join("?" * len(plays)) + "))")
            wargs += plays
        where.append("(" + " OR ".join(any_of) + ")")
    if steams:
        where.append("s.steamid64 IN (" + ",".join("?" * len(steams)) + ")")
        wargs += steams
    score = (WILSON if desc else WILSON_UP).format(w="s.wins", g="s.games")
    sql = ("SELECT * FROM (SELECT s.steamid64, p.name, p.country, p.uploads, s.games, s.wins, s.last_played, r.max_level, r.n_chars, "
           + score + " AS score, " + ("CASE WHEN p.name = ? THEN -1 ELSE COALESCE(m.closeness, 3) END" if q else "0") + " AS closeness, "
           "COUNT(*) OVER () AS total "
           "FROM (" + src + ") s JOIN players p ON p.steamid64 = s.steamid64 LEFT JOIN (" + rank_src + ") r ON r.steamid64 = s.steamid64"
           + match_src + " WHERE " + " AND ".join(where) + ") t ORDER BY closeness, " + DIRECTORY_SORTS[sort].format(d="DESC" if desc else "ASC")
           + ", steamid64 LIMIT ? OFFSET ?")
    if q:
        args = [q] + args   # the select's own "is it their current name" comes first
    conn = connect()
    cur = conn.cursor()
    # MariaDB (seen on 11.8.6) gets this query wrong with "split materialization" (the
    # grouped summary joined LATERAL, per player): with a name search and ranked=1 it kept one
    # player out of 52. Off for this query, which reads the summaries whole anyway.
    cur.execute("SET SESSION optimizer_switch = 'split_materialized=off'")
    cur.execute(sql, args + rank_args + match_args + wargs + [limit, offset])
    out = rows(cur)
    total = out[0]["total"] if out else 0
    ids = [r["steamid64"] for r in out]
    chars, names = {}, {}
    if ids:
        marks = ",".join("?" * len(ids))
        # every character of these players, most played first: [character, games, wins, highest rank]
        cur.execute(f"SELECT steamid64, toon, replays, wins, max_level FROM player_characters WHERE steamid64 IN ({marks}) "
                    "ORDER BY steamid64, replays DESC", ids)
        for sid, t, n, w, ml in cur.fetchall():
            chars.setdefault(sid, []).append([t, n, w, ml])
        cur.execute(f"SELECT steamid64, name FROM player_names WHERE steamid64 IN ({marks}) ORDER BY steamid64, last_used DESC", ids)
        for sid, n in cur.fetchall():
            names.setdefault(sid, []).append(n)

    for r in out:
        sid = r["steamid64"]
        r.pop("total", None); r.pop("score", None); r.pop("closeness", None)
        r["characters"] = chars.get(sid, [])
        r["names"] = [n for n in names.get(sid, []) if n != r["name"]]
        r["steamid64"] = str(sid)
    return jsonify({"total": total, "offset": offset, "players": out})


@stats.route("/api/v2/players/<int:steamid>/matchups")
def player_matchups(steamid):
    """One player's record against every character, for each character they play (or one)."""
    character = arg_int("character", 0, CHARACTERS - 1)
    cur = connect().cursor()
    sql = "SELECT toon, opp_toon, games, wins, ranked_games, ranked_wins, last_played FROM player_matchups WHERE steamid64 = ?"
    args = [steamid]
    if character is not None:
        sql += " AND toon = ?"; args.append(character)
    cur.execute(sql + " ORDER BY toon, games DESC", args)
    return jsonify({"steamid64": str(steamid), "matchups": rows(cur)})


@stats.route("/api/v2/players/<int:steamid>/history")
def player_history(steamid):
    """How a player's rank and results moved: up to <points> points (default 120), each the last
    rank seen, the highest rank in that stretch of time, and its games/wins. character optional;
    year optional (only that year). Also every year they played, with the highest and last rank of
    that year. Reads the per-day summary (migration 011): a few hundred rows at most."""
    character = arg_int("character", 0, CHARACTERS - 1)
    points = min(arg_int("points", 10) or 120, 400)
    year = arg_int("year", 2000, 2100)
    cur = connect().cursor()
    return jsonify(rank_history(cur, steamid, character, points, year))


def rank_history(cur, steamid, character, points=120, year=None):
    """/history's answer, from player_rank_days. A point is a stretch of days holding about
    games / points games: "rank" is the rank of its last ranked game (the chart's main line),
    "best_rank" the highest rank seen in it (the chart's faint line)."""
    where, args = "steamid64 = ?", [steamid]
    if character is not None:
        where += " AND toon = ?"; args.append(character)
    cur.execute(f"SELECT day, games, wins, last_level, last_at, max_level FROM player_rank_days WHERE {where} ORDER BY day", args)
    per_day = {}
    for d, g, w, ll, la, ml in cur.fetchall():
        x = per_day.setdefault(d, [d, 0, 0, None, None, None])   # day, games, wins, last level, its time, best
        x[1] += g; x[2] += w
        if ll is not None and (x[4] is None or la > x[4]):
            x[3], x[4] = ll, la
        if ml is not None:
            x[5] = max(x[5] or 0, ml)
    days = [per_day[d] for d in sorted(per_day)]
    years = {}
    for d, g, w, ll, _, ml in days:
        y = years.setdefault(d.year, {"year": d.year, "games": 0, "wins": 0, "best_rank": None, "last_rank": None})
        y["games"] += g; y["wins"] += w
        if ml is not None:
            y["best_rank"] = max(y["best_rank"] or 0, ml)
        if ll is not None:
            y["last_rank"] = ll
    if year is not None:
        days = [x for x in days if x[0].year == year]
    out_years = [years[k] for k in sorted(years)]
    total = sum(x[1] for x in days)
    if not total:
        return {"steamid64": str(steamid), "games": 0, "points": [], "years": out_years}
    per = max(1, -(-total // points))
    out, chunk, acc = [], [], 0
    for i, x in enumerate(days):
        chunk.append(x); acc += x[1]
        if acc >= per or i == len(days) - 1:
            if acc < per and out and acc * 3 < per:   # a short last stretch joins the one before
                prev = out.pop()
                chunk = prev["_days"] + chunk; acc += prev["games"]
            lv = [c[3] for c in chunk if c[3] is not None]
            best = [c[5] for c in chunk if c[5] is not None]
            out.append({"until": chunk[-1][0].isoformat(), "games": acc, "wins": sum(c[2] for c in chunk),
                        "rank": lv[-1] if lv else None, "best_rank": max(best) if best else None, "_days": chunk})
            chunk, acc = [], 0
    for o in out:
        del o["_days"]
    return {"steamid64": str(steamid), "games": total, "first": days[0][0].isoformat(), "points": out, "years": out_years}


@stats.route("/api/v2/players/<int:steamid>/rank_series")
def player_rank_series(steamid):
    """Every ranked match of a player, oldest first: the profile's "Rank over time" chart draws one
    line through them. character optional (without it: every character, and "ch" says which).
    A match is ranked when the player's own rank is in the replay (p1_level / p2_level > 0); its
    time is datetime_ (UTC). Columns, one entry per match (compact: thousands of matches):
      t0  unix time of the first match;  dt  seconds since the match before (dt[0] = 0)
      lv  their rank (1-40);  oc  the opponent's character;  ol  the opponent's rank (0 unknown)
      w   "1" won / "0" lost, one character per match;  ch  their character (no character only)
    Read from the covering player indexes (two range reads, no table rows): 9k matches are about
    60 index pages, ~15 ms warm. Gzip when the client takes it (about 5 times smaller)."""
    character = arg_int("character", 0, CHARACTERS - 1)
    cur = connect().cursor()
    got = []
    for me, them in ((1, 2), (2, 1)):
        cols = (f"TIMESTAMPDIFF(SECOND, '1970-01-01', datetime_), p{me}_level, p{them}_toon, "
                f"COALESCE(p{them}_level, 0), winner = {me - 1}, p{me}_toon")
        if character is None:
            cur.execute(f"SELECT {cols} FROM replay_metadata FORCE INDEX (idx_p{me}_steam_date) "
                        f"WHERE p{me}_steamid64 = ? AND datetime_ IS NOT NULL AND p{me}_level > 0", (steamid,))
        else:
            cur.execute(f"SELECT {cols} FROM replay_metadata FORCE INDEX (idx_p{me}_player) "
                        f"WHERE p{me}_steamid64 = ? AND p{me}_toon = ? AND datetime_ IS NOT NULL AND p{me}_level > 0",
                        (steamid, character))
        got += cur.fetchall()
    got.sort()
    out = {"steamid64": str(steamid), "character": character, "count": len(got), "t0": got[0][0] if got else None,
           "dt": [], "lv": [], "oc": [], "ol": [], "w": ""}
    prev, won = got[0][0] if got else 0, []
    for t, lv, oc, ol, w, ch in got:
        out["dt"].append(t - prev); prev = t
        out["lv"].append(lv); out["oc"].append(oc); out["ol"].append(ol); won.append("1" if w else "0")
    out["w"] = "".join(won)
    if character is None:
        out["ch"] = [r[5] for r in got]
    body = json.dumps(out, separators=(",", ":")).encode()
    headers = {"Cache-Control": "public, max-age=300", "Vary": "Accept-Encoding"}
    if "gzip" in (request.headers.get("Accept-Encoding") or ""):
        body = gzip.compress(body, compresslevel=6)
        headers["Content-Encoding"] = "gzip"
    return Response(body, mimetype="application/json", headers=headers)


# ---- leaderboards ---------------------------------------------------------------------------

@stats.route("/api/v2/leaderboard")
def leaderboard():
    """The best players of a character, overall or against one character.
    character (required), opponent (optional), min_games (default 30), min_rank (the player's
    highest rank on the character; 1 = any ranked player), sort (win_rate, games, rank),
    limit (<= 100), offset."""
    character = arg_int("character", 0, CHARACTERS - 1)
    if character is None:
        abort(400, "character is required")
    opponent = arg_int("opponent", 0, CHARACTERS - 1)
    min_games = max(arg_int("min_games", 1) or 30, 1)
    min_rank = arg_int("min_rank", 1, 40)
    sort = request.args.get("sort", "win_rate")
    order = {"win_rate": "score DESC", "games": "games DESC", "rank": "max_level IS NULL, max_level DESC, score DESC"}.get(sort)
    if not order:
        abort(400, "sort: win_rate, games, rank")
    limit = min(arg_int("limit", 1) or 50, 100)
    offset = min(arg_int("offset", 0) or 0, 10000)
    cur = connect().cursor()
    # games=ranked (default): only ranked matches (both sides ranked); all: player matches too,
    # where a good player beating friends 200-10 says little.
    ranked = request.args.get("games", "ranked") != "all"
    g_col, w_col = ("ranked_games", "ranked_wins") if ranked else ("games", "wins")
    if opponent is not None:
        src = (f"SELECT pm.steamid64, pm.{g_col} games, pm.{w_col} wins, pm.last_played FROM player_matchups pm "
               f"WHERE pm.toon = ? AND pm.opp_toon = ? AND pm.{g_col} >= ?")
        args = [character, opponent, min_games]
    elif ranked:
        src = ("SELECT pm.steamid64, SUM(pm.ranked_games) games, SUM(pm.ranked_wins) wins, MAX(pm.last_played) last_played "
               "FROM player_matchups pm WHERE pm.toon = ? GROUP BY pm.steamid64 HAVING games >= ?")
        args = [character, min_games]
    else:
        src = ("SELECT pc.steamid64, pc.replays games, pc.wins, pc.last_played FROM player_characters pc "
               "WHERE pc.toon = ? AND pc.replays >= ?")
        args = [character, min_games]
    sql = ("SELECT s.steamid64, p.name, p.country, s.games, s.wins, s.last_played, pc.max_level, pc.last_level, "
           + wilson("s.wins", "s.games") + " AS score, COUNT(*) OVER () AS total "
           "FROM (" + src + ") s JOIN players p ON p.steamid64 = s.steamid64 "
           "LEFT JOIN player_characters pc ON pc.steamid64 = s.steamid64 AND pc.toon = ? "
           + ("WHERE pc.max_level >= ? " if min_rank else "") +
           "ORDER BY " + order + ", s.steamid64 LIMIT ? OFFSET ?")
    cur.execute(sql, args + [character] + ([min_rank] if min_rank else []) + [limit, offset])
    out = rows(cur)
    total = out[0]["total"] if out else 0
    for r in out:
        r.pop("total", None)
        r["score"] = round(r["score"], 4)
        r["steamid64"] = str(r["steamid64"])
    return jsonify({"character": character, "opponent": opponent, "min_games": min_games, "ranked_only": ranked,
                    "total": total, "players": out})


# ---- player profile (migration 010) ---------------------------------------------------------

# Best and worst matchup: only opponents with at least this many games, so that 2 wins out of 2
# is not a "best matchup"; when fewer than two matchups reach it (a newer player), the lower one.
MATCHUP_MIN_GAMES = (20, 5)


@stats.route("/api/v2/capabilities")
def capabilities():
    """What this server answers beyond the first API v2. Clients (the mod) ask this before using
    a newer endpoint: a server without it answers 404, and the feature stays hidden there."""
    return jsonify({
        "player_profile": 1,
        # migration 009: replays carry stage, bgm, colours, rules, netplay, Stylish and rounds;
        # /replays filters stage, rounds_to_win, netplay
        "match_settings": 1,
        # migration 012: /stats/rivalries; the overview's stages, music, colours, online/local
        # and stylish; the profile's "tastes"
        "rivalries": 1,
        "tastes": 1,
        # /stats/rivalries takes q, sort, order and offset; /replays filters stylish, round_time
        # and recorder_name (who uploaded it, by name)
        "rivalry_search": 1,
        "replay_filters": 2,
        # /players/<id>/rank_series: every ranked match (the rank chart's one line); the profile no
        # longer carries "rank_history" (older clients ask /history, still answered)
        "rank_series": 1,
    })


@stats.route("/api/v2/stats/rivalries")
def rivalries():
    """The pairs of players who met most (migration 012: pairs with at least RIVALRY_MIN_GAMES
    games). Each: both accounts (a, b, their names and the character each used most against the
    other), games, a_wins, b_wins (the rest are draws), last_played (UTC). The replays of a pair:
    /api/v2/replays?player=<a>&opponent=<b>.
      q=<name part> (2+ characters)   pairs with a player who used a name containing it; that
                                      player is put on the left (a)
      sort=games|player|record|opponent|last   (default games); record = a's share of the wins
      order=asc|desc                  (default desc; player / opponent names: asc first)
      limit (default 10, max 100), offset (max 5000)
    Also: pairs (every pair in the table), matched (the pairs this q / sort lists)."""
    limit = min(arg_int("limit", 1) or 10, 100)
    offset = min(arg_int("offset", 0) or 0, 5000)
    q = (request.args.get("q") or "").strip()
    sort = request.args.get("sort") or "games"
    if sort not in ("games", "player", "record", "opponent", "last"):
        abort(400, "sort: games, player, record, opponent or last")
    desc = (request.args.get("order") or ("asc" if sort in ("player", "opponent") else "desc")) != "asc"
    cur = connect().cursor()
    cur.execute("SELECT COUNT(*) FROM player_rivalries")
    total = cur.fetchone()[0]
    cols = "r.a, r.b, r.games, r.a_wins, r.b_wins, r.last_played, pa.name, pb.name"
    joins = "LEFT JOIN players pa ON pa.steamid64 = r.a LEFT JOIN players pb ON pb.steamid64 = r.b"
    if q:
        if len(q) < 2:
            abort(400, "q needs at least 2 characters")
        # the accounts that used the name, then their pairs (a few per player), sorted here
        cur.execute("SELECT DISTINCT steamid64 FROM player_names WHERE name LIKE ? LIMIT 500", (f"%{escape_like(q)}%",))
        ids = [r[0] for r in cur.fetchall()]
        found = []
        if ids:
            marks = ",".join("?" * len(ids))
            cur.execute(f"SELECT {cols} FROM player_rivalries r {joins} WHERE r.a IN ({marks}) OR r.b IN ({marks}) "
                        "ORDER BY r.games DESC LIMIT 2000", ids + ids)
            found = cur.fetchall()
        mine = set(ids)
        rows = []
        for a, b, g, aw, bw, lp, an, bn in found:
            if a not in mine and b in mine:   # the searched player on the left
                a, b, aw, bw, an, bn = b, a, bw, aw, bn, an
            rows.append((a, b, g, aw, bw, lp, an, bn))
        key = {"games": lambda r: (r[2], r[5] or datetime.min),
               "player": lambda r: ((r[6] or "").lower(), -r[2]),
               "opponent": lambda r: ((r[7] or "").lower(), -r[2]),
               "record": lambda r: (r[3] / r[2] if r[2] else 0, r[2]),
               "last": lambda r: (r[5] or datetime.min, r[2])}[sort]
        rows.sort(key=key, reverse=desc)
        matched = len(rows)
        rows = rows[offset:offset + limit]
    else:
        d = "DESC" if desc else "ASC"
        order = {"games": f"r.games {d}, r.last_played {d}",
                 "player": f"pa.name {d}, r.games DESC",
                 "opponent": f"pb.name {d}, r.games DESC",
                 "record": f"r.a_wins / r.games {d}, r.games DESC",
                 "last": f"r.last_played {d}, r.games DESC"}[sort]
        cur.execute(f"SELECT {cols} FROM player_rivalries r {joins} ORDER BY {order} LIMIT ? OFFSET ?", (limit, offset))
        rows = cur.fetchall()
        matched = total
    out = [{"a": str(a), "b": str(b), "games": g, "a_wins": aw, "b_wins": bw, "rank": None,
            "last_played": lp.isoformat(sep=" ") if lp else None, "a_name": an or "?", "b_name": bn or "?"}
           for a, b, g, aw, bw, lp, an, bn in rows]
    # each pair's place among the biggest (by games), the "#" column whatever the order
    for r in out:
        cur.execute("SELECT COUNT(*) FROM player_rivalries WHERE games > ?", (r["games"],))
        r["rank"] = cur.fetchone()[0] + 1
    # the character each side used most in the pair's games (player_opponents)
    for r in out:
        for me, other in (("a", "b"), ("b", "a")):
            cur.execute("SELECT toon FROM player_opponents WHERE steamid64 = ? AND opp_steamid64 = ? "
                        "ORDER BY games DESC LIMIT 1", (int(r[me]), int(r[other])))
            row = cur.fetchone()
            r[me + "_character"] = row[0] if row else None
    steam = known_steam(cur, [int(x) for r in out for x in (r["a"], r["b"])])
    return jsonify({"rivalries": out, "pairs": total, "matched": matched, "min_games": RIVALRY_MIN_GAMES, "steam": steam})


# How many players reached each highest rank, overall and per character: one pass over
# player_characters (61k rows, ~50 ms) at most every RANKS_MINUTES per worker process, instead of
# on every profile. {None: {level: players}, character: {level: players}}
RANKS_MINUTES = 10
_ranks = {"made": None, "by": {}}
_ranks_lock = threading.Lock()


def rank_counts(cur):
    with _ranks_lock:
        if _ranks["made"] and datetime.utcnow() - _ranks["made"] < timedelta(minutes=RANKS_MINUTES):
            return _ranks["by"]
    by = {None: {}}
    cur.execute("SELECT toon, max_level, COUNT(*) FROM player_characters WHERE max_level > 0 GROUP BY toon, max_level")
    for t, lv, n in cur.fetchall():
        by.setdefault(t, {})[lv] = n
    cur.execute("SELECT m, COUNT(*) FROM (SELECT MAX(max_level) m FROM player_characters WHERE max_level > 0 GROUP BY steamid64) s GROUP BY m")
    for lv, n in cur.fetchall():
        by[None][lv] = n
    with _ranks_lock:
        _ranks["made"], _ranks["by"] = datetime.utcnow(), by
    return by


def standing_of(cur, level, character=None):
    """How a highest rank compares: ranked players (on the character, or their best character),
    how many reached a higher one, how many the same."""
    counts = rank_counts(cur).get(character, {})
    return {"ranked_players": sum(counts.values()), "higher": sum(n for lv, n in counts.items() if lv > level),
            "same": counts.get(level, 0)}


def known_steam(cur, ids):
    """Steam names and avatars already stored (steam_profiles, migration 007) for these accounts:
    sent with the profile, so the page does not have to ask for them one call later. The ones not
    stored yet are fetched in the background (steam_profiles.queue) for the page's next ask."""
    ids = [int(i) for i in dict.fromkeys(ids) if i]
    if not ids:
        return {}
    cur.execute("SELECT steamid64, name, avatar, aliases, ok, fetched FROM steam_profiles WHERE steamid64 IN (%s)" % ",".join("?" * len(ids)), ids)
    out, have, now = {}, set(), datetime.utcnow()
    for sid, name, avatar, aliases, ok, fetched in cur.fetchall():
        if ok and now - fetched <= FRESH:
            have.add(sid)
        elif not ok and now - fetched <= RETRY_MISSING:
            have.add(sid)
        if ok:
            out[str(sid)] = {"name": name, "avatar": avatar, "aliases": json.loads(aliases) if aliases else []}
    steam_queue([str(i) for i in ids if i not in have])
    return out


@stats.route("/api/v2/players/<int:steamid>/profile")
def player_profile(steamid):
    """Everything a player page shows, in one answer: who they are (names, highest rank, games,
    win rate), every character they play with its highest rank and when they first reached it,
    their record against each character (with the best and worst), the players they met most,
    and when they play (hours of the day in UTC, and their own UTC offset when known).
    character (optional): only games on that character, for everything but the list of
    characters. opponents (default 100, max 300): how many of the players they met most.
    The match history is /api/v2/replays?player=<id>.
    An account with no replay on the database: 404 {"error": "player_not_found"} (api_v2.player_not_found)."""
    character = arg_int("character", 0, CHARACTERS - 1)
    n_opp = min(arg_int("opponents", 1) or 100, 300)
    cur = connect().cursor()
    cur.execute("SELECT name, replays, uploads, last_played FROM players WHERE steamid64 = ?", (steamid,))
    p = cur.fetchone()
    if not p:
        return player_not_found()
    name, replays, uploads, last_played = p
    iso = lambda d: d.isoformat(sep=" ") if d else None
    cur.execute("SELECT name FROM player_names WHERE steamid64 = ? ORDER BY last_used DESC", (steamid,))
    names = [n for (n,) in cur.fetchall() if n != name]

    # Every character: games, wins, highest rank, latest rank.
    cur.execute("SELECT toon, replays, wins, max_level, last_level, last_played FROM player_characters "
                "WHERE steamid64 = ? ORDER BY replays DESC", (steamid,))
    chars = [{"character": t, "games": g, "wins": w, "max_level": ml or None, "last_level": ll or None,
              "last_played": iso(lp), "max_level_reached": None} for t, g, w, ml, ll, lp in cur.fetchall()]
    # When each highest rank was first reached: the first day (migration 011) at that rank.
    ranked = [c for c in chars if c["max_level"]]
    if ranked:
        cur.execute("SELECT d.toon, MIN(d.max_level_at) FROM player_rank_days d JOIN player_characters c "
                    "ON c.steamid64 = d.steamid64 AND c.toon = d.toon AND d.max_level = c.max_level "
                    "WHERE d.steamid64 = ? GROUP BY d.toon", (steamid,))
        first = dict(cur.fetchall())
        for c in ranked:
            c["max_level_reached"] = iso(first.get(c["character"]))

    best = max(ranked, key=lambda c: (c["max_level"], c["games"])) if ranked else None
    sel = [c for c in chars if character is None or c["character"] == character]
    games, wins = sum(c["games"] for c in sel), sum(c["wins"] for c in sel)
    char_rank = None
    if character is not None and sel and sel[0]["max_level"]:
        char_rank = {"level": sel[0]["max_level"], "reached": sel[0]["max_level_reached"],
                     **standing_of(cur, sel[0]["max_level"], character)}

    # Against each character: [opponent character, games, wins, ranked games, ranked wins].
    where, args = "steamid64 = ?", [steamid]
    if character is not None:
        where += " AND toon = ?"; args.append(character)
    cur.execute(f"SELECT opp_toon, SUM(games), SUM(wins), SUM(ranked_games), SUM(ranked_wins) FROM player_matchups "
                f"WHERE {where} GROUP BY opp_toon ORDER BY SUM(games) DESC", args)
    matchups = [[int(x) for x in r] for r in cur.fetchall()]

    def pick(worst):
        for need in MATCHUP_MIN_GAMES:
            ok = [m for m in matchups if m[1] >= need]
            if len(ok) >= 2:
                # by win rate; a tie goes to the one with more games
                m = (min if worst else max)(ok, key=lambda m: (m[2] / m[1], m[1] if not worst else -m[1]))
                return {"character": m[0], "games": m[1], "wins": m[2], "min_games": need}
        return None

    # The players met most (migration 010).
    cur.execute(f"SELECT o.opp_steamid64, p.name, o.g, o.w, o.lp FROM (SELECT opp_steamid64, SUM(games) g, SUM(wins) w, "
                f"MAX(last_played) lp FROM player_opponents WHERE {where} GROUP BY opp_steamid64 ORDER BY g DESC, lp DESC LIMIT ?) o "
                f"LEFT JOIN players p ON p.steamid64 = o.opp_steamid64 ORDER BY o.g DESC, o.lp DESC", args + [n_opp])
    opponents = [{"steamid64": str(o), "name": nm or "?", "games": int(g), "wins": int(w), "last_played": iso(lp)}
                 for o, nm, g, w, lp in cur.fetchall()]
    cur.execute(f"SELECT COUNT(DISTINCT opp_steamid64) FROM player_opponents WHERE {where}", args)
    opponents_total = cur.fetchone()[0]

    # Games by hour of the day in UTC (only matches whose UTC time is known), and the player's
    # own offset when they uploaded replays themselves (recorder_tz, minutes east of UTC).
    hours = [0] * 24
    cur.execute(f"SELECT hour, SUM(games) FROM player_hours WHERE {where} GROUP BY hour", args)
    for h, n in cur.fetchall():
        hours[h] = int(n)
    cur.execute("SELECT tz FROM recorder_tz WHERE recorder_steamid64 = ?", (steamid,))
    tz = cur.fetchone()

    # Match-setting favourites (migration 012), most played first: [[kind, k1, k2, games]]
    cur.execute("SELECT kind, k1, k2, games FROM player_tastes WHERE steamid64 = ? ORDER BY games DESC", (steamid,))
    tastes = [[int(x) for x in r] for r in cur.fetchall()]

    # The rank chart is /rank_series (every ranked match), asked for by the page itself.
    extra = {}
    # Steam names and avatars of everyone on the page that the server already knows.
    extra["steam"] = known_steam(cur, [steamid] + [int(o["steamid64"]) for o in opponents])

    return jsonify({**extra,
        "steamid64": str(steamid), "name": name, "names": names, "replays": replays, "uploads": uploads,
        "last_played": iso(last_played), "character": character, "games": games, "wins": wins,
        "characters": chars,
        "best_rank": {"character": best["character"], "level": best["max_level"], "reached": best["max_level_reached"],
                      **standing_of(cur, best["max_level"])} if best else None,
        "character_rank": char_rank,
        "matchups": matchups, "matchup_columns": ["opponent_character", "games", "wins", "ranked_games", "ranked_wins"],
        "best_matchup": pick(False), "worst_matchup": pick(True),
        "opponents": opponents, "opponents_total": opponents_total,
        "hours_utc": hours, "hours_games": sum(hours), "tz": tz[0] if tz else None,
        # kind 1 stage (k1 = id), 2 music (k1 = bgm id), 3 colour (k1 character, k2 slot), 4 online
        # (k1 1 online, 0 local), 5 Stylish (k1 character, k2 1 Stylish, 0 Technical)
        "tastes": tastes,
    })
