"""Checks of the relay's validation and limits, with the mail sending replaced.
    RELAY_STATE_DIR=$(mktemp -d) python -m pytest test_relay.py      (or: python test_relay.py)
"""
import base64
import io
import lzma
import os
import tempfile
import time
import zipfile

os.environ.setdefault("RELAY_STATE_DIR", tempfile.mkdtemp())
os.environ.setdefault("RELAY_PER_IP_PER_HOUR", "5")
os.environ.setdefault("RELAY_IP_HASH_SALT", "test-salt-0123456789abcdef")
os.environ.setdefault("MAIL_TO", "receiver@example.invalid")
for _k in ("SMTP_USER", "SMTP_PASSWORD", "MAIL_FROM", "CREDENTIALS_DIRECTORY", "DISCORD_WEBHOOK_URL"):
    os.environ.pop(_k, None)
import imaplib  # noqa: E402

import relay  # noqa: E402

REAL_SEND = relay.send_mail
sent = []
relay.send_mail = lambda *a: sent.append(a)


def make_zip(files, method=zipfile.ZIP_DEFLATED):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w", method) as z:
        for n, d in files.items():
            z.writestr(n, d)
    return b.getvalue()


GOOD = {"report.json": "{}", "settings.ini": "[x]", "DEBUG_capture.txt": "log\n" * 100}


def post(c, rid, data, version="v9.0.2", ip="1.2.3.4"):
    return c.post("/api/v1/bugreport", data={"id": rid, "version": version, "note": "hello", "logs": "off",
                                            "crash": "no", "report": (io.BytesIO(data), rid + ".zip")},
                  content_type="multipart/form-data", environ_base={"REMOTE_ADDR": ip})


def test_all():
    c = relay.app.test_client()
    assert post(c, "BR-0000-0001", make_zip(GOOD)).status_code == 201
    assert len(sent) == 1
    assert post(c, "BR-0000-0001", make_zip(GOOD)).status_code == 409          # same id again
    # a real-sized report (several MB that do not compress) goes through
    assert post(c, "BR-0000-0040", make_zip({**GOOD, "DEBUG.txt": base64.b64encode(os.urandom(5 << 20))}),
                ip="4.4.4.4").status_code == 201
    assert post(c, "BR-IIII-0001", make_zip(GOOD)).status_code == 400          # not Crockford
    assert post(c, "BR-0000-0002", b"not a zip").status_code == 400
    assert post(c, "BR-0000-0003", make_zip({**GOOD, "../evil.txt": "x"})).status_code == 400
    assert post(c, "BR-0000-0004", make_zip({"settings.ini": "x"})).status_code == 400   # no report.json
    assert post(c, "BR-0000-0005", make_zip(GOOD), version="v9<script>").status_code == 400
    big = os.urandom(relay.MAX_BODY + 10)
    assert post(c, "BR-0000-0006", big).status_code == 413
    # zip bomb: 300 MB of zeros declared
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("report.json", "{}")
        z.writestr("DEBUG.txt", b"\0" * (300 << 20))
    assert post(c, "BR-0000-0007", b.getvalue()).status_code == 400
    # per-IP limit: 4 more allowed (1 used), then 429
    for i in range(4):
        assert post(c, "BR-0000-001%d" % i, make_zip(GOOD)).status_code == 201
    assert post(c, "BR-0000-0020", make_zip(GOOD)).status_code == 429
    assert post(c, "BR-0000-0021", make_zip(GOOD), ip="5.6.7.8").status_code == 201
    # a failed mail is not counted and answers 502
    relay.send_mail = lambda *a: (_ for _ in ()).throw(OSError("smtp down"))
    assert post(c, "BR-0000-0030", make_zip(GOOD), ip="9.9.9.9").status_code == 502
    relay.send_mail = lambda *a: sent.append(a)
    assert post(c, "BR-0000-0030", make_zip(GOOD), ip="9.9.9.9").status_code == 201
    print("all relay checks passed, %d mails" % len(sent))


DUMP = "CrashReports/Crash_2026-12-26_10-00-00/crash.dmp"


def zip_error(files, **kw):
    return relay.check_zip(make_zip(files, **kw))[0]


def test_repack_only_checked_entries():
    """H1: the mail carries a zip built by the relay, never the uploaded bytes."""
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w", zipfile.ZIP_STORED) as z:
        z.comment = b"attacker comment"
        z.writestr("report.json", "{}")
        zi = zipfile.ZipInfo("settings.ini")
        zi.extra = b"\xfe\xca\x04\x00evil"
        z.writestr(zi, "[x]")
    upload = b.getvalue() + b"TRAILING GARBAGE"
    err, names, meta, repacked = relay.check_zip(upload)
    assert err is None and repacked != upload
    z = zipfile.ZipFile(io.BytesIO(repacked))
    assert z.comment == b"" and z.namelist() == ["report.json", "settings.ini"]
    assert all(i.extra == b"" and i.compress_type == zipfile.ZIP_DEFLATED for i in z.infolist())
    assert z.read("settings.ini") == b"[x]" and meta == "{}"
    # what the handler mails is that copy
    got = []
    relay.send_mail = lambda *a: got.append(a)
    c = relay.app.test_client()
    assert post(c, "BR-0001-0001", upload, ip="10.1.0.1").status_code == 201
    assert got[0][5] == repacked
    relay.send_mail = lambda *a: sent.append(a)


def test_content_checks():
    """H1: crash.dmp must be a minidump, text files must be text."""
    assert zip_error({**GOOD, DUMP: b"MDMP" + os.urandom(1000)}) is None
    assert "minidump" in zip_error({**GOOD, DUMP: b"MZ\x90\x00" + os.urandom(1000)})
    assert "minidump" in zip_error({**GOOD, DUMP: b""})
    assert "binary" in zip_error({**GOOD, "DEBUG.txt": b"log\0line"})
    assert "binary" in zip_error({**GOOD, "settings.ini": b"\0"})
    assert "binary" in zip_error({"report.json": b"{\0}"})


NEW_FILES = ["LargeAddressSpace.log", "Updater/updater.log", "Updater/state.ini", "palettes.ini", "menus.ini",
             "controllers.ini", "dummy_actions.ini", "ReplayAI/Trainer/installed.ini", "ReplayAI/timing.ini",
             "WindowsErrorReports.txt", "GameFolder.txt", "Modules.txt", "BotWorkers/DEBUG_worker1.txt",
             "BotWorkers/DEBUG_worker12_try3.txt", "BotWorkers/DEBUG_worker999_try999.txt",
             "Incidents/late_device_20261227_031500.txt"]


def test_everything_report_files():
    """The files added so a report holds everything a player could send: exact names or
    strict patterns (BugReportPack::IsAllowedEntry), nothing near them."""
    for n in NEW_FILES:
        assert relay.ALLOWED.match(n), n
    assert zip_error({**GOOD, **{n: "text\n" for n in NEW_FILES}}) is None
    for n in ["DEBUG_worker1.txt", "BotWorkers/DEBUG_worker.txt", "BotWorkers/DEBUG_worker1234.txt",
              "BotWorkers/DEBUG_workerx.txt", "BotWorkers/DEBUG_worker1_try.txt", "BotWorkers/DEBUG_worker1.log",
              "BotWorkers/sub/DEBUG_worker1.txt", "Incidents/late_device_2026122_031500.txt",
              "Incidents/late_device_20261227_031500.dmp", "Incidents/other.txt", "Updater/other.log",
              "Updater/logs/updater.log", "ReplayAI/Bots/bot.ini", "ReplayAI/Trainer/replayai_train.py",
              "GameDumps/bbcf_2104_crash.mdmp", "palettes.ini.bak", "settings.ini.bak-before-v9.0",
              "Modules.txt/x", "dinput8.dll", "Save/data.sav"]:
        assert not relay.ALLOWED.match(n), n
        assert zip_error({**GOOD, n: "x"}) is not None, n
    # text files are text here too
    assert "binary" in zip_error({**GOOD, "WindowsErrorReports.txt": b"a\0b"})


LZDUMP = "CrashReports/Crash_2026-12-26_10-00-00/crash_report.dmp.lzma"


def alone(data, size=None):
    """data in the LZMA "alone" format the mod writes, with its 13-byte header."""
    raw = lzma.compress(data, format=lzma.FORMAT_ALONE)
    if size is not None:
        raw = raw[:5] + size.to_bytes(8, "little") + raw[13:]
    return raw


def test_lzma_dump():
    """crash_report.dmp.lzma: unpacked while it is checked, must be a whole minidump."""
    import struct
    dump = b"MDMP" + os.urandom(3000) + b"\0" * (2 << 20)
    # the mod writes the uncompressed size into the header (python writes -1: patch it)
    good = alone(dump, len(dump))
    err, names, meta, repacked = relay.check_zip(make_zip({**GOOD, LZDUMP: good}, zipfile.ZIP_STORED))
    assert err is None, err
    z = zipfile.ZipFile(io.BytesIO(repacked))
    assert z.getinfo(LZDUMP).compress_type == zipfile.ZIP_STORED
    assert lzma.LZMADecompressor(format=lzma.FORMAT_ALONE).decompress(z.read(LZDUMP)) == dump
    # not a minidump inside
    assert "minidump" in zip_error({**GOOD, LZDUMP: alone(b"MZ\x90\0" + b"\0" * 5000, 5004)}, method=zipfile.ZIP_STORED)
    # unknown size (-1), size over the cap, size that does not match
    assert "bad size" in zip_error({**GOOD, LZDUMP: alone(dump)}, method=zipfile.ZIP_STORED)
    assert "bad size" in zip_error({**GOOD, LZDUMP: alone(dump, relay.CAP_DUMP_LZMA_RAW + 1)}, method=zipfile.ZIP_STORED)
    assert zip_error({**GOOD, LZDUMP: alone(dump, len(dump) - 10)}, method=zipfile.ZIP_STORED) is not None
    assert zip_error({**GOOD, LZDUMP: alone(dump, len(dump) + 10)}, method=zipfile.ZIP_STORED) is not None
    # truncated, corrupted, garbage, trailing data
    assert "cut short" in zip_error({**GOOD, LZDUMP: good[:len(good) // 2]}, method=zipfile.ZIP_STORED)
    bad = bytearray(good)
    bad[200:260] = os.urandom(60)
    assert zip_error({**GOOD, LZDUMP: bytes(bad)}, method=zipfile.ZIP_STORED) is not None
    assert zip_error({**GOOD, LZDUMP: b"MDMP" + os.urandom(500)}, method=zipfile.ZIP_STORED) is not None
    assert "after the end" in zip_error({**GOOD, LZDUMP: good + b"x" * 100}, method=zipfile.ZIP_STORED)
    # a bomb: 300 MB of zeros packs to ~40 KB; refused once the output passes the cap, cheaply
    bomb = alone(b"MDMP" + bytes(300 << 20), (300 << 20) + 4)
    assert "bad size" in zip_error({**GOOD, LZDUMP: bomb}, method=zipfile.ZIP_STORED)
    bomb = alone(b"MDMP" + bytes(300 << 20), 100)
    t = time.time()
    assert zip_error({**GOOD, LZDUMP: bomb}, method=zipfile.ZIP_STORED) is not None
    assert time.time() - t < 5
    # a dictionary the decoder may not allocate
    huge = bytearray(good)
    struct.pack_into("<I", huge, 1, 0xFFFFFFFF)
    assert zip_error({**GOOD, LZDUMP: bytes(huge)}, method=zipfile.ZIP_STORED) is not None
    # the raw name is not accepted
    assert "unexpected" in zip_error({**GOOD, LZDUMP[:-5]: dump})


def test_unreadable_state_is_forgotten():
    """A limits.json from an older layout, or damaged, is logged and treated as empty, never a 500."""
    import json
    d = tempfile.mkdtemp()
    lim = relay.Limits(d)
    for bad in ('{"day": [1766800000.0, 1766800001.0], "ips": {"x": 5}}',   # old layout: plain timestamps
                '{"ips": [1, 2], "ids": "nope", "fails": {"a": 1}}',
                '[1, 2, 3]', "not json at all", '{"day": [[null, "x"]]}'):
        with open(os.path.join(d, "limits.json"), "w") as f:
            f.write(bad)
        assert lim.precheck("aaaa", "bbbb", 100) is None, bad
        assert lim.check_and_take("aaaa", "bbbb", "BR-0000-00ZZ", 100)[0] is None, bad
        json.load(open(os.path.join(d, "limits.json")))   # rewritten in the current layout
    # and through the handler
    old = relay.limits
    try:
        relay.limits = lim
        with open(os.path.join(d, "limits.json"), "w") as f:
            f.write('{"day": [1766800000.0]}')
        c = relay.app.test_client()
        assert post(c, "BR-0000-00ZY", make_zip(GOOD), ip="10.9.9.9").status_code == 201
    finally:
        relay.limits = old


def test_memory_caps():
    """M1: per-entry caps, total cap and compression ratio, all before anything is unpacked."""
    assert "too large" in zip_error({**GOOD, "note.txt": "x" * (65 << 10)})
    assert "too large" in zip_error({"report.json": " " * (65 << 10)})
    # a log of 1.2 MB of one repeated byte packs ~1000:1
    assert "ratio" in zip_error({**GOOD, "DEBUG.txt": "a" * (1200 << 10)})
    assert "too large" in zip_error({**GOOD, "settings.ini": base64.b64encode(os.urandom(8 << 20))})
    assert "too large" in zip_error({**GOOD, "Updater/updater.log": base64.b64encode(os.urandom(8 << 20))})
    # DEBUG.txt and the history logs go whole up to 33 MB (the mod moves DEBUG.txt on at 32 MB).
    # A 40 KB period is longer than deflate's window: real size, no compression ratio trip.
    period = base64.b64encode(os.urandom(30 << 10))
    assert zip_error({**GOOD, "DEBUG.txt": period * ((33 << 20) // len(period))}) is None
    assert zip_error({**GOOD, "DebugHistory/DEBUG_20261227_001650.txt": period * ((33 << 20) // len(period))}) is None
    assert "too large" in zip_error({**GOOD, "DEBUG.txt": period * ((35 << 20) // len(period))})
    # declared size lies: the headers say 10 bytes, the stream unpacks to 4000 -> refused
    import struct
    lie = bytearray(make_zip({"report.json": "{}", "DEBUG.txt": "y" * 4000}))
    for sig, off in ((b"PK\x03\x04", 22), (b"PK\x01\x02", 24)):
        i = lie.find(sig, lie.find(sig) + 4)          # the second entry
        struct.pack_into("<I", lie, i + off, 10)
    assert relay.check_zip(bytes(lie))[0] is not None
    assert relay.MAX_UNZIPPED <= 100 << 20
    # report.json is read only up to 16 KB into the mail body
    meta = relay.check_zip(make_zip({"report.json": "{" + "x" * 30000 + "}"}))[2]
    assert len(meta) == relay.META_MAX


def test_hostile_zips_are_bad_zip_not_crash():
    """L1: encrypted entries, odd compression methods, broken streams answer 400, no traceback."""
    good = make_zip(GOOD)
    # set the "encrypted" bit in every local and central header
    enc = bytearray(good)
    for sig, off in ((b"PK\x03\x04", 6), (b"PK\x01\x02", 8)):
        i = enc.find(sig)
        while i >= 0:
            enc[i + off] |= 1
            i = enc.find(sig, i + 4)
    assert relay.check_zip(bytes(enc))[0] is not None
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w", zipfile.ZIP_BZIP2) as z:
        z.writestr("report.json", "{}")
    assert relay.check_zip(b.getvalue())[0] == "unsupported compression"
    # corrupt deflate stream
    raw = bytearray(make_zip({"report.json": "{" + "abc" * 500 + "}"}))
    start = raw.find(b"report.json") + len("report.json")
    for k in range(start, start + 40):
        raw[k] ^= 0x5A
    err = relay.check_zip(bytes(raw))[0]
    assert err is not None and "Traceback" not in err
    # duplicate names
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr("report.json", "{}")
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            z.writestr("report.json", "{}")
    assert relay.check_zip(b.getvalue())[0] == "duplicate files"
    c = relay.app.test_client()
    r = post(c, "BR-0001-0002", bytes(enc), ip="10.1.0.2")
    assert r.status_code == 400 and "Traceback" not in r.get_data(as_text=True)


import contextlib
import smtplib


@contextlib.contextmanager
def fresh(sender=None, **consts):
    """A clean limits file (a restart), other limit constants and another send_mail."""
    old_limits, old_send = relay.limits, relay.send_mail
    old = {k: getattr(relay, k) for k in consts}
    relay.limits = relay.Limits(tempfile.mkdtemp())
    relay.send_mail = sender or (lambda *a: sent.append(a))
    for k, v in consts.items():
        setattr(relay, k, v)
    try:
        yield relay.app.test_client()
    finally:
        relay.limits, relay.send_mail = old_limits, old_send
        for k, v in old.items():
            setattr(relay, k, v)


def raiser(exc, calls):
    def f(*a):
        calls.append(a)
        raise exc
    return f


def test_failure_classification():
    """H2: only connection trouble and 4xx give the slot back."""
    T, U, A = relay.TEMPORARY, relay.USED, relay.AUTH
    cases = [
        (ConnectionRefusedError(), T), (TimeoutError(), T), (OSError("unreachable"), T),
        (smtplib.SMTPServerDisconnected(), T), (smtplib.SMTPConnectError(421, b"busy"), T),
        (smtplib.SMTPResponseException(451, b"try later"), T),
        (smtplib.SMTPSenderRefused(452, b"later", "a@b"), T),
        (smtplib.SMTPResponseException(554, b"no"), U),
        (smtplib.SMTPSenderRefused(553, b"no", "a@b"), U),
        (smtplib.SMTPDataError(451, b"even 4xx"), U),
        (smtplib.SMTPRecipientsRefused({"x@y": (450, b"later")}), U),
        (ValueError("bug"), U),
        (smtplib.SMTPAuthenticationError(535, b"bad credentials"), A),
    ]
    for e, want in cases:
        assert relay.classify_failure(e) == want, (e, want)


def test_temporary_gives_back_used_does_not():
    calls = []
    with fresh(raiser(smtplib.SMTPResponseException(421, b"later"), calls)) as c:
        assert post(c, "BR-0002-0001", make_zip(GOOD), ip="20.0.0.1").status_code == 502
        relay.send_mail = lambda *a: sent.append(a)
        assert post(c, "BR-0002-0001", make_zip(GOOD), ip="20.0.0.1").status_code == 201
        st = relay.limits._locked(lambda st, now: (st, False))
        assert len(st["day"]) == 1
    with fresh(raiser(smtplib.SMTPDataError(550, b"spam"), calls)) as c:
        assert post(c, "BR-0002-0002", make_zip(GOOD), ip="20.0.0.2").status_code == 502
        relay.send_mail = lambda *a: sent.append(a)
        assert post(c, "BR-0002-0002", make_zip(GOOD), ip="20.0.0.2").status_code == 409   # slot stayed used
    with fresh(raiser(smtplib.SMTPRecipientsRefused({"x@y": (550, b"no")}), calls)) as c:
        assert post(c, "BR-0002-0003", make_zip(GOOD), ip="20.0.0.3").status_code == 502
        st = relay.limits._locked(lambda st, now: (st, False))
        assert len(st["day"]) == 1


def test_circuit_breaker():
    """H2: 3 failed sends in an hour -> 503 for an hour, the backend is not touched."""
    calls = []
    with fresh(raiser(smtplib.SMTPResponseException(554, b"no"), calls)) as c:
        for i in range(3):
            assert post(c, "BR-0003-000%d" % i, make_zip(GOOD), ip="21.0.%d.1" % i).status_code == 502
        assert len(calls) == 3
        r = post(c, "BR-0003-0009", make_zip(GOOD), ip="21.0.9.1")
        assert r.status_code == 503 and len(calls) == 3
        # an hour later it tries again
        relay.limits._locked(lambda st, now: (None, st.update(breaker_until=now - 1) or True))
        relay.send_mail = lambda *a: sent.append(a)
        assert post(c, "BR-0003-0009", make_zip(GOOD), ip="21.0.9.1").status_code == 201
    # temporary failures count towards the breaker too
    with fresh(raiser(ConnectionRefusedError(), calls)) as c:
        for i in range(3):
            assert post(c, "BR-0003-001%d" % i, make_zip(GOOD), ip="21.1.%d.1" % i).status_code == 502
        assert post(c, "BR-0003-0019", make_zip(GOOD), ip="21.1.9.1").status_code == 503


def test_auth_failure_stops_until_restart():
    """H2: a refused login stops all sending until the service restarts."""
    calls = []
    with fresh(raiser(smtplib.SMTPAuthenticationError(535, b"bad"), calls)) as c:
        assert post(c, "BR-0004-0001", make_zip(GOOD), ip="22.0.0.1").status_code == 503
        relay.send_mail = lambda *a: sent.append(a)
        before = len(sent)
        assert post(c, "BR-0004-0002", make_zip(GOOD), ip="22.0.1.1").status_code == 503
        assert len(sent) == before and len(calls) == 1
    with fresh() as c:      # restart: /run/bugreport-relay is empty again
        assert post(c, "BR-0004-0002", make_zip(GOOD), ip="22.0.1.1").status_code == 201


def test_flood_budgets():
    """H3: per-IP day cap, per-/24 hour cap, daily count cap and daily byte budget."""
    assert relay.DAILY_CAP == 50 and relay.DAILY_BYTES == 300 << 20 and relay.PER_IP_PER_DAY == 10
    with fresh(PER_IP_PER_HOUR=100) as c:
        for i in range(10):
            assert post(c, "BR-0005-00%02d" % i, make_zip(GOOD), ip="23.%d.0.1" % 0).status_code == 201
        assert post(c, "BR-0005-0099", make_zip(GOOD), ip="23.0.0.1").status_code == 429
    with fresh(PER_NET_PER_HOUR=3) as c:
        for i in range(3):
            assert post(c, "BR-0005-01%02d" % i, make_zip(GOOD), ip="24.0.0.%d" % (i + 1)).status_code == 201
        assert post(c, "BR-0005-0199", make_zip(GOOD), ip="24.0.0.200").status_code == 429
        assert post(c, "BR-0005-0198", make_zip(GOOD), ip="24.0.1.1").status_code == 201    # next /24
    with fresh(DAILY_CAP=2) as c:
        for i in range(2):
            assert post(c, "BR-0005-02%02d" % i, make_zip(GOOD), ip="25.%d.0.1" % i).status_code == 201
        assert post(c, "BR-0005-0299", make_zip(GOOD), ip="25.9.0.1").status_code == 429
    z = make_zip(GOOD)
    with fresh(DAILY_BYTES=(len(z) + 1000) * 2) as c:      # ~2 bodies (zip + multipart fields)
        for i in range(2):
            assert post(c, "BR-0005-03%02d" % i, z, ip="26.%d.0.1" % i).status_code == 201
        assert post(c, "BR-0005-0399", z, ip="26.9.0.1").status_code == 429


def test_cheap_check_before_unzip():
    """M1: an IP over its limit is refused before the upload is unpacked."""
    unpacked = []
    real = relay.check_zip
    relay.check_zip = lambda d: unpacked.append(1) or real(d)
    try:
        with fresh(PER_IP_PER_HOUR=1) as c:
            assert post(c, "BR-0006-0001", make_zip(GOOD), ip="27.0.0.1").status_code == 201
            assert post(c, "BR-0006-0002", make_zip(GOOD), ip="27.0.0.1").status_code == 429
            assert len(unpacked) == 1
    finally:
        relay.check_zip = real


def test_give_back_removes_its_own_entry():
    """L3: give_back removes the timestamp this request stored, not the newest."""
    lim = relay.Limits(tempfile.mkdtemp())
    v1, slot1 = lim.check_and_take("ip", "net", "BR-0007-0001", 100)
    time.sleep(0.01)
    v2, slot2 = lim.check_and_take("ip", "net", "BR-0007-0002", 200)
    assert v1 is None and v2 is None
    lim.give_back(slot1)
    st = lim._locked(lambda st, now: (st, False))
    assert st["ips"]["ip"] == [slot2[3]] and st["nets"]["net"] == [slot2[3]]
    assert st["day"] == [[slot2[3], 200]] and list(st["ids"]) == ["BR-0007-0002"]


def test_salt_is_required():
    """M2: no salt (or a short one) -> the service refuses to start."""
    import subprocess
    import sys
    here = os.path.dirname(os.path.abspath(__file__))
    for salt in (None, "short"):
        env = {k: v for k, v in os.environ.items() if k not in ("RELAY_IP_HASH_SALT", "CREDENTIALS_DIRECTORY")}
        if salt:
            env["RELAY_IP_HASH_SALT"] = salt
        r = subprocess.run([sys.executable, "-c", "import relay"], cwd=here, env=env, capture_output=True, text=True)
        assert r.returncode != 0 and "RELAY_IP_HASH_SALT" in r.stderr
    # the systemd credential works in its place
    cred = tempfile.mkdtemp()
    with open(os.path.join(cred, "ip_hash_salt"), "w") as f:
        f.write("credential-salt-0123456789\n")
    env = {k: v for k, v in os.environ.items() if k != "RELAY_IP_HASH_SALT"}
    env["CREDENTIALS_DIRECTORY"] = cred
    r = subprocess.run([sys.executable, "-c", "import relay; print(relay._salt)"], cwd=here, env=env,
                       capture_output=True, text=True)
    assert r.returncode == 0 and r.stdout.strip() == "credential-salt-0123456789"


def test_forwarded_for_only_from_local_proxy():
    """M8: X-Forwarded-For counts only from 127.0.0.1, and only its last value."""
    with relay.app.test_request_context(environ_base={"REMOTE_ADDR": "198.51.100.7"},
                                        headers={"X-Forwarded-For": "1.1.1.1"}):
        assert relay.client_ip() == "198.51.100.7"          # a client cannot pick its own IP
    with relay.app.test_request_context(environ_base={"REMOTE_ADDR": "127.0.0.1"},
                                        headers={"X-Forwarded-For": "1.1.1.1, 203.0.113.9"}):
        assert relay.client_ip() == "203.0.113.9"           # what the proxy appended
    with relay.app.test_request_context(environ_base={"REMOTE_ADDR": "127.0.0.1"},
                                        headers={"X-Forwarded-For": "junk"}):
        assert relay.client_ip() == "127.0.0.1"
    # the per-IP limit follows the forwarded address: a spoofed header does not reset it
    with fresh(PER_IP_PER_HOUR=1) as c:
        h = {"X-Forwarded-For": "203.0.113.50"}
        d = {"id": "BR-0008-0001", "version": "v9", "report": (io.BytesIO(make_zip(GOOD)), "r.zip")}
        r = c.post("/api/v1/bugreport", data=d, headers=h, environ_base={"REMOTE_ADDR": "127.0.0.1"})
        assert r.status_code == 201
        h = {"X-Forwarded-For": "9.9.9.9, 203.0.113.50"}
        d = {"id": "BR-0008-0002", "version": "v9", "report": (io.BytesIO(make_zip(GOOD)), "r.zip")}
        r = c.post("/api/v1/bugreport", data=d, headers=h, environ_base={"REMOTE_ADDR": "127.0.0.1"})
        assert r.status_code == 429
    unit = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "bugreport-relay.service")).read()
    assert "-b 127.0.0.1:5090" in unit and "0.0.0.0" not in unit


class FakeIMAP:
    """Just enough of imaplib.IMAP4_SSL, with Gmail's folders in Spanish."""
    instances = []
    fail_login = 0

    def __init__(self, host, port, ssl_context=None, timeout=None):
        self.host, self.port, self.selected = host, port, None
        FakeIMAP.instances.append(self)

    def login(self, user, password):
        if FakeIMAP.fail_login:
            FakeIMAP.fail_login -= 1
            raise imaplib.IMAP4.error("[AUTHENTICATIONFAILED] Invalid credentials")
        self.user = user
        return "OK", [b"logged in"]

    def list(self):
        return "OK", [b'(\\HasNoChildren) "/" "INBOX"',
                      b'(\\HasChildren \\Noselect) "/" "[Gmail]"',
                      b'(\\All \\HasNoChildren) "/" "[Gmail]/Todos"',
                      b'(\\HasNoChildren \\Sent) "/" "[Gmail]/Enviados"',
                      b'(\\HasNoChildren \\Trash) "/" "[Gmail]/Papelera"']

    def select(self, name):
        name = name.strip('"')
        if name not in MAILBOX:
            return "NO", [b"no such folder"]
        self.selected = name
        return "OK", [str(len(MAILBOX[name])).encode()]

    def uid(self, cmd, *args):
        box = MAILBOX[self.selected]
        if cmd == "SEARCH":
            crit = args[1:]
            if crit[0] == "HEADER":
                want = crit[2].strip('"')
                hits = [u for u, m in box.items() if m["Message-ID"] == want]
            else:
                want = crit[1].strip('"')
                hits = [u for u, m in box.items() if want in m["Subject"]]
            return "OK", [b" ".join(str(u).encode() for u in sorted(hits))]
        uids = [int(u) for u in args[0].split(",")]
        if cmd == "COPY":
            dest = MAILBOX[args[1].strip('"')]
            for u in uids:
                dest[max(dest, default=0) + 1] = dict(box[u], flags=set())
            return "OK", [b""]
        if cmd == "STORE":
            assert args[1] == "+FLAGS.SILENT" and args[2] == "(\\Deleted)"
            for u in uids:
                box[u]["flags"].add("\\Deleted")
            return "OK", [b""]
        raise AssertionError(cmd)

    def expunge(self):
        box = MAILBOX[self.selected]
        for u in [u for u, m in box.items() if "\\Deleted" in m["flags"]]:
            del box[u]
        return "OK", [b""]

    def close(self):
        self.selected = None
        return "OK", [b""]

    def logout(self):
        return "BYE", [b""]


MAILBOX = {}


def mail(mid, subject):
    return {"Message-ID": mid, "Subject": subject, "flags": set()}


@contextlib.contextmanager
def fake_imap(user="sender@example.invalid"):
    real = relay.imaplib.IMAP4_SSL
    relay.imaplib.IMAP4_SSL = FakeIMAP
    FakeIMAP.instances, FakeIMAP.fail_login = [], 0
    old_sync = relay.PURGE_SYNC
    relay.PURGE_SYNC = True
    os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"] = user, "app-password"
    MAILBOX.clear()
    MAILBOX.update({"INBOX": {}, "[Gmail]/Todos": {}, "[Gmail]/Enviados": {}, "[Gmail]/Papelera": {}})
    try:
        yield
    finally:
        relay.imaplib.IMAP4_SSL = real
        relay.PURGE_SYNC = old_sync
        os.environ.pop("SMTP_USER", None)
        os.environ.pop("SMTP_PASSWORD", None)


def test_imap_purge():
    """M6: the sender's copies leave Sent and Trash; unrelated mail stays; localized folders."""
    with fake_imap():
        MAILBOX["[Gmail]/Enviados"].update({
            1: mail("<other@x>", "hello mum"),
            2: mail("<old@x>", "[BBCF-IM bug] BR-0000-0001 v9.0.2"),        # an earlier purge failed
            3: mail("<new@x>", "[BBCF-IM bug] BR-0000-0002 v9.0.2 - crash")})
        MAILBOX["[Gmail]/Papelera"].update({7: mail("<keep@x>", "unrelated")})
        relay.purge_sent("<new@x>")
        assert list(MAILBOX["[Gmail]/Enviados"]) == [1]
        assert [m["Message-ID"] for m in MAILBOX["[Gmail]/Papelera"].values()] == ["<keep@x>"]
        assert FakeIMAP.instances[0].host == "imap.gmail.com" and FakeIMAP.instances[0].port == 993
        # a failed purge does not raise, and the next one sweeps what it left
        MAILBOX["[Gmail]/Enviados"][4] = mail("<a@x>", "[BBCF-IM bug] BR-0000-0003 v9")
        FakeIMAP.fail_login = 1
        relay.purge_sent("<a@x>")
        assert 4 in MAILBOX["[Gmail]/Enviados"]
        MAILBOX["[Gmail]/Enviados"][5] = mail("<b@x>", "[BBCF-IM bug] BR-0000-0004 v9")
        relay.purge_sent("<b@x>")
        assert list(MAILBOX["[Gmail]/Enviados"]) == [1]
    # folders from LIST, and the fallback when no special-use flag is there
    assert relay.special_folder([(b'(\\Sent) "/" {8}', b"Enviados")], "\\Sent", "x") == '"Enviados"'
    assert relay.special_folder([b'(\\HasNoChildren) "/" "INBOX"'], "\\Sent", "[Gmail]/Sent Mail") == "[Gmail]/Sent Mail"


def test_imap_purge_switch():
    """IMAP_PURGE=0 turns it off; a purge failure never fails a report."""
    with fake_imap():
        os.environ["IMAP_PURGE"] = "0"
        try:
            relay.schedule_purge("<x@y>")
        finally:
            os.environ.pop("IMAP_PURGE")
        assert FakeIMAP.instances == []
        FakeIMAP.fail_login = 5
        with fresh(lambda *a: "<m@x>") as c:
            assert post(c, "BR-0009-0001", make_zip(GOOD), ip="30.0.0.1").status_code == 201
        assert len(FakeIMAP.instances) == 1


def test_mail_to_must_differ_from_sender():
    """M6: the receiving account can never be the one whose password is on the server."""
    import subprocess
    import sys
    here = os.path.dirname(os.path.abspath(__file__))
    for extra in ({"SMTP_USER": "Same@Example.invalid"}, {"MAIL_FROM": "same@example.invalid"}, {"MAIL_TO": ""}):
        env = {**os.environ, "MAIL_TO": "same@example.invalid", **extra}
        r = subprocess.run([sys.executable, "-c", "import relay"], cwd=here, env=env, capture_output=True, text=True)
        assert r.returncode != 0 and "MAIL_TO" in r.stderr, r.stderr


def test_end_to_end_with_smtp_sink():
    """The real send_mail into the bundled smtp_sink: Message-ID set, the attachment is the
    re-packed zip, and the purge finds the mail by that Message-ID."""
    import email
    import socket as _s
    from aiosmtpd.controller import Controller
    import smtp_sink
    folder = tempfile.mkdtemp()
    with _s.socket() as k:
        k.bind(("127.0.0.1", 0))
        port = k.getsockname()[1]
    ctl = Controller(smtp_sink.Save(folder), hostname="127.0.0.1", port=port, data_size_limit=64 << 20)
    ctl.start()
    env = {"SMTP_HOST": "127.0.0.1", "SMTP_PORT": str(port), "SMTP_SECURITY": "none"}
    os.environ.update(env)
    try:
        with fake_imap():
            os.environ["SMTP_PASSWORD"] = ""      # the sink takes no login
            with fresh(REAL_SEND) as c:
                upload = make_zip({**GOOD, DUMP: b"MDMP" + b"\1" * 5000}, zipfile.ZIP_STORED) + b"extra"
                assert post(c, "BR-000A-0001", upload, ip="31.0.0.1").status_code == 201
            files = os.listdir(folder)
            assert len(files) == 1
            m = email.message_from_bytes(open(os.path.join(folder, files[0]), "rb").read())
            mid = m["Message-ID"]
            assert mid and "BR000A0001" in mid and m["To"] == "receiver@example.invalid"
            att = [p for p in m.walk() if p.get_filename() == "BR-000A-0001.zip"][0].get_payload(decode=True)
            assert att == relay.check_zip(upload)[3] and att != upload
            # Gmail would have filed this copy in Sent: the purge that ran found nothing yet,
            # the next one deletes it by its Message-ID
            MAILBOX["[Gmail]/Enviados"][1] = mail(mid, m["Subject"])
            relay.purge_sent(mid)
            assert MAILBOX["[Gmail]/Enviados"] == {} and MAILBOX["[Gmail]/Papelera"] == {}
    finally:
        ctl.stop()
        for k in env:
            os.environ.pop(k, None)


HOSTILE_NOTE = "[click](https://evil.example/x) @everyone **bold** `tick` www.evil.example http://a.b"


def test_discord_ping_is_inert():
    """L5: the note sits in a code span, no masked links, no mentions, no embeds."""
    import json
    got = []

    class Resp:
        def read(self):
            return b""
    real = relay.urllib.request.urlopen
    relay.urllib.request.urlopen = lambda req, timeout: got.append(req) or Resp()
    os.environ["DISCORD_WEBHOOK_URL"] = "http://127.0.0.1:9/hook"
    try:
        relay.ping_discord("BR-0000-0001", "v9.0.2", relay.clean_line(HOSTILE_NOTE, 120), "on", "no", 2048)
    finally:
        relay.urllib.request.urlopen = real
        os.environ.pop("DISCORD_WEBHOOK_URL")
    p = json.loads(got[0].data)
    content = p["content"]
    assert p["allowed_mentions"] == {"parse": []} and p["flags"] & 4
    note_part = content.split("player text: ", 1)[1]
    assert note_part.startswith("`") and note_part.endswith("`") and note_part.count("`") == 2
    assert content.count("`") == 6          # id, version, note: three spans, nothing outside them
    assert "](" not in content.replace(note_part, "")


def test_player_name_field():
    """The optional "name" field: printable only, at most 32 characters, labelled untrusted in
    the mail, in the subject after the version, in its own code span in the Discord ping."""
    import json
    c = relay.app.test_client()
    sent.clear()
    hostile = "kam\u202e`@everyone` http://x.y " + "z" * 40 + "\r\nBcc: a@b"
    r = c.post("/api/v1/bugreport", data={"id": "BR-0000-00N1", "version": "v9.0.2", "note": "hi", "name": hostile,
                                         "logs": "on", "crash": "yes", "report": (io.BytesIO(make_zip(GOOD)), "x.zip")},
               content_type="multipart/form-data", environ_base={"REMOTE_ADDR": "77.0.0.1"})
    assert r.status_code == 201
    name = sent[-1][8]
    assert len(name) <= 32 and "\u202e" not in name and "\r" not in name and "\n" not in name
    assert name.startswith("kam`@everyone` http://x.y")
    # absent: empty, and the report goes through as before
    assert post(c, "BR-0000-00N2", make_zip(GOOD), ip="77.0.0.2").status_code == 201
    assert sent[-1][8] == ""

    msg, _ = relay.build_message("BR-0000-0001", "v9.0.2", "player note", "on", "no", b"zip",
                                 [("report.json", 10)], "{}", name)
    subject = msg["Subject"]
    assert subject.startswith("[BBCF-IM bug] BR-0000-0001 v9.0.2 - name: kam")
    assert subject.index(" - name: ") < subject.index(" - player text: ")
    assert "http://" not in subject and "http[:]//x.y" in subject
    body = msg.get_body(("plain",)).get_content()
    assert "Player name (untrusted): kam" in body and "http://" not in body
    msg, _ = relay.build_message("BR-0000-0001", "v9.0.2", "", "on", "no", b"zip", [("report.json", 10)], "{}")
    assert "name:" not in msg["Subject"] and "Player name (untrusted): -" in msg.get_body(("plain",)).get_content()

    got = []

    class Resp:
        def read(self):
            return b""
    real = relay.urllib.request.urlopen
    relay.urllib.request.urlopen = lambda req, timeout: got.append(req) or Resp()
    os.environ["DISCORD_WEBHOOK_URL"] = "http://127.0.0.1:9/hook"
    try:
        relay.ping_discord("BR-0000-0001", "v9.0.2", "note", "on", "no", 2048, name)
    finally:
        relay.urllib.request.urlopen = real
        os.environ.pop("DISCORD_WEBHOOK_URL")
    content = json.loads(got[0].data)["content"]
    name_part = content.split("name: ", 1)[1].split(", player text: ")[0]
    assert name_part.startswith("`") and name_part.endswith("`") and name_part.count("`") == 2
    assert content.count("`") == 8          # id, version, name, note


def test_mail_labels_player_text():
    """L6: player text is labelled untrusted and defanged; the mail is plain text."""
    meta = '{"note": "see https://evil.example/fix.exe"}'
    msg, mid = relay.build_message("BR-0000-0001", "v9.0.2", relay.clean_line(HOSTILE_NOTE, 120), "on", "no",
                                   b"zip", [("report.json", 10)], meta)
    body = msg.get_body(("plain",)).get_content()
    assert msg.get_body(("html",)) is None
    assert "player text (untrusted): first line of the note" in body
    assert "player text (untrusted): report.json" in body
    for text in (body, msg["Subject"]):
        assert "https://" not in text and "http://" not in text and "www.evil" not in text
    assert "https[:]//evil.example" in body and "player text:" in msg["Subject"]
    assert mid == msg["Message-ID"]


def test_unit_hardening():
    """L2 + L7: the unit carries the memory cap and the sandbox; secrets via LoadCredential."""
    unit = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "bugreport-relay.service")).read()
    lines = {l.strip() for l in unit.splitlines()}
    for want in ("MemoryMax=512M", "PrivateDevices=true", "ProtectKernelTunables=true", "ProtectKernelModules=true",
                 "ProtectKernelLogs=true", "ProtectControlGroups=true", "ProtectClock=true",
                 "ProtectHostname=true", "RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX",
                 "RestrictNamespaces=true", "RestrictSUIDSGID=true", "LockPersonality=true",
                 "SystemCallArchitectures=native", "SystemCallFilter=@system-service", "CapabilityBoundingSet=",
                 "ProtectProc=invisible", "ProcSubset=pid", "UMask=0077", "TasksMax=64", "NoNewPrivileges=true",
                 "LoadCredential=smtp_password:/etc/bugreport-relay/smtp_password",
                 "LoadCredential=ip_hash_salt:/etc/bugreport-relay/ip_hash_salt"):
        assert want in lines, want
    # the SMTP password is read from the credential file before the environment
    cred = tempfile.mkdtemp()
    with open(os.path.join(cred, "smtp_password"), "w") as f:
        f.write("from-credential\n")
    os.environ.update(CREDENTIALS_DIRECTORY=cred, SMTP_PASSWORD="from-env")
    try:
        assert relay.secret("smtp_password", "SMTP_PASSWORD") == "from-credential"
        os.remove(os.path.join(cred, "smtp_password"))
        assert relay.secret("smtp_password", "SMTP_PASSWORD") == "from-env"
    finally:
        os.environ.pop("CREDENTIALS_DIRECTORY")
        os.environ.pop("SMTP_PASSWORD")


if __name__ == "__main__":
    import sys
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for t in tests:
        t()
        print("ok", t.__name__)
    print("%d tests passed" % len(tests))
    sys.exit(0)
