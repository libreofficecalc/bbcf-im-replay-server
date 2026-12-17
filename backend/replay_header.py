"""Match settings and round results read from a replay file's own header (migrations/009).

A replay file is 64 KiB: a 0x8CC-byte header (the game's replay manager from +8, copied as is
when the replay is saved) and then the inputs. The fields below are the ones the game writes
there itself; the mod repo's docs/Decompilation/ReplayHeader.md has the whole layout, the
functions that write each field and how every mapping was checked.

Every value is checked against what the game can write. Anything outside that range (a corrupt
or edited file) comes back as None, so the column stays NULL instead of holding nonsense.
"""
import struct

HEADER_SIZE = 0x8CC

STAGE = 0x3A0              # stage id (engine+0x168C at battle setup; flags 0x100/0x200 masked off)
BGM = 0x3A4                # music id (engine+0x1690); the mod's "Rebellion III" mark is separate
ROUNDS_TO_WIN = 0x398      # rounds needed to win the match (option + 1)
ROUND_TIME = 0x39C         # round timer in seconds, 0 = no timer
NETPLAY = 0x304            # 1 = online match, 0 = local versus (both sides human, same PC)
P1_FLAGS, P2_FLAGS = 0x3A8, 0x414   # per-side byte: 0x02 Stylish, 0x04 button-profile flag, 0xC0 character option
P1_COLOR, P2_COLOR = 0x3BC, 0x428   # colour slot 0..23 as picked on character select
ROUNDS_PLAYED = 0x840      # rounds played (BattleScene round number at the match end - 1)
ROUND_BASE, ROUND_STRIDE, ROUND_SLOTS = 0x480, 0xA0, 6
ROUND_FRAMES = 0x08        # in a round record: frames of the round (the input count)
ROUND_WINNER = 0x0C        # in a round record: 0 = side 1, 1 = side 2, 2 = draw
MAX_ROUND_FRAMES = 0x3840  # the recorder stops at 14400 frames (4 minutes) per round

ROUND_TIMES = (0, 30, 45, 60, 75, 99)   # FUN_004785E0: option 0..4 -> 30/45/60/75/99, anything else 0 (no timer)
MAX_STAGE = 0xFF
MAX_COLOR = 23


def _u32(data, at):
    return struct.unpack_from("<I", data, at)[0]


def parse_header(data):
    """dict of the migration-009 columns from the replay bytes (only the first 0x8CC are read).
    round_winners packs 2 bits per round (round 1 in the lowest bits); round_frames is the
    frames of each played round as 16-bit little-endian numbers."""
    out = dict.fromkeys(("stage", "bgm", "rounds_to_win", "round_time", "netplay", "p1_color", "p2_color",
                         "p1_flags", "p2_flags", "rounds_played", "round_winners", "round_frames", "match_frames"))
    if data is None or len(data) < HEADER_SIZE:
        return out
    stage = _u32(data, STAGE)
    out["stage"] = stage if stage <= MAX_STAGE else None
    bgm = _u32(data, BGM)
    out["bgm"] = bgm if bgm <= 0xFF else None
    rtw = _u32(data, ROUNDS_TO_WIN)
    out["rounds_to_win"] = rtw if 1 <= rtw <= 5 else None
    rt = _u32(data, ROUND_TIME)
    out["round_time"] = rt if rt in ROUND_TIMES else None
    net = _u32(data, NETPLAY)
    out["netplay"] = net if net in (0, 1) else None
    for side, at in (("p1", P1_COLOR), ("p2", P2_COLOR)):
        c = _u32(data, at)
        out[side + "_color"] = c if c <= MAX_COLOR else None
    out["p1_flags"], out["p2_flags"] = data[P1_FLAGS], data[P2_FLAGS]

    # Rounds: the count the game wrote at 0x840, then that many round records, each with frames
    # and a winner of 0, 1 or 2, else no round data. An offline (local versus) recording also
    # has a 1-frame record after the last round: the recorder ran one tick of the next round
    # before the match ended. It is past the count, so it is left out.
    played = _u32(data, ROUNDS_PLAYED)
    frames, winners = [], []
    if 1 <= played <= ROUND_SLOTS:
        for r in range(played):
            base = ROUND_BASE + r * ROUND_STRIDE
            frames.append(_u32(data, base + ROUND_FRAMES))
            winners.append(_u32(data, base + ROUND_WINNER))
    ok = (frames and all(0 < n <= MAX_ROUND_FRAMES for n in frames) and all(w in (0, 1, 2) for w in winners))
    if ok:
        out["rounds_played"] = played
        packed = 0
        for r, w in enumerate(winners):
            packed |= w << (2 * r)
        out["round_winners"] = packed
        out["round_frames"] = struct.pack("<%dH" % played, *frames)
        out["match_frames"] = sum(frames)
    return out


def round_list(rounds_played, round_winners, round_frames):
    """[{"winner": 1|2|0 (0 = draw), "frames": n}, ...] from the stored columns, or None."""
    if rounds_played is None or round_winners is None or round_frames is None:
        return None
    frames = struct.unpack("<%dH" % rounds_played, bytes(round_frames))
    out = []
    for r in range(rounds_played):
        w = (round_winners >> (2 * r)) & 3
        out.append({"winner": {0: 1, 1: 2, 2: 0}.get(w, None), "frames": frames[r]})
    return out


# When the match ended, exactly (2026-12-17). The game stamps the end of the match twice: 0x18
# is the PC clock as Unix time (UTC) and 0x20 the same instant as the recorder's local date and
# time (six 32-bit numbers: year, month, day, hour, minute, second; 0x38 is that local time as
# text, the date the server always stored). Their difference is the recorder's UTC offset,
# exactly: no estimate from the upload time needed (migrations/006). 0x58/0x60 repeat both
# stamps when the file is saved.
MATCH_END_UNIX = 0x18
MATCH_END_LOCAL = 0x20
TZ_LOWEST, TZ_HIGHEST = -12 * 60, 14 * 60


def match_time(data):
    """(match end in UTC as a naive datetime, recorder's offset in minutes east of UTC), or
    (None, None) when the two stamps do not make a real time zone."""
    from datetime import datetime, timedelta
    if data is None or len(data) < 0x50:
        return None, None
    unix = _u32(data, MATCH_END_UNIX)
    try:
        local = datetime(*struct.unpack_from("<6I", data, MATCH_END_LOCAL))
        text = datetime.strptime(data[0x38:0x50].split(b"\0")[0].decode("ascii"), "%a %b %d %H:%M:%S %Y")
    except (ValueError, UnicodeDecodeError, OverflowError):
        return None, None
    if text != local or unix == 0:
        return None, None
    utc = datetime(1970, 1, 1) + timedelta(seconds=unix)
    tz = round((local - utc).total_seconds() / 60.0)
    if tz % 15 or not TZ_LOWEST <= tz <= TZ_HIGHEST:
        return None, None
    return utc, tz
