"""BBCF Improvement Mod "Report a bug" relay.

The mod's "Report a bug" button POSTs one zip (logs, settings.ini, maybe a crash dump) here.
This service checks it, e-mails it to the address in its configuration and forgets it. It
stores nothing: the upload is held in memory only for the length of the request, never
written to disk. The only trace is one log line per report (id, size, time, a salted hash of
the sender's IP) for abuse control.

It is deliberately NOT a route of the replay backend: that runs 4 sync gunicorn workers with
a 30 s timeout, and an upload of several MB on a slow line would hold one of them for its
whole length. This is its own process, port and systemd unit, so it cannot take replays down.
It listens on 127.0.0.1 only, behind Caddy (Caddyfile: HTTPS, body cap, timeouts).

POST /api/v1/bugreport   multipart/form-data
    id       BR-XXXX-XXXX (Crockford base32, made by the mod)
    version  mod version, e.g. v9.0.2
    note     first line of the player's note (the whole note is note.txt in the zip)
    name     optional: what the player goes by ("Player name (optional)", at most 32 characters)
    logs     on | off
    crash    yes | no
    report   the zip (application/zip)
Answers 201 {"id"} | 400 bad request | 409 id seen in the last day | 413 too big |
        429 rate limited | 502 the mail could not be sent (the mod keeps it and retries) |
        503 sending is paused (circuit breaker open, or the mail account refused the login).
GET  /api/v1/bugreport/health -> {"ok": true}

Configuration: environment variables (see env.example); the app password and the IP hash salt
preferably as systemd credentials. Nothing secret lives in the mod or in this repository.
"""
import fcntl
import hashlib
import imaplib
import io
import ipaddress
import json
import logging
import lzma
import os
import re
import smtplib
import socket
import ssl
import threading
import time
import urllib.request
import zipfile
from email.message import EmailMessage
from email.utils import make_msgid

from flask import Flask, Request, jsonify, request

MAX_BODY = int(os.environ.get("RELAY_MAX_BODY", 16 << 20))        # the mod keeps zips <= 15 MB
MAX_UNZIPPED = int(os.environ.get("RELAY_MAX_UNZIPPED", 96 << 20))   # zip-bomb guard, whole zip
MAX_ENTRIES = 64
MAX_RATIO = 200                 # an entry that unpacks to more than 200x its packed size is a bomb
RATIO_FREE = 64 << 10           # ... unless it is this small anyway
CAP_SMALL = 64 << 10            # report.json, note.txt
CAP_TEXT = 10 << 20             # any other log or settings file
CAP_LOG = 34 << 20              # DEBUG.txt and DebugHistory/*: sent whole up to 33 MB (moved on at 32 MB)
CAP_DUMP = 60 << 20             # crash.dmp, and crash_report.dmp.lzma as packed
CAP_DUMP_LZMA_RAW = 256 << 20   # what crash_report.dmp.lzma may unpack to (checked by unpacking it)
META_MAX = 16384                # what of report.json goes into the mail body
CHUNK = 64 << 10
PER_IP_PER_HOUR = int(os.environ.get("RELAY_PER_IP_PER_HOUR", 5))
PER_IP_PER_DAY = int(os.environ.get("RELAY_PER_IP_PER_DAY", 10))
PER_NET_PER_HOUR = int(os.environ.get("RELAY_PER_NET_PER_HOUR", 15))   # one /24 (IPv4) or /64 (IPv6)
DAILY_CAP = int(os.environ.get("RELAY_DAILY_CAP", 50))
DAILY_BYTES = int(os.environ.get("RELAY_DAILY_BYTES", 300 << 20))
BREAKER_FAILS = 3              # this many failed sends within an hour ...
BREAKER_SECONDS = 3600         # ... stop sending for an hour
STATE_DIR = os.environ.get("RELAY_STATE_DIR", "/run/bugreport-relay")   # tmpfs: gone at reboot

ID_RE = re.compile(r"^BR-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$")
VERSION_RE = re.compile(r"^[0-9A-Za-z.\- ]{1,40}$")
# Every file the mod can put in a report (BugReport.cpp, Prepare/BuildAndSend).
# Keep in step with BugReportPack::IsAllowedEntry and the reader (BugReportArchive/fetcher.py).
ALLOWED = re.compile(
    r"^(report\.json|note\.txt|settings\.ini|DEBUG\.txt|DEBUG_capture\.txt|"
    r"FrameStallIncidents\.log|DCodeIncidents\.log|DebugHistory/DEBUG_[\w.-]+\.txt|"
    r"CrashReports/Crash_[\w.-]+/(crash_context\.txt|logs\.txt|crash\.dmp|crash_report\.dmp\.lzma)|"
    r"LargeAddressSpace\.log|Updater/updater\.log|Updater/state\.ini|"
    r"palettes\.ini|menus\.ini|controllers\.ini|dummy_actions\.ini|"
    r"ReplayAI/Trainer/installed\.ini|ReplayAI/timing\.ini|"
    r"WindowsErrorReports\.txt|GameFolder\.txt|Modules\.txt|"
    r"BotWorkers/DEBUG_worker[0-9]{1,3}(_try[0-9]{1,3})?\.txt|"
    r"Incidents/late_device_[0-9]{8}_[0-9]{6}\.txt)$")

log = logging.getLogger("bugreport-relay")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

def secret(name, env):
    """A secret from a systemd credential (LoadCredential=, a file readable only by this
    service) or, failing that, from the environment."""
    d = os.environ.get("CREDENTIALS_DIRECTORY")
    if d:
        try:
            with open(os.path.join(d, name)) as f:
                v = f.read().strip()
            if v:
                return v
        except OSError:
            pass
    return os.environ.get(env, "").strip()


# Without a fixed secret salt the IP hashes in the journal could be reversed by hashing all
# 2^32 IPv4 addresses; a random one per worker would also break the per-IP limits across the
# two workers. So there is no default: no salt, no service.
_salt = secret("ip_hash_salt", "RELAY_IP_HASH_SALT")
if len(_salt) < 16:
    raise SystemExit("bugreport-relay: RELAY_IP_HASH_SALT (or the ip_hash_salt credential) must be "
                     "set to a random string of at least 16 characters, e.g. `openssl rand -hex 32`")

# Two accounts: the sender, whose app password is the only mail secret on this server, and a
# receiver with no credential here at all. If they were the same account, whoever stole the
# app password could read every report ever received.
_mail_to = os.environ.get("MAIL_TO", "").strip().lower()
if not _mail_to:
    raise SystemExit("bugreport-relay: MAIL_TO must be set (the receiving account)")
if _mail_to in {os.environ.get(k, "").strip().lower() for k in ("SMTP_USER", "MAIL_FROM")} - {""}:
    raise SystemExit("bugreport-relay: MAIL_TO must be a different account from SMTP_USER/MAIL_FROM "
                     "(the sending account's password lives on this server; the receiving one's must not)")


class InMemoryRequest(Request):
    """Werkzeug spools uploads over 500 KB to a temporary file; keep them in memory instead,
    so a report never touches the disk."""

    def _get_file_stream(self, total_content_length, content_type, filename=None, content_length=None):
        return io.BytesIO()


app = Flask(__name__)
app.request_class = InMemoryRequest
app.config["MAX_CONTENT_LENGTH"] = MAX_BODY          # 413 from Content-Length, before reading
# Werkzeug applies this to its parse buffer too (64 KB reads), not only to the text fields:
# at 64 KB every real upload was refused with 413. The body as a whole is capped above.
app.config["MAX_FORM_MEMORY_SIZE"] = 1 << 20


def ip_hash(ip):
    return hashlib.sha256((_salt + (ip or "")).encode()).hexdigest()[:12]


def client_ip():
    """The sender's address. gunicorn listens on 127.0.0.1 only and Caddy in front of it
    overwrites X-Forwarded-For with the address it saw, so the header is believed only when
    the request came from the local proxy, and only its last value (what that proxy added) is
    used: anything a client puts in the header itself comes before it."""
    remote = request.remote_addr or ""
    if remote in ("127.0.0.1", "::1"):
        fwd = request.headers.get("X-Forwarded-For", "")
        last = fwd.split(",")[-1].strip()
        if last:
            try:
                return str(ipaddress.ip_address(last))
            except ValueError:
                pass
    return remote


def net_of(ip):
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return ip or ""
    return str(ipaddress.ip_network("%s/%d" % (addr, 24 if addr.version == 4 else 64), strict=False))


class Limits:
    """Rate limits and the send circuit breaker, shared by every worker: a small JSON file under
    a lock, on tmpfs. It holds only IP hashes, timestamps, sizes and ids for at most a day.

    ips/nets  hash -> [t]          per IP (a day) and per /24 (an hour)
    day       [[t, bytes]]         every counted report, for the count and byte budgets
    ids       id -> t              409 for an id seen in the last day
    fails     [t]                  failed sends; BREAKER_FAILS in an hour opens the breaker
    breaker_until t                no send is tried before then
    auth_stop true                 the mail account refused our login: nothing is sent until
                                   the service restarts (systemd empties /run/bugreport-relay)
    """

    def __init__(self, directory):
        self.path = os.path.join(directory, "limits.json")
        os.makedirs(directory, exist_ok=True)

    def _locked(self, fn):
        now = time.time()
        with open(self.path + ".lock", "a+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            try:
                with open(self.path) as f:
                    st = json.load(f)
            except FileNotFoundError:
                st = {}
            except (OSError, ValueError) as e:
                log.warning("limits state unreadable (%s), starting it empty", type(e).__name__)
                st = {}
            try:
                st = self._normalize(st, now)
            except (TypeError, KeyError, IndexError, AttributeError, ValueError) as e:
                # An older or damaged layout (e.g. "day" as plain timestamps) must not turn every
                # report into a 500: forget it, like a reboot would.
                log.warning("limits state in an unknown format (%s), starting it empty", type(e).__name__)
                st = self._normalize({}, now)
            result, changed = fn(st, now)
            if changed:
                tmp = self.path + ".tmp"
                with open(tmp, "w") as f:
                    json.dump(st, f)
                os.replace(tmp, self.path)
            return result

    @staticmethod
    def _normalize(st, now):
        st = {
            "ips": {k: w for k, v in st.get("ips", {}).items() if (w := [float(t) for t in v if now - t < 86400])},
            "nets": {k: w for k, v in st.get("nets", {}).items() if (w := [float(t) for t in v if now - t < 3600])},
            "day": [[float(e[0]), int(e[1])] for e in st.get("day", []) if now - e[0] < 86400],
            "ids": {k: float(t) for k, t in st.get("ids", {}).items() if now - t < 86400},
            "fails": [float(t) for t in st.get("fails", []) if now - t < 3600],
            "breaker_until": float(st.get("breaker_until", 0)),
            "auth_stop": bool(st.get("auth_stop", False)),
        }
        return st

    @staticmethod
    def _verdict(st, now, iphash, nethash, size):
        if st["auth_stop"]:
            return (503, "reports are paused, try again later")
        if st["breaker_until"] > now:
            return (503, "reports are paused, try again later")
        mine = st["ips"].get(iphash, [])
        if len(mine) >= PER_IP_PER_DAY or len([t for t in mine if now - t < 3600]) >= PER_IP_PER_HOUR:
            return (429, "too many reports from here, try again later")
        if len(st["nets"].get(nethash, [])) >= PER_NET_PER_HOUR:
            return (429, "too many reports from here, try again later")
        if len(st["day"]) >= DAILY_CAP or sum(e[1] for e in st["day"]) + size > DAILY_BYTES:
            return (429, "the daily report limit is reached, try again tomorrow")
        return None

    def precheck(self, iphash, nethash, size):
        """Read-only, before the upload is parsed or unpacked: refuse early what would be
        refused anyway, so a flood costs no zip work."""
        return self._locked(lambda st, now: (self._verdict(st, now, iphash, nethash, size), False))

    def check_and_take(self, iphash, nethash, report_id, size):
        """(verdict, slot): verdict None means the report may be sent; slot is what
        give_back() needs to return exactly this report's entries."""
        def take(st, now):
            if report_id in st["ids"]:
                return ((409, "id already received"), None), False
            v = self._verdict(st, now, iphash, nethash, size)
            if v:
                return (v, None), False
            st["ips"].setdefault(iphash, []).append(now)
            st["nets"].setdefault(nethash, []).append(now)
            st["day"].append([now, size])
            st["ids"][report_id] = now
            return (None, (iphash, nethash, report_id, now)), True
        return self._locked(take)

    def give_back(self, slot):
        """The send failed for a reason that is not the sender's doing: the mod retries the same
        id later, so remove exactly the entries this request stored."""
        iphash, nethash, report_id, t = slot

        def back(st, now):
            if st["ids"].get(report_id) == t:
                del st["ids"][report_id]
            for lst in (st["ips"].get(iphash, []), st["nets"].get(nethash, [])):
                if t in lst:
                    lst.remove(t)
            st["day"] = [e for e in st["day"] if e[0] != t]
            return None, True
        self._locked(back)

    def record_failure(self):
        """A send failed. Returns True when this failure opened the breaker."""
        def fail(st, now):
            st["fails"].append(now)
            if len(st["fails"]) >= BREAKER_FAILS and st["breaker_until"] <= now:
                st["breaker_until"] = now + BREAKER_SECONDS
                st["fails"] = []
                return True, True
            return False, True
        return self._locked(fail)

    def stop_for_auth(self):
        def stop(st, now):
            st["auth_stop"] = True
            return None, True
        self._locked(stop)


limits = Limits(STATE_DIR)


def clean_line(s, n):
    s = "".join(ch for ch in (s or "") if ch.isprintable())
    return s[:n]


class Reject(Exception):
    pass


def entry_cap(name):
    if name in ("report.json", "note.txt"):
        return CAP_SMALL
    if name.endswith("/crash.dmp") or name.endswith("/crash_report.dmp.lzma"):
        return CAP_DUMP
    if name == "DEBUG.txt" or name.startswith("DebugHistory/"):
        return CAP_LOG
    return CAP_TEXT


class LzmaDumpCheck:
    """Unpacks a crash_report.dmp.lzma as it streams past (the mod writes the LZMA "alone"
    format, BugReportPack::LzmaCompressFile) and throws the output away: it has to decode to the
    end, to a minidump, to exactly the size its header declares and to at most
    CAP_DUMP_LZMA_RAW. Output is pulled in bounded pieces, so a bomb costs time, never memory."""

    def __init__(self):
        self.d = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE, memlimit=256 << 20)
        self.header = b""
        self.declared = None
        self.out = 0
        self.first = b""

    def _take(self, data):
        while True:
            piece = self.d.decompress(data, max_length=CHUNK)
            data = b""
            if len(self.first) < 4:
                self.first += piece[:4 - len(self.first)]
                if len(self.first) >= 4 and self.first != b"MDMP":
                    raise Reject("crash_report.dmp.lzma is not a minidump")
            self.out += len(piece)
            if self.out > CAP_DUMP_LZMA_RAW or (self.declared is not None and self.out > self.declared):
                raise Reject("crash_report.dmp.lzma unpacks too large")
            if self.d.eof or not piece:
                return

    def feed(self, chunk):
        if self.d.eof:
            if chunk:
                raise Reject("data after the end of crash_report.dmp.lzma")
            return
        if self.declared is None:
            self.header += chunk[:13 - len(self.header)]
            if len(self.header) >= 13:
                declared = int.from_bytes(self.header[5:13], "little")
                if declared == 0xFFFFFFFFFFFFFFFF or declared > CAP_DUMP_LZMA_RAW or declared < 4:
                    raise Reject("crash_report.dmp.lzma has a bad size")
                self.declared = declared
        try:
            self._take(chunk)
        except lzma.LZMAError:
            raise Reject("crash_report.dmp.lzma does not unpack")
        if self.d.eof and self.d.unused_data:
            raise Reject("data after the end of crash_report.dmp.lzma")

    def finish(self):
        if not self.d.eof and self.declared is not None:
            try:
                self._take(b"")
            except lzma.LZMAError:
                raise Reject("crash_report.dmp.lzma does not unpack")
        if not self.d.eof or self.out != self.declared:
            raise Reject("crash_report.dmp.lzma is cut short")


def _check_and_copy(z, out):
    infos = z.infolist()
    if not infos or len(infos) > MAX_ENTRIES:
        raise Reject("wrong number of files")
    names = [i.filename for i in infos]
    bad = [n for n in names if ".." in n or not ALLOWED.match(n)]
    if bad:
        raise Reject("unexpected files: " + ", ".join(clean_line(b, 60) for b in bad[:5]))
    if len(set(names)) != len(names):
        raise Reject("duplicate files")
    if "report.json" not in names:
        raise Reject("no report.json")
    if sum(i.file_size for i in infos) > MAX_UNZIPPED:
        raise Reject("too large unpacked")
    for i in infos:
        if i.flag_bits & 0x1:
            raise Reject("encrypted entry")
        if i.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise Reject("unsupported compression")
        if i.file_size > entry_cap(i.filename):
            raise Reject("file too large: " + i.filename)
        if i.file_size > RATIO_FREE and i.file_size > MAX_RATIO * max(i.compress_size, 1):
            raise Reject("suspicious compression ratio: " + i.filename)

    listing, meta, total = [], b"", 0
    for i in infos:
        cap = entry_cap(i.filename)
        is_dump = i.filename.endswith("/crash.dmp")
        lz = LzmaDumpCheck() if i.filename.endswith("/crash_report.dmp.lzma") else None
        zi = zipfile.ZipInfo(i.filename, date_time=i.date_time)
        zi.compress_type = zipfile.ZIP_STORED if lz else zipfile.ZIP_DEFLATED
        size = 0
        # The declared sizes above are only claims; these counters hold whatever is really in it.
        # ZipExtFile checks the CRC when the entry is read to its end.
        with z.open(i) as src, out.open(zi, "w") as dst:
            while True:
                chunk = src.read(CHUNK)
                if not chunk:
                    break
                if size == 0 and is_dump and not chunk.startswith(b"MDMP"):
                    raise Reject("crash.dmp is not a minidump")
                if lz:
                    lz.feed(chunk)
                elif not is_dump and b"\0" in chunk:
                    raise Reject("binary data in " + i.filename)
                size += len(chunk)
                total += len(chunk)
                if size > cap or total > MAX_UNZIPPED:
                    raise Reject("file too large: " + i.filename)
                if i.filename == "report.json" and len(meta) < META_MAX:
                    meta += chunk[:META_MAX - len(meta)]
                dst.write(chunk)
        if is_dump and size < 4:
            raise Reject("crash.dmp is not a minidump")
        if lz:
            lz.finish()
        listing.append((i.filename, size))
    return listing, meta.decode("utf-8", "replace")


def check_zip(data):
    """(error, names, report_json, repacked) - error is None when the zip is acceptable.

    The upload itself is never passed on: every accepted entry is copied, checked while it is
    copied, into a new zip made here, and only that new zip is mailed. Anything a crafted zip
    carries besides the entries' contents (comments, extra fields, data between entries, a
    second central directory) is dropped."""
    buf = io.BytesIO()
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z, zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as out:
            listing, meta = _check_and_copy(z, out)
        return None, listing, meta, buf.getvalue()
    except Reject as e:
        return str(e), None, None, None
    except Exception as e:   # BadZipFile, zlib.error, RuntimeError (encrypted), NotImplementedError, ...
        return "bad zip (%s)" % type(e).__name__, None, None, None


TEMPORARY, USED, AUTH = "temporary", "used", "auth"


def classify_failure(e):
    """What a failed send means for the limits.
    TEMPORARY  the mail backend could not be reached, or said "try again later" (4xx): the
               report never left, its slot is given back and the mod retries.
    USED       the backend took the attempt and refused it (5xx, refused recipients, refused
               data, anything unexpected): the slot stays used, or a flood of reports built
               to be refused would cost nothing while burning the account's reputation.
    AUTH       the account itself was refused: nothing more is tried until a restart."""
    if isinstance(e, smtplib.SMTPAuthenticationError):
        return AUTH
    if isinstance(e, (smtplib.SMTPDataError, smtplib.SMTPRecipientsRefused)):
        return USED
    if isinstance(e, smtplib.SMTPResponseException):
        return TEMPORARY if 400 <= e.smtp_code < 500 else USED
    if isinstance(e, (smtplib.SMTPServerDisconnected, smtplib.SMTPConnectError,
                      ConnectionError, socket.timeout, socket.gaierror, TimeoutError)):
        return TEMPORARY
    if isinstance(e, OSError) and not isinstance(e, ssl.SSLError):
        return TEMPORARY
    return USED


SUBJECT_PREFIX = "[BBCF-IM bug]"


def defang(text):
    """Player text goes into the mail as plain text that no client turns into a link."""
    text = re.sub(r"(?i)\b([a-z][a-z0-9+.-]*)://", r"\1[:]//", text)
    return re.sub(r"(?i)\bwww\.", "www[.]", text)


def build_message(rid, version, note, logs, crash, data, names, meta, name=""):
    """The mail: everything the player (or whoever posted) wrote is labelled untrusted and
    defanged; nothing in it is a link or markup the relay vouches for. Plain text only."""
    to = os.environ["MAIL_TO"]
    sender = os.environ.get("MAIL_FROM") or os.environ.get("SMTP_USER") or "bugreport-relay@localhost"
    msg = EmailMessage()
    subject = "%s %s %s" % (SUBJECT_PREFIX, rid, version)
    if name:
        subject += " - name: " + defang(name)
    if note:
        subject += " - player text: " + defang(note[:100])
    msg["Subject"] = subject
    msg["From"] = sender
    msg["To"] = to
    msgid = make_msgid(idstring=rid.replace("-", ""), domain=sender.rpartition("@")[2] or "localhost")
    msg["Message-ID"] = msgid
    body = ["Report %s" % rid,
            "Mod version: %s" % version,
            "Debug logs: %s   Crash: %s" % (logs, crash),
            "Player name (untrusted): %s" % (defang(name) if name else "-"),
            "",
            "Files (re-packed and checked by the relay; contents still come from the player):"]
    body += ["  %-60s %10d bytes" % (n, s) for n, s in names]
    body += ["",
             "---- player text (untrusted): first line of the note ----",
             defang(note) if note else "-",
             "---- player text (untrusted): report.json as sent ----",
             defang(meta),
             "---- end of player text ----"]
    msg.set_content("\n".join(body))
    msg.add_attachment(data, maintype="application", subtype="zip", filename="%s.zip" % rid)
    return msg, msgid


def send_mail(rid, version, note, logs, crash, data, names, meta, name=""):
    """Sends the report; returns the Message-ID it gave the mail (for purge_sent)."""
    msg, msgid = build_message(rid, version, note, logs, crash, data, names, meta, name)
    host = os.environ["SMTP_HOST"]
    port = int(os.environ.get("SMTP_PORT", 587))
    security = os.environ.get("SMTP_SECURITY", "starttls").lower()
    user = os.environ.get("SMTP_USER")
    password = secret("smtp_password", "SMTP_PASSWORD")
    timeout = float(os.environ.get("SMTP_TIMEOUT", 30))
    if security == "ssl":
        smtp = smtplib.SMTP_SSL(host, port, timeout=timeout, context=ssl.create_default_context())
    else:
        smtp = smtplib.SMTP(host, port, timeout=timeout)
    try:
        if security == "starttls":
            smtp.starttls(context=ssl.create_default_context())
        if user and password:
            smtp.login(user, password)
        smtp.send_message(msg)
    finally:
        try:
            smtp.quit()
        except Exception:
            pass
    return msgid


# --- Purging the sender's copy ------------------------------------------------------------
# Gmail keeps a copy of everything sent over SMTP in the sender's Sent folder. After each
# send the relay logs into the sender account over IMAP and deletes its copies there and in
# Trash, so the sender mailbox stays empty and a stolen app password finds nothing to read.
# Every relay mail in Sent is swept each time (by subject), so a purge that failed or ran
# before Gmail had filed the message is caught by the next one.

_LIST_RE = re.compile(rb'^\((?P<flags>[^)]*)\) (?:"(?:[^"\\]|\\.)*"|NIL) (?P<name>.+)$')
_purge_lock = threading.Lock()
PURGE_SYNC = False      # tests: purge in the request instead of a background thread


def _imap_quote(name):
    if name.startswith('"') and name.endswith('"'):
        return name
    return '"' + name.replace("\\", "\\\\").replace('"', '\\"') + '"'


def special_folder(list_lines, flag, fallback):
    """The folder LIST marks with a special-use flag (RFC 6154: \\Sent, \\Trash), so a
    Gmail account in another language ("[Gmail]/Enviados") works too."""
    for raw in list_lines or []:
        if isinstance(raw, tuple):          # the name came as a literal: (b'(...) "/" {n}', b'name')
            raw = raw[0].rsplit(b" ", 1)[0] + b' "' + raw[1] + b'"'
        if not isinstance(raw, bytes):
            continue
        m = _LIST_RE.match(raw)
        if m and flag.lower() in m.group("flags").decode("ascii", "replace").lower().split():
            return m.group("name").decode("utf-8", "replace")
    return fallback


def _purge_folder(M, folder, msgid, copy_to=None):
    typ, _ = M.select(_imap_quote(folder))
    if typ != "OK":
        return 0
    uids = set()
    searches = [("SUBJECT", _imap_quote(SUBJECT_PREFIX))]
    if msgid:
        searches.insert(0, ("HEADER", "Message-ID", _imap_quote(msgid)))
    for crit in searches:
        typ, data = M.uid("SEARCH", None, *crit)
        if typ == "OK" and data and data[0]:
            uids.update(data[0].split())
    if uids:
        uidset = b",".join(sorted(uids, key=int)).decode()
        if copy_to:
            # On Gmail, a copy into Trash is what really moves a message out of All Mail;
            # elsewhere it is harmless: the Trash pass below deletes it for good.
            M.uid("COPY", uidset, _imap_quote(copy_to))
        M.uid("STORE", uidset, "+FLAGS.SILENT", "(\\Deleted)")
        M.expunge()
    M.close()
    return len(uids)


def purge_sent(msgid):
    """Deletes the relay's mails from the sender's Sent and Trash. Never raises."""
    if not _purge_lock.acquire(blocking=False):
        return              # another purge is running in this worker; the next send sweeps
    M = None
    try:
        user = os.environ.get("SMTP_USER", "")
        password = secret("smtp_password", "SMTP_PASSWORD")
        timeout = float(os.environ.get("IMAP_TIMEOUT", 20))
        M = imaplib.IMAP4_SSL(os.environ.get("IMAP_HOST", "imap.gmail.com"),
                              int(os.environ.get("IMAP_PORT", 993)),
                              ssl_context=ssl.create_default_context(), timeout=timeout)
        M.login(user, password)
        typ, lines = M.list()
        sent = special_folder(lines, "\\Sent", "[Gmail]/Sent Mail")
        trash = special_folder(lines, "\\Trash", "[Gmail]/Trash")
        n = _purge_folder(M, sent, msgid, copy_to=trash)
        n_trash = _purge_folder(M, trash, msgid)
        log.info("purged %d sent / %d trash copies", n, n_trash)
    except Exception as e:      # the report is delivered already: never fail it over this
        log.warning("imap purge failed: %s", type(e).__name__)
    finally:
        if M is not None:
            try:
                M.logout()
            except Exception:
                pass
        _purge_lock.release()


def schedule_purge(msgid):
    if os.environ.get("IMAP_PURGE", "1") != "1" or not os.environ.get("SMTP_USER"):
        return
    if PURGE_SYNC:
        purge_sent(msgid)
        return
    delay = float(os.environ.get("IMAP_PURGE_DELAY", 5))   # Gmail files the Sent copy a moment later

    def run():
        time.sleep(delay)
        purge_sent(msgid)
    threading.Thread(target=run, daemon=True).start()


def code_span(text):
    """Player text inside a Discord inline code span: no markdown, no masked links, no
    mentions, nothing clickable. A backtick would close the span, so there are none."""
    text = text.replace("`", "'").replace("\n", " ").strip()
    return "`%s`" % text if text else ""


def ping_discord(rid, version, note, logs, crash, size, name=""):
    url = os.environ.get("DISCORD_WEBHOOK_URL")
    if not url:
        return
    text = "New bug report %s (%s, logs %s, crash %s, %d KB)" % (
        code_span(rid), code_span(version), logs, crash, size // 1024)
    if name and code_span(name):
        text += ", name: " + code_span(name)
    if note:
        text += ", player text: " + code_span(note[:150])
    payload = json.dumps({"content": text, "allowed_mentions": {"parse": []},
                          "flags": 4}).encode()        # 4 = SUPPRESS_EMBEDS: no link previews
    req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json",
                                                             "User-Agent": "bugreport-relay"})
    try:
        urllib.request.urlopen(req, timeout=5).read()
    except Exception as e:   # a missing ping must never fail the report
        log.warning("discord ping failed for %s: %s", rid, type(e).__name__)


@app.get("/api/v1/bugreport/health")
def health():
    return jsonify(ok=True)


@app.post("/api/v1/bugreport")
def bugreport():
    ip = client_ip()
    iph, neth = ip_hash(ip), ip_hash(net_of(ip))
    verdict = limits.precheck(iph, neth, request.content_length or 0)
    if verdict:
        log.info("refused early size=%s ip=%s: %d", request.content_length, iph, verdict[0])
        return jsonify(error=verdict[1]), verdict[0]

    rid = request.form.get("id", "")
    if not ID_RE.match(rid):
        return jsonify(error="bad report id"), 400
    version = request.form.get("version", "")
    if not VERSION_RE.match(version):
        return jsonify(error="bad version"), 400
    note = clean_line(request.form.get("note", ""), 120)
    name = clean_line(request.form.get("name", ""), 32).strip()
    logs = "on" if request.form.get("logs") == "on" else "off"
    crash = "yes" if request.form.get("crash") == "yes" else "no"
    upload = request.files.get("report")
    if upload is None:
        return jsonify(error="no report file"), 400
    data = upload.read(MAX_BODY + 1)
    upload.close()
    if not data or len(data) > MAX_BODY:
        return jsonify(error="too big"), 413

    err, names, meta, repacked = check_zip(data)
    size = len(data)
    del data   # only the re-packed copy goes on
    if err:
        log.info("rejected id=%s size=%d ip=%s: %s", rid, size, iph, err)
        return jsonify(error=err), 400

    # the byte budget counts what crossed the wire, the same number the early check used
    verdict, slot = limits.check_and_take(iph, neth, rid, max(request.content_length or 0, size))
    if verdict:
        log.info("refused id=%s size=%d ip=%s: %d", rid, size, iph, verdict[0])
        return jsonify(error=verdict[1]), verdict[0]

    try:
        msgid = send_mail(rid, version, note, logs, crash, repacked, names, meta, name)
    except Exception as e:
        kind = classify_failure(e)
        if kind == TEMPORARY:
            limits.give_back(slot)
        log.error("mail failed id=%s size=%d ip=%s: %s (%s)", rid, size, iph, type(e).__name__, kind)
        if kind == AUTH:
            limits.stop_for_auth()
            log.critical("=" * 70)
            log.critical("THE MAIL ACCOUNT REFUSED THE LOGIN. NOTHING WILL BE SENT UNTIL THE")
            log.critical("SERVICE IS RESTARTED. Check the credential; if it was not changed on")
            log.critical("purpose, treat the account as compromised (README, 'If the account")
            log.critical("is compromised').")
            log.critical("=" * 70)
            return jsonify(error="reports are paused, try again later"), 503
        if limits.record_failure():
            log.critical("%d sends failed within an hour: no send will be tried for %d minutes",
                         BREAKER_FAILS, BREAKER_SECONDS // 60)
        return jsonify(error="the report could not be delivered, the mod will try again later"), 502
    finally:
        del repacked   # nothing of the report outlives the request

    schedule_purge(msgid)
    ping_discord(rid, version, note, logs, crash, sum(s for _, s in names), name)
    log.info("mailed id=%s version=%s files=%d ip=%s", rid, version, len(names), iph)
    return jsonify(id=rid), 201


@app.errorhandler(413)
def too_big(_e):
    return jsonify(error="too big", max=MAX_BODY), 413


if __name__ == "__main__":
    # Development only; production runs under gunicorn (see bugreport-relay.service).
    app.run(host=os.environ.get("RELAY_HOST", "127.0.0.1"), port=int(os.environ.get("RELAY_PORT", 5090)))
