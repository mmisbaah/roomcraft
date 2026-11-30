"""
Labelled per-category contact sheets from the build renders (verification).

    python3 scripts/furniture/contact_sheets.py [outdir]

One sheet per category: each row is an item with its 3 colourway thumbnails and
its top-down plan symbol, plus the audit verdict. Also writes overview.jpg with
colourway 0 of all 660 items.
"""
import json
import os
import sys

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "out")
DEST = sys.argv[1] if len(sys.argv) > 1 else os.path.join(OUT, "contact")
TW, TH = 240, 160
BG = (244, 241, 236)


def tile(path, w=TW, h=TH, fit=False):
    im = Image.new("RGB", (w, h), BG)
    if os.path.exists(path):
        src = Image.open(path).convert("RGBA")
        if fit:
            src.thumbnail((w - 12, h - 12))
        layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        layer.paste(src, ((w - src.width) // 2, (h - src.height) // 2))
        im = Image.alpha_composite(im.convert("RGBA"), layer).convert("RGB")
    return im


def main():
    os.makedirs(DEST, exist_ok=True)
    items = json.load(open(os.path.join(HERE, "items.json")))["items"]
    audit_path = os.path.join(OUT, "audit.json")
    audit = {r["id"]: r for r in json.load(open(audit_path))} if os.path.exists(audit_path) else {}
    by_cat = {}
    for it in items:
        by_cat.setdefault(it["category"], []).append(it)
    for cat, its in by_cat.items():
        row_h = TH + 18
        sheet = Image.new("RGB", (TW * 4, row_h * len(its)), "white")
        d = ImageDraw.Draw(sheet)
        for r, it in enumerate(its):
            y = r * row_h
            for k in range(3):
                sheet.paste(tile(os.path.join(OUT, "thumbs", f'{it["id"]}_{k}.png')), (k * TW, y + 18))
            sheet.paste(tile(os.path.join(OUT, "symbols", f'{it["id"]}.png'), fit=True), (3 * TW, y + 18))
            a = audit.get(it["id"], {})
            verdict = "PASS" if a.get("ok") else ("FAIL " + "; ".join(a.get("fails", []))[:60] if a else "?")
            kb = f'{a.get("bytes", 0) / 1024:.1f} KB, {a.get("tris", "?")} tris' if a else ""
            d.text((4, y + 3), f'{it["id"]}  {it["name"]}  ({it["w"]}x{it["d"]}x{it["h"]} {it["mount"]})  {kb}  {verdict}', fill="black")
        sheet.save(os.path.join(DEST, f"{cat}.jpg"), quality=82)
    # overview: colourway 0 of every item, 20 per row (one category per row)
    S = 96
    ov = Image.new("RGB", (S * 20, int(S * 2 / 3) * len(by_cat)), BG)
    for r, (cat, its) in enumerate(by_cat.items()):
        for c, it in enumerate(its):
            t = tile(os.path.join(OUT, "thumbs", f'{it["id"]}_0.png')).resize((S, int(S * 2 / 3)), Image.LANCZOS)
            ov.paste(t, (c * S, r * int(S * 2 / 3)))
    ov.save(os.path.join(DEST, "overview.jpg"), quality=84)
    print(f"contact sheets: {len(by_cat)} categories + overview -> {DEST}")


if __name__ == "__main__":
    main()
