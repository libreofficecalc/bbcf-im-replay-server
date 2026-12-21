"""The replay website (frontend/web: one HTML page, its CSS and JS) served at /web/ of the backend.

Static files only: every number on it comes from /api/v2 on this same server, so it needs no
database access, no extra process and no build step. The public address serves the same page at
its root from the frontend (frontend/website.py, which passes /api/v2 and /download through to
this backend); this copy is for local development and anyone reaching the backend's port directly.
The old Dash page (frontend/alt_front.py) moved to /legacy/ of the frontend.
"""
from pathlib import Path

from flask import Blueprint, Response, abort, send_from_directory

WEB_DIR = (Path(__file__).resolve().parent.parent / "frontend" / "web").resolve()
FILES = ({"index.html", "app.css", "app.js", "themes.css", "themes.js", "gamedata.js", "favicon.ico", "logo.png"}
         | {"chars/%d.png" % c for c in range(36)}
         | {"img/colors/%d_%d.webp" % (c, s) for c in range(36) for s in range(24)}   # tools/make_colour_sprites.py
         | {"img/stages/%d.webp" % s for s in range(256)})                            # tools/make_game_data.py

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


web = Blueprint("web", __name__)


@web.route("/web/")
@web.route("/web/<path:name>")
def site(name="index.html"):
    if name not in FILES:
        abort(404)
    if name == "index.html":   # the same versioned addresses as frontend/website.py
        resp = Response(_index_html(WEB_DIR), mimetype="text/html")
        resp.headers["Cache-Control"] = "public, max-age=600"
        return resp
    resp = send_from_directory(WEB_DIR, name)
    # images never change (a week); the page's own code is checked again every 10 minutes (a 304 when unchanged)
    resp.headers["Cache-Control"] = "public, max-age=%d" % (604800 if name.endswith((".png", ".ico", ".webp")) else 600)
    return resp
