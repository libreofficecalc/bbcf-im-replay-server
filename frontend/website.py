"""The replay website (frontend/web) at the root of the frontend server; the old Dash page lives
under /legacy/ (alt_front.py), so it is still there if it is ever needed.

The frontend is what the site's address reaches (port 2000, and port 80 / the domain in front of
it), so the new page is served here rather than by the backend. Everything on it comes from the
backend's /api/v2 and /download: those paths are passed through to the backend on this machine, so
the page works from the same address without the backend's port being reachable from outside.
The visitor's address goes along in X-Forwarded-For, which the backend's rate limiter reads.
"""
import os
import urllib.error
import urllib.request
from urllib.parse import quote
from pathlib import Path

from flask import Response, abort, redirect, request, send_from_directory

WEB_DIR = (Path(__file__).resolve().parent / "web").resolve()
BACKEND = os.environ.get("REPLAY_BACKEND", "http://127.0.0.1:5000").rstrip("/")
# headers of the backend's answer that matter to the page; the rest (server, date, length) are redone here
KEEP = ("Content-Type", "Content-Disposition", "Cache-Control", "ETag", "Last-Modified", "Retry-After")


# Cloudflare keeps the page's code (app.js, the stylesheets) for hours whatever max-age says, so
# a new version would reach visitors hours late. The page asks for each one as name?v=<its last
# change>: a changed file is a new address, which no cache has yet. The page itself is not cached
# by Cloudflare (HTML), so the new addresses go out at once.
_VERSIONED = ("app.js", "app.css", "themes.css")


def _index_html(web_dir):
    html = (web_dir / "index.html").read_text(encoding="utf-8")
    for name in _VERSIONED:
        f = web_dir / name
        if f.exists():
            stamp = "%x" % int(f.stat().st_mtime)
            html = html.replace('"%s"' % name, '"%s?v=%s"' % (name, stamp))
    return html


def _file(name):
    if name == "index.html":
        resp = Response(_index_html(WEB_DIR), mimetype="text/html")
        resp.headers["Cache-Control"] = "public, max-age=600"
        return resp
    resp = send_from_directory(WEB_DIR, name)
    # images never change (a week); the page's own code is checked again every 10 minutes (a 304 when unchanged)
    resp.headers["Cache-Control"] = "public, max-age=%d" % (604800 if name.endswith((".png", ".ico", ".webp")) else 600)
    return resp


def _visitor():
    # through the domain (Cloudflare) the connection comes from Cloudflare; it names the visitor
    return request.headers.get("CF-Connecting-IP") or request.remote_addr or ""


def _forward(path):
    url = BACKEND + path + ("?" + request.query_string.decode("latin-1") if request.query_string else "")
    body = request.get_data() if request.method == "POST" else None
    headers = {"X-Forwarded-For": _visitor()}
    if request.content_type:
        headers["Content-Type"] = request.content_type
    req = urllib.request.Request(url, data=body, headers=headers, method=request.method)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            status, data, src = r.status, r.read(), r.headers
    except urllib.error.HTTPError as e:   # 404, 429... are answers too: passed on as they are
        status, data, src = e.code, e.read(), e.headers
    except (urllib.error.URLError, OSError):
        return Response("The replay server is not answering right now.", status=502, mimetype="text/plain")
    resp = Response(data, status=status)
    for h in KEEP:
        if h in src:
            resp.headers[h] = src[h]
    return resp


def install(server):
    """Adds the website, the pass-through and the old /web/ address to the frontend's Flask server."""

    @server.route("/")
    def site_index():
        return _file("index.html")

    @server.route("/<any(app.css, app.js, themes.css, themes.js, gamedata.js, favicon.ico, logo.png):name>")
    def site_file(name):
        return _file(name)

    @server.route("/img/colors/<int:c>_<int:slot>.webp")
    def site_colour(c, slot):
        # each character in each of its 24 colours (tools/make_colour_sprites.py)
        if not (0 <= c < 36 and 0 <= slot < 24):
            abort(404)
        return _file("img/colors/%d_%d.webp" % (c, slot))

    @server.route("/img/stages/<int:stage>.webp")
    def site_stage(stage):
        # the stage pictures (tools/make_game_data.py); a stage without one is a 404
        if not 0 <= stage < 256:
            abort(404)
        return _file("img/stages/%d.webp" % stage)

    @server.route("/chars/<int:c>.png")
    def site_portrait(c):
        if not 0 <= c < 36:
            abort(404)
        return _file("chars/%d.png" % c)

    @server.route("/web/")
    @server.route("/web/<path:rest>")
    def site_old_address(rest=""):
        # the page was first published at /web/: those links land on the same page
        return redirect("/", code=301)

    @server.route("/api/v2/<path:rest>", methods=["GET", "POST"])
    def site_api(rest):
        return _forward("/api/v2/" + quote(rest, safe="/"))

    @server.route("/download/<path:name>")
    def site_download(name):
        return _forward("/download/" + quote(name, safe="/"))
