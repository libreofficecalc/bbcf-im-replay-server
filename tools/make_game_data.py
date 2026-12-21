"""Stage pictures and the stage / music names for the website (frontend/web/gamedata.js and
frontend/web/img/stages/<stage id>.webp).

The names are the mod's own (src/Game/StageCatalog.cpp, src/Audio/MusicCatalog.cpp), so the site
and the mod's replay database window say the same thing. The pictures are the game's stage select
thumbnails (data/ETC/char_select_stage.pac, decoded to PNG by the mod repo's stage research:
stages.json + stage_XX.png), cut to the art inside their octagonal frame; the stages that are not
on the game's stage select use the mod's own screenshots (resource/stages/).

    python3 tools/make_game_data.py <mod repo> <stage research dir (stages.json, stage_XX.png)>

Needs Pillow with WebP. Writes ~80 pictures of ~10-20 KB.
"""
import json
import os
import re
import sys

from PIL import Image

OUT_W, OUT_H = 480, 180   # 8:3, the shape of the art inside a thumbnail's frame
STAGE_DEFAULT = (6, 0x5F)  # Downtown (GS) loads Downtown: same picture


def stage_names(mod):
    """{stage id: (name, picture source)} from StageCatalog.cpp and the stage research's ids."""
    src = open(os.path.join(mod, "src/Game/StageCatalog.cpp"), encoding="utf-8").read()
    hidden = {}
    for m in re.finditer(r'\{ -1, 47, 0, "([^"]+)", "chsele_stg_(\w+)\.hip", (0x[0-9A-Fa-f]+), "\w+"(?:, L"([^"]+)")? \}', src):
        name, code, sid, png = m.group(1), m.group(2), int(m.group(3), 16), m.group(4)
        hidden[sid] = (name, ("mod", png) if png else ("code", code))
    return hidden


def music_names(mod):
    src = open(os.path.join(mod, "src/Audio/MusicCatalog.cpp"), encoding="utf-8").read()
    out = {}
    for m in re.finditer(r'\{ -?\d+, \d+, \d+, (\d+), "([^"]+)"', src):
        tid, name = int(m.group(1)), m.group(2).replace("　", " ")
        if tid < 256 and tid not in out:
            out[tid] = name
    return out


def accents(out_dir):
    """[[#rrggbb x 24] x 36]: per character and colour slot, the most vivid swatch colour."""
    import colorsys
    m = json.load(open(os.path.join(out_dir, "img", "colors", "manifest.json"), encoding="utf-8"))["characters"]

    def vivid(h):
        r, g, b = (int(h[i:i + 2], 16) / 255 for i in (1, 3, 5))
        _, s, v = colorsys.rgb_to_hsv(r, g, b)
        return s * v + 0.15 * v

    out = []
    for c in range(36):
        cols = sorted(m[str(c)]["colors"], key=lambda x: x["slot"])
        out.append([max(x["swatch"], key=vivid) for x in cols])
    return out


def cut(im):
    """The art inside the thumbnail's octagonal frame (shipped thumbnails: x 170..855 of 1024)."""
    a = im.split()[3].getbbox() if im.mode == "RGBA" else im.getbbox()
    x0, y0, x1, y1 = a
    if im.size == (1024, 256):
        # stay inside the cut corners and the frame's glow
        x0, x1, y0, y1 = x0 + 60, x1 - 60, 16, 240
    else:
        # the mod's screenshots copy the same frame: the same share of it off
        mx, my = round((x1 - x0) * 0.09), round((y1 - y0) * 0.07)
        x0, x1, y0, y1 = x0 + mx, x1 - mx, y0 + my, y1 - my
    w, h = x1 - x0, y1 - y0
    # centre an 8:3 box
    if w / h > OUT_W / OUT_H:
        nw = round(h * OUT_W / OUT_H); x0 += (w - nw) // 2; x1 = x0 + nw
    else:
        nh = round(w * OUT_H / OUT_W); y0 += (h - nh) // 2; y1 = y0 + nh
    return im.crop((x0, y0, x1, y1)).convert("RGB").resize((OUT_W, OUT_H), Image.LANCZOS)


def main(mod, research, out_dir):
    img_dir = os.path.join(out_dir, "img", "stages")
    os.makedirs(img_dir, exist_ok=True)
    stages = {}
    by_code = {}
    for e in json.load(open(os.path.join(research, "stages.json"), encoding="utf-8")):
        sid, name, image = e.get("stage_id"), e.get("name_en"), e.get("image")
        if sid is None or not image or sid >= 256:
            continue
        stages[sid] = (name, os.path.join(research, image))
        if e.get("code"):
            by_code[e["code"]] = os.path.join(research, image)
    for sid, (name, (kind, val)) in stage_names(mod).items():
        path = os.path.join(mod, "resource/stages", val) if kind == "mod" else by_code.get(val)
        if path:
            stages[sid] = (name, path)
    if STAGE_DEFAULT[0] in stages and STAGE_DEFAULT[1] not in stages:
        stages[STAGE_DEFAULT[1]] = (stages[STAGE_DEFAULT[0]][0], stages[STAGE_DEFAULT[0]][1])
    total = 0
    for sid, (name, path) in sorted(stages.items()):
        dst = os.path.join(img_dir, f"{sid}.webp")
        cut(Image.open(path)).save(dst, "WEBP", quality=78, method=6)
        total += os.path.getsize(dst)
    music = music_names(mod)
    js = ("/* Made by tools/make_game_data.py from the mod's StageCatalog / MusicCatalog: stage and music\n"
          "   names by the ids in the replay header (migration 009), which stages have a picture\n"
          "   (img/stages/<id>.webp), and the size of each character picture. */\n"
          "window.GAME_DATA = " + json.dumps({
              "stages": {str(k): v[0] for k, v in sorted(stages.items())},
              "music": {str(k): v for k, v in sorted(music.items())},
              # the size of each character's picture (chars/<c>.png and img/colors/<c>_<slot>.webp,
              # the same cut): the page keeps their shape and places the seasonal hats with it
              "sprites": [list(Image.open(os.path.join(out_dir, "chars", f"{c}.png")).size) for c in range(36)],
              # each colour slot's accent: the most vivid of its 4 swatch colours (img/colors/manifest.json)
              "accents": accents(out_dir),
          }, ensure_ascii=False, separators=(",", ":")) + ";\n")
    open(os.path.join(out_dir, "gamedata.js"), "w", encoding="utf-8").write(js)
    print(f"{len(stages)} stage pictures, {total // 1024} KB; {len(music)} music names")


if __name__ == "__main__":
    here = os.path.dirname(os.path.abspath(__file__))
    main(sys.argv[1], sys.argv[2], os.path.join(here, "..", "frontend", "web"))
