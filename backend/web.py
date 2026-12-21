"""The replay website (frontend/web: one HTML page, its CSS and JS) served at /web/ of the backend.

Static files only: every number on it comes from /api/v2 on this same server, so it needs no
database access, no extra process and no build step. The public address serves the same page at
its root from the frontend (frontend/website.py, which passes /api/v2 and /download through to
this backend); this copy is for local development and anyone reaching the backend's port directly.
The old Dash page (frontend/alt_front.py) moved to /legacy/ of the frontend.
"""
from pathlib import Path

from flask import Blueprint, abort, send_from_directory

WEB_DIR = (Path(__file__).resolve().parent.parent / "frontend" / "web").resolve()
FILES = ({"index.html", "app.css", "app.js", "themes.css", "themes.js", "gamedata.js", "favicon.ico", "logo.png"}
         | {"chars/%d.png" % c for c in range(36)}
         | {"img/colors/%d_%d.webp" % (c, s) for c in range(36) for s in range(24)}   # tools/make_colour_sprites.py
         | {"img/stages/%d.webp" % s for s in range(256)})                            # tools/make_game_data.py

web = Blueprint("web", __name__)


@web.route("/web/")
@web.route("/web/<path:name>")
def site(name="index.html"):
    if name not in FILES:
        abort(404)
    resp = send_from_directory(WEB_DIR, name)
    # images never change (a week); the page's own code is checked again every 10 minutes (a 304 when unchanged)
    resp.headers["Cache-Control"] = "public, max-age=%d" % (604800 if name.endswith((".png", ".ico", ".webp")) else 600)
    return resp
