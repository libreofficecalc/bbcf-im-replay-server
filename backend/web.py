"""The replay website (frontend/web: one HTML page, its CSS and JS) served at /web/.

Static files only: every number on it comes from /api/v2 on this same server, so it needs no
database access, no extra process and no build step. The old Dash page (frontend/alt_front.py)
is untouched and keeps running where it did.
"""
from pathlib import Path

from flask import Blueprint, abort, send_from_directory

WEB_DIR = (Path(__file__).resolve().parent.parent / "frontend" / "web").resolve()
FILES = {"index.html", "app.css", "app.js", "favicon.ico", "logo.png"} | {"chars/%d.png" % c for c in range(36)}

web = Blueprint("web", __name__)


@web.route("/web/")
@web.route("/web/<path:name>")
def site(name="index.html"):
    if name not in FILES:
        abort(404)
    resp = send_from_directory(WEB_DIR, name)
    # images never change (a week); the page's own code is checked again every 10 minutes (a 304 when unchanged)
    resp.headers["Cache-Control"] = "public, max-age=%d" % (604800 if name.endswith((".png", ".ico")) else 600)
    return resp
