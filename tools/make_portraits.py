"""Character portraits for the website, made the way the mod draws them (CharacterIcon ->
PaletteThumbnails): each character's idle sprite (the mod's resource/palette_thumbnails.bin,
palette indices) in that character's default palette (implTemplates in the mod's
src/Palette/PaletteManager.cpp, file0). Index 0 is transparent.

    python3 tools/make_portraits.py <mod repo> frontend/web/chars

Writes 0.png .. 35.png (cropped to the sprite, transparent background).
"""
import os, re, struct, sys, zlib

import numpy as np


def write_png(path, rgba):
    h, w = rgba.shape[:2]
    raw = b''.join(b'\x00' + rgba[y].tobytes() for y in range(h))
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    open(path, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
                           + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))

mod, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)

blob = open(os.path.join(mod, "resource", "palette_thumbnails.bin"), "rb").read()
assert blob[:4] == b"BBPB" and struct.unpack_from("<I", blob, 4)[0] == 1
count = struct.unpack_from("<I", blob, 8)[0]

# implTemplates: one C string per character, in order
src = open(os.path.join(mod, "src", "Palette", "PaletteManager.cpp"), encoding="utf-8", errors="replace").read()
start = src.index("const char* implTemplates[]")
body = src[start:src.index("};", start)]
templates = [bytes(int(h, 16) for h in re.findall(r"\\x([0-9A-Fa-f]{2})", s))
             for s in re.findall(r'\{\s*"((?:\\x[0-9A-Fa-f]{2})+)"', body)]
FILE0 = 20 + 32 + 32 + 64 + 1   # IMPL_header_t, IMPL_info_t (impl_format.h)

for c in range(min(count, len(templates))):
    w, h, off, size = struct.unpack_from("<4I", blob, 12 + 16 * c)
    idx = np.frombuffer(zlib.decompress(blob[off:off + size]), np.uint8).reshape(h, w)
    pal = np.frombuffer(templates[c][FILE0:FILE0 + 1024], np.uint8).reshape(256, 4)   # B G R A
    rgba = np.zeros((h, w, 4), np.uint8)
    rgba[..., 0], rgba[..., 1], rgba[..., 2] = pal[idx, 2], pal[idx, 1], pal[idx, 0]
    rgba[..., 3] = np.where(idx == 0, 0, 255)
    ys, xs = np.nonzero(rgba[..., 3])
    if len(ys):
        rgba = rgba[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    write_png(os.path.join(out, "%d.png" % c), np.ascontiguousarray(rgba))
    print(c, rgba.shape[1], rgba.shape[0])
