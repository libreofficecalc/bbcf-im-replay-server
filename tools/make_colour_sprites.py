"""Recoloured character images for every colour slot, for the website.

The site's character images (frontend/web/chars/<id>.png, tools/make_portraits.py) are each
character's idle sprite as the mod draws it (the mod's resource/palette_thumbnails.bin, palette
indices) in that character's colour 1. A BBCF colour is a palette swap of the same sprite, so
this runs every colour the character select offers over those same indices:

    colour slot N (the replay header's p1_color / p2_color, 0..23)
      -> entry "<tag>NN_00.hpl" of data/Char/char_<tag>_pal.pac  (file 0 = the character's body;
         files 1-7 are effects and never touch the idle sprite)

which is the mapping the game uses for a player's palette (slot lookup colour * 8 + file,
BBCF.exe 0x0057C8B0) and the one the mod's NativePalettes::Load reads. Each entry is a 32-byte
HPAL header and 256 BGRA colours; index 0 is transparent. Lambda's archive names its entries
after Nu ("ny"), so entries are matched on the "NN_00.hpl" tail, as the mod does.

Reads the game install only (never writes there).

    python3 tools/make_colour_sprites.py <mod repo> "<BBCF install>" frontend/web/img/colors [--sheet DIR]

Writes, per character id c (the database's p1_toon / p2_toon) and slot s:
    <out>/<c>_<s>.webp      the idle sprite in that colour, cropped like chars/<c>.png (same
                            size and placement, so one can replace the other)
    <out>/manifest.json     {"version", "slots", "characters": {c: {"name", "width", "height",
                            "colors": [{"slot", "file", "swatch": ["#rrggbb", ...]}]}}}
The swatch is the colour's 4 dominant colours on the sprite, most area first, for compact UI
(a strip of CSS boxes; no image needed).

--sheet DIR also writes one contact sheet per 12 characters (every colour of each) for checking
the output by eye.
"""
import argparse
import json
import os
import struct
import sys
import zlib

from PIL import Image, ImageDraw

# The XX of data/Char/char_XX_*.pac in character index order, which is the order the
# database's character ids use (frontend/characters.py). Matched byte for byte against the
# mod's implTemplates (memory note reference_bbcf_pac_formats).
TAGS = ("rg jn no rc tk tg lc ar bn ca ha ny tb hz mu mk vh pt rl iz am bl az kg kk tm ce rm "
        "hb ph nt mi su es ma jb").split()
NAMES = ["Ragna", "Jin", "Noel", "Rachel", "Taokaka", "Tager", "Litchi", "Arakune", "Bang",
         "Carl", "Hakumen", "Nu", "Tsubaki", "Hazama", "Mu", "Makoto", "Valkenhayn", "Platinum",
         "Relius", "Izayoi", "Amane", "Bullet", "Azrael", "Kagura", "Kokonoe", "Terumi",
         "Celica", "Lambda", "Hibiki", "Nine", "Naoto", "Izanami", "Susanoo", "Es", "Mai",
         "Jubei"]
SLOTS = 24          # what the character select offers; the archives carry 1-2 more it never shows
SWATCH = 4


def fpac_entries(d):
    if d[:8] == b"DFASFPAC":
        d = zlib.decompress(d[16:16 + struct.unpack_from("<I", d, 12)[0]])
    assert d[:4] == b"FPAC", "not an FPAC archive"
    data_start, count, name_len = (struct.unpack_from("<I", d, o)[0] for o in (4, 12, 0x14))
    stride = (data_start - 0x20) // count
    for i in range(count):
        p = 0x20 + i * stride
        name = d[p:p + name_len].split(b"\0")[0].decode("ascii", "replace")
        _, off, size = struct.unpack_from("<III", d, p + name_len)
        yield name, d[data_start + off:data_start + off + size]


def thumbnails(mod):
    blob = open(os.path.join(mod, "resource", "palette_thumbnails.bin"), "rb").read()
    assert blob[:4] == b"BBPB" and struct.unpack_from("<I", blob, 4)[0] == 1
    out = []
    for c in range(struct.unpack_from("<I", blob, 8)[0]):
        w, h, off, size = struct.unpack_from("<4I", blob, 12 + 16 * c)
        out.append(Image.frombytes("L", (w, h), zlib.decompress(blob[off:off + size])))
    return out


def palettes(game, tag):
    """slot -> 256 (r, g, b) from file 0 of each colour."""
    path = os.path.join(game, "data", "Char", "char_%s_pal.pac" % tag)
    found = {}
    for name, data in fpac_entries(open(path, "rb").read()):
        if len(name) < 9 or not name.endswith("_00.hpl") or data[:4] != b"HPAL":
            continue
        try:
            slot = int(name[-9:-7])
        except ValueError:
            continue
        if slot < SLOTS:
            raw = data[0x20:0x20 + 1024]
            found[slot] = [(raw[i * 4 + 2], raw[i * 4 + 1], raw[i * 4]) for i in range(256)], name
    return found


def swatch(counts, pal, n=SWATCH):
    """The n colours covering most of the sprite: palette entries grouped with near neighbours
    (a highlight, its base and its shade), each group shown as its most used entry."""
    order = sorted((i for i in range(1, 256) if counts[i]), key=lambda i: -counts[i])
    groups = []   # [representative rgb, weight]
    for i in order:
        r, g, b = pal[i]
        for grp in groups:
            R, G, B = grp[0]
            # weighted RGB distance; ~ "same paint, different shade"
            if 2 * (r - R) ** 2 + 4 * (g - G) ** 2 + 3 * (b - B) ** 2 < 9 * 48 ** 2:
                grp[1] += counts[i]
                break
        else:
            groups.append([(r, g, b), counts[i]])
    groups.sort(key=lambda grp: -grp[1])
    return ["#%02x%02x%02x" % grp[0] for grp in groups[:n]]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mod")
    ap.add_argument("game")
    ap.add_argument("out")
    ap.add_argument("--sheet", help="directory for contact sheets")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)

    thumbs = thumbnails(a.mod)
    manifest = {"version": 1, "slots": SLOTS, "characters": {}}
    rendered = {}
    total = 0
    for c, tag in enumerate(TAGS):
        idx = thumbs[c]
        box = idx.point(lambda v: 255 if v else 0).getbbox()   # crop like make_portraits.py
        idx = idx.crop(box)
        mask = idx.point(lambda v: 255 if v else 0)
        counts = idx.histogram()
        entry = {"name": NAMES[c], "tag": tag, "width": idx.width, "height": idx.height, "colors": []}
        pals = palettes(a.game, tag)
        for s in range(SLOTS):
            if s not in pals:
                continue
            pal, name = pals[s]
            p = idx.copy().convert("P")
            p.putpalette([v for rgb in pal for v in rgb])
            rgba = p.convert("RGB").convert("RGBA")
            rgba.putalpha(mask)
            path = os.path.join(a.out, "%d_%d.webp" % (c, s))
            rgba.save(path, "WEBP", lossless=True, quality=100, method=6, exact=False)
            total += os.path.getsize(path)
            rendered[c, s] = rgba
            entry["colors"].append({"slot": s, "file": "%d_%d.webp" % (c, s), "swatch": swatch(counts, pal)})
        manifest["characters"][str(c)] = entry
        print(c, NAMES[c], len(entry["colors"]), "colours", file=sys.stderr)

    mpath = os.path.join(a.out, "manifest.json")
    with open(mpath, "w") as f:
        json.dump(manifest, f, separators=(",", ":"))
    total += os.path.getsize(mpath)
    print("total %.2f MB in %d images" % (total / 1e6, len(rendered)), file=sys.stderr)

    if a.sheet:
        os.makedirs(a.sheet, exist_ok=True)
        cw, ch, label = 72, 96, 14
        for first in range(0, len(TAGS), 12):
            chars = range(first, min(first + 12, len(TAGS)))
            sheet = Image.new("RGB", (110 + SLOTS * cw, len(chars) * (ch + label)), (44, 44, 52))
            d = ImageDraw.Draw(sheet)
            for s in range(SLOTS):
                d.text((110 + s * cw + 2, 0), str(s), fill=(200, 200, 200))
            for row, c in enumerate(chars):
                y = row * (ch + label) + label
                d.text((4, y + ch // 2), "%d %s" % (c, NAMES[c]), fill=(230, 230, 230))
                for col in manifest["characters"][str(c)]["colors"]:
                    s = col["slot"]
                    im = rendered[c, s]
                    k = min((cw - 4) / im.width, (ch - 10) / im.height)
                    im = im.resize((max(1, int(im.width * k)), max(1, int(im.height * k))), Image.LANCZOS)
                    x = 110 + s * cw
                    sheet.paste(im, (x + (cw - im.width) // 2, y + ch - 10 - im.height), im)
                    for i, hexc in enumerate(col["swatch"]):
                        d.rectangle([x + 4 + i * 16, y + ch - 8, x + 4 + i * 16 + 14, y + ch - 2],
                                    fill=hexc)
            sheet.save(os.path.join(a.sheet, "sheet_%02d-%02d.png" % (chars[0], chars[-1])))


if __name__ == "__main__":
    main()
