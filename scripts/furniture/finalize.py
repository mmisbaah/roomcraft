"""
Pack the per-item renders from build.py into sprite sheets.

    python3 scripts/furniture/finalize.py

  public/thumbs/{category}.webp + .json   library thumbnails, 3 colourways per item
  public/symbols/{category}.webp + .json  top-down plan symbols (shelf-packed)
"""
import json
import os

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.join(HERE, "out")
THUMBS = os.path.join(ROOT, "public", "thumbs")
SYMBOLS = os.path.join(ROOT, "public", "symbols")
TW, TH = 240, 160
THUMB_Q, SYMBOL_Q = 72, 78


def pack_thumbs(cat, items):
    cols = 6                                   # 6 colourway cells per row = 2 items
    cells = [(it["id"], k) for it in items for k in range(3)]
    rows = (len(cells) + cols - 1) // cols
    sheet = Image.new("RGBA", (cols * TW, rows * TH), (0, 0, 0, 0))
    meta = {"w": TW, "h": TH, "items": {}}
    for n, (iid, k) in enumerate(cells):
        p = os.path.join(OUT, "thumbs", f"{iid}_{k}.png")
        if not os.path.exists(p):
            continue
        x, y = (n % cols) * TW, (n // cols) * TH
        sheet.paste(Image.open(p).convert("RGBA"), (x, y))
        meta["items"].setdefault(iid, [None, None, None])[k] = [x, y]
    path = os.path.join(THUMBS, f"{cat}.webp")
    sheet.save(path, "WEBP", quality=THUMB_Q, alpha_quality=80, method=6)
    meta["bytes"] = os.path.getsize(path)
    json.dump(meta, open(os.path.join(THUMBS, f"{cat}.json"), "w"))
    return meta["bytes"], sum(1 for v in meta["items"].values() for c in v if c)


def pack_symbols(cat, items, max_w=1024):
    imgs = {}
    for it in items:
        p = os.path.join(OUT, "symbols", f'{it["id"]}.png')
        if os.path.exists(p):
            imgs[it["id"]] = Image.open(p).convert("RGBA")
    order = sorted(imgs, key=lambda i: -imgs[i].height)
    x = y = shelf = width = 0
    rects = {}
    for iid in order:
        im = imgs[iid]
        if x + im.width > max_w:
            x, y, shelf = 0, y + shelf + 2, 0
        rects[iid] = [x, y, im.width, im.height]
        x += im.width + 2
        shelf = max(shelf, im.height)
        width = max(width, x)
    sheet = Image.new("RGBA", (max(1, width), max(1, y + shelf)), (0, 0, 0, 0))
    for iid, (rx, ry, _, _) in rects.items():
        sheet.paste(imgs[iid], (rx, ry))
    path = os.path.join(SYMBOLS, f"{cat}.webp")
    sheet.save(path, "WEBP", quality=SYMBOL_Q, alpha_quality=85, method=6)
    json.dump({"rects": rects, "bytes": os.path.getsize(path)}, open(os.path.join(SYMBOLS, f"{cat}.json"), "w"))
    return os.path.getsize(path), len(rects)


def main():
    os.makedirs(THUMBS, exist_ok=True)
    os.makedirs(SYMBOLS, exist_ok=True)
    data = json.load(open(os.path.join(HERE, "items.json")))
    by_cat = {}
    for it in data["items"]:
        by_cat.setdefault(it["category"], []).append(it)
    tb = tn = sb = sn = 0
    for cat, items in by_cat.items():
        b, n = pack_thumbs(cat, items)
        tb, tn = tb + b, tn + n
        b2, n2 = pack_symbols(cat, items)
        sb, sn = sb + b2, sn + n2
    index = {"categories": list(by_cat), "thumb": [TW, TH]}
    json.dump(index, open(os.path.join(THUMBS, "index.json"), "w"))
    print(f"thumbs: {tn} renders in {len(by_cat)} sheets, {tb / 1048576:.2f} MB ({tb / max(1, tn) / 1024:.1f} KB each)")
    print(f"symbols: {sn} renders in {len(by_cat)} sheets, {sb / 1048576:.2f} MB")


if __name__ == "__main__":
    main()
