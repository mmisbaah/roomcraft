"""
RoomCraft procedural furniture pipeline (Blender as a Python module).

Reads the item library exported from src/data/items.ts (scripts/furniture/items.json)
and the part layouts extracted from src/three/Furniture.tsx (parts.json), then for
every item:

  1. builds refined geometry: rounded/bevelled parts, a fully parametric upholstered
     seating builder, leaf clusters for plants, wave-folded curtains, rumpled duvets,
     fringed rugs, pointed blades
  2. fits the model exactly to the item's spec box (w x d x h, mount-aware)
  3. assigns material slots: `main` and `accent` (tinted at runtime), plus glass,
     glow and fixed-colour materials; darker shades of main/accent live in the
     vertex colours, so one GLB serves all three colourways
  4. picks a shared surface texture per slot (linen, oak, marble...) and records it
     in the material extras (rc_tex); textures are not embedded
  5. bakes ambient occlusion into the vertex colours
  6. exports public/models/{category}/{id}.glb
  7. renders library thumbnails for all 3 colourways and a top-down plan symbol

    python3 scripts/furniture/build.py                       # everything
    python3 scripts/furniture/build.py --category seating
    python3 scripts/furniture/build.py --id seating-0 tables-3
    python3 scripts/furniture/build.py --phase 0             # 0 | 1 | 4 (item groups)
    python3 scripts/furniture/build.py --shard 0/3           # parallel workers
    python3 scripts/furniture/build.py --verify-only         # re-check existing GLBs

Then run scripts/furniture/finalize.py (sprite sheets + manifest) and
scripts/furniture/optimize.mjs (gltf-transform + audit). `npm run build:models`
runs the whole chain.
"""
import argparse
import colorsys
import json
import math
import os
import sys
import tempfile

import bpy  # noqa: F401  (must import first: makes bmesh/mathutils available)
import bmesh
import numpy as np
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.join(HERE, "out")
MODELS = os.path.join(ROOT, "public", "models")
TEXDIR = os.path.join(ROOT, "public", "textures")

TRI_BUDGET = 2900
THUMB_W, THUMB_H = 240, 160
SYMBOL_PPM = 80          # plan symbol pixels per metre
UV_DENSITY = 2.0         # texture repeats per metre (textures cover 0.5 m)

UPHOLSTERED = {"sofa", "loveseat", "sectional", "daybed", "chaise", "armchair", "recliner", "accent"}
PLANT_CATS = {"floorplants", "tableplants", "succulents", "hangingplants", "trees"}
PHASES = {
    0: lambda it: it["category"] == "seating" and it["kind"] in UPHOLSTERED,
    1: lambda it: (it["category"] == "seating" and it["kind"] not in UPHOLSTERED) or it["category"] in {
        "tables", "storage", "beds", "ceilight", "walllight", "floorlamp", "archlight"} | PLANT_CATS,
    4: lambda it: not (PHASES[0](it) or PHASES[1](it)),
}


# ===========================================================================
# colour helpers
# ===========================================================================

def hex_rgb(h):
    h = h.lstrip("#")
    return np.array([int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)])


def srgb_to_lin(c):
    c = np.asarray(c, dtype=float)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def lum(c):
    return float(0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2])


def derived_shade(color, base):
    """If `color` is `base` mixed toward black (or slightly toward white), return the
    luminance factor to reproduce it from a tint; otherwise None."""
    c, b = hex_rgb(color), hex_rgb(base)
    if np.allclose(c, b, atol=2 / 255):
        return 1.0
    # darker: c = b * k
    k = float(np.dot(c, b) / max(1e-6, np.dot(b, b)))
    if 0.2 <= k <= 1.0 and np.abs(c - b * k).max() < 0.035:
        return k
    # slightly lighter: c = b + (1 - b) * t
    t = float(np.dot(c - b, 1 - b) / max(1e-6, np.dot(1 - b, 1 - b)))
    if 0 < t <= 0.3 and np.abs(c - (b + (1 - b) * t)).max() < 0.035:
        return 1.0
    return None


def is_green(color):
    r, g, b = hex_rgb(color)
    h, s, v = colorsys.rgb_to_hsv(r, g, b)
    return 0.15 < h < 0.48 and s > 0.18


# ===========================================================================
# geometry primitives — built in three.js coordinates (Y up, front +Z), the same
# frame Furniture.tsx uses; converted to Blender (Z up) only when meshes are made
# ===========================================================================

class Geo:
    """A mesh chunk: vertices (N,3) in three.js item space and a list of faces."""

    def __init__(self, verts, faces, uvmode="world", soft=False):
        self.v = np.asarray(verts, dtype=float).reshape(-1, 3)
        self.f = [tuple(int(i) for i in f) for f in faces]
        self.uvmode = uvmode
        self.soft = soft

    def transformed(self, M):
        P = np.c_[self.v, np.ones(len(self.v))] @ M.T
        g = Geo(P[:, :3], self.f, self.uvmode, self.soft)
        if np.linalg.det(M[:3, :3]) < 0:   # mirrored transform: keep faces outward
            g.f = [tuple(reversed(f)) for f in g.f]
        return g


def T(x=0.0, y=0.0, z=0.0):
    M = np.eye(4)
    M[:3, 3] = (x, y, z)
    return M


def R(axis, ang):
    c, s = math.cos(ang), math.sin(ang)
    M = np.eye(4)
    if axis == "x":
        M[1:3, 1:3] = [[c, -s], [s, c]]
    elif axis == "y":
        M[0, 0], M[0, 2], M[2, 0], M[2, 2] = c, s, -s, c
    else:
        M[0:2, 0:2] = [[c, -s], [s, c]]
    return M


def _bm_to_geo(bm, soft=False):
    bm.verts.index_update()
    v = [tuple(x.co) for x in bm.verts]
    f = [[x.index for x in face.verts] for face in bm.faces]
    bm.free()
    return Geo(v, f, soft=soft)


def rbox(w, h, d, r=0.0, seg=1, soft=False):
    """Box centred on the origin with rounded (bevelled) edges."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for vert in bm.verts:
        vert.co.x *= max(w, 1e-4)
        vert.co.y *= max(h, 1e-4)
        vert.co.z *= max(d, 1e-4)
    r = min(r, 0.49 * min(w, h, d))
    if r > 6e-4 and seg > 0:
        bmesh.ops.bevel(bm, geom=list(bm.edges) + list(bm.verts), offset=r, offset_type="OFFSET",
                        segments=seg, profile=0.5, affect="EDGES", clamp_overlap=True)
    return _bm_to_geo(bm, soft)


def cylinder(rt, rb, h, seg=20, open_ended=False, t0=0.0, tl=2 * math.pi):
    """three.js CylinderGeometry (axis Y, centred), including partial sweeps."""
    full = abs(tl - 2 * math.pi) < 1e-6
    n = seg if full else seg + 1
    v, f = [], []
    for j, (y, r) in enumerate(((h / 2, rt), (-h / 2, rb))):
        for i in range(n):
            a = t0 + tl * i / seg
            v.append((r * math.sin(a), y, r * math.cos(a)))
    for i in range(seg):
        a, b = i, (i + 1) % n if full else i + 1
        f.append((a, n + a, n + b, b))
    if not open_ended:
        for y, off, r in ((h / 2, 0, rt), (-h / 2, n, rb)):
            if r < 1e-5:
                continue
            c = len(v)
            v.append((0, y, 0))
            for i in range(seg):
                a, b = off + i, off + ((i + 1) % n if full else i + 1)
                f.append((c, a, b) if y > 0 else (c, b, a))
    return Geo(v, f)


def sphere(r, ws=16, hs=10, p0=0.0, pl=2 * math.pi, t0=0.0, tl=math.pi):
    """three.js SphereGeometry formula (supports domes / partial spheres)."""
    v = []
    for y in range(hs + 1):
        vv = y / hs
        for x in range(ws + 1):
            u = x / ws
            v.append((-r * math.cos(p0 + u * pl) * math.sin(t0 + vv * tl),
                      r * math.cos(t0 + vv * tl),
                      r * math.sin(p0 + u * pl) * math.sin(t0 + vv * tl)))
    f = []
    for y in range(hs):
        for x in range(ws):
            a, b = y * (ws + 1) + x, y * (ws + 1) + x + 1
            c, d = (y + 1) * (ws + 1) + x + 1, (y + 1) * (ws + 1) + x
            f.append((a, d, c, b))
    return _weld(Geo(v, f))


def torus(R0, tube, rs=8, ts=20, arc=2 * math.pi):
    v, f = [], []
    for j in range(rs + 1):
        for i in range(ts + 1):
            u, w = i / ts * arc, j / rs * 2 * math.pi
            v.append(((R0 + tube * math.cos(w)) * math.cos(u), (R0 + tube * math.cos(w)) * math.sin(u), tube * math.sin(w)))
    for j in range(rs):
        for i in range(ts):
            a, b = (ts + 1) * j + i, (ts + 1) * (j + 1) + i
            f.append((a, b, b + 1, a + 1))
    return _weld(Geo(v, f))


def disc(r_in, r_out, seg=24, t0=0.0, tl=2 * math.pi):
    """Flat ring/circle in the XY plane facing +Z (three.js Ring/CircleGeometry)."""
    v, f = [], []
    full = abs(tl - 2 * math.pi) < 1e-6
    n = seg if full else seg + 1
    for i in range(n):
        a = t0 + tl * i / seg
        v.append((r_out * math.cos(a), r_out * math.sin(a), 0))
        v.append((r_in * math.cos(a), r_in * math.sin(a), 0))
    for i in range(seg):
        j = (i + 1) % n if full else i + 1
        f.append((2 * i, 2 * j, 2 * j + 1, 2 * i + 1))
    return _weld(Geo(v, f))


def lathe(profile, seg=16):
    """Revolve [(radius, y), ...] around the Y axis."""
    v, f = [], []
    m = len(profile)
    for i in range(seg):
        a = 2 * math.pi * i / seg
        for r, y in profile:
            v.append((r * math.sin(a), y, r * math.cos(a)))
    for i in range(seg):
        for k in range(m - 1):
            a, b = i * m + k, ((i + 1) % seg) * m + k
            f.append((a, b, b + 1, a + 1))
    top = len(v)
    v.append((0, profile[-1][1], 0))
    bot = len(v)
    v.append((0, profile[0][1], 0))
    for i in range(seg):
        a, b = i * m, ((i + 1) % seg) * m
        f.append((bot, b, a))
        f.append((top, a + m - 1, b + m - 1))
    return _weld(Geo(v, f))


def tube_path(points, radius, seg=6, closed=True):
    """Round tube following a polyline (piping, rails)."""
    P = [np.array(p, float) for p in points]
    n = len(P)
    v, f = [], []
    for i in range(n):
        a, b = P[i - 1] if (closed or i > 0) else P[i], P[(i + 1) % n] if (closed or i < n - 1) else P[i]
        t = b - a
        t /= max(1e-9, np.linalg.norm(t))
        up = np.array([0, 1, 0]) if abs(t[1]) < 0.9 else np.array([1, 0, 0])
        nx = np.cross(t, up)
        nx /= np.linalg.norm(nx)
        ny = np.cross(nx, t)
        for k in range(seg):
            ang = 2 * math.pi * k / seg
            v.append(P[i] + radius * (math.cos(ang) * nx + math.sin(ang) * ny))
    rng = n if closed else n - 1
    for i in range(rng):
        j = (i + 1) % n
        for k in range(seg):
            k2 = (k + 1) % seg
            f.append((i * seg + k, j * seg + k, j * seg + k2, i * seg + k2))
    return Geo(v, f)


def raw_geo(part):
    pos = np.array(part["positions"], float).reshape(-1, 3)
    idx = part.get("index")
    if idx:
        faces = [tuple(idx[i:i + 3]) for i in range(0, len(idx), 3)]
    else:
        faces = [(i, i + 1, i + 2) for i in range(0, len(pos), 3)]
    return _weld(Geo(pos, faces))


def _weld(g, eps=1e-6):
    """Merge coincident vertices and drop degenerate faces."""
    key = np.round(g.v / eps).astype(np.int64)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inv = inv.reshape(-1)
    nv = g.v[first]
    faces = []
    for face in g.f:
        nf = []
        for i in face:
            j = int(inv[i])
            if not nf or nf[-1] != j:
                nf.append(j)
        if len(nf) > 1 and nf[0] == nf[-1]:
            nf.pop()
        if len(set(nf)) >= 3:
            faces.append(tuple(nf))
    return Geo(nv, faces, g.uvmode, g.soft)


# ===========================================================================
# part records
# ===========================================================================

def part(geo, slot, color=None, shade=1.0, rough=0.7, metal=0.0, emissive=None, estrength=0.0,
         opacity=1.0, texmap=None, double=False, role=None):
    return {"geo": geo, "slot": slot, "color": color, "shade": shade, "rough": rough, "metal": metal,
            "emissive": emissive, "estrength": estrength, "opacity": opacity, "texmap": texmap,
            "double": double, "role": role}


def volume(geo):
    e = geo.v.max(0) - geo.v.min(0)
    return float(np.prod(np.maximum(e, 0.005)))


# ===========================================================================
# Family 1 — upholstered seating (fully parametric, from the item spec)
# ===========================================================================

def leg_style(it):
    sp = it["spec"]
    if sp.get("legs") is False:
        return "plinth"
    style = it["style"]
    if style in ("Mid-Century", "Scandinavian", "Japandi", "Coastal"):
        return "taper"
    if style in ("Traditional", "Transitional", "Glam", "Luxury"):
        return "turned"
    if style == "Industrial":
        return "sled"
    if style in ("Farmhouse", "Rustic", "Bohemian"):
        return "block"
    return "taper" if it["kind"] in ("armchair", "accent") else "block"


def build_upholstered(it):
    w, d, h = it["w"], it["d"], it["h"]
    sp, kind = it["spec"], it["kind"]
    sofa = kind in ("sofa", "loveseat", "sectional", "daybed")
    seats = max(2, min(5, int(sp.get("seats") or round(w / 0.7)))) if sofa else 1
    seat_h = float(sp.get("seatH") or 0.44)
    style = leg_style(it)
    leg_h = 0.06 if style == "plinth" else min(0.14, seat_h * 0.3)
    cush_t = 0.14 if sofa else 0.12
    base_top = max(leg_h + 0.08, seat_h - cush_t)
    arms = sp.get("arms", sofa and kind != "daybed")
    arm_w = (0.17 if sofa else 0.11) if arms else 0.0
    back_t = 0.2 if sofa else 0.13
    recline = float(sp.get("recline") or 0.0)
    chaise = bool(sp.get("chaise"))
    body_d = max(0.7, d - 0.85) if chaise else d
    body_z = -d / 2 + body_d / 2
    rolled = it["style"] in ("Traditional", "Transitional", "Glam", "Luxury")
    P = []

    # frame
    fw = w - arm_w if arms else w
    P.append(part(rbox(fw, base_top - leg_h, body_d - 0.025, 0.035, 2, soft=True).transformed(T(0, (leg_h + base_top) / 2, body_z - 0.0125)),
                  "main", role="frame"))
    cw = min(1.0, w * 0.4)
    if chaise:
        P.append(part(rbox(cw, base_top - leg_h, d - body_d + 0.05, 0.035, 2, soft=True).transformed(
            T(w / 2 - cw / 2, (leg_h + base_top) / 2, d / 2 - (d - body_d) / 2)), "main", role="frame"))

    # arms (rolled for traditional styles)
    arm_top = min(h - 0.05, seat_h + (0.2 if sofa else 0.17))
    if arms:
        for s in (-1, 1):
            x = s * (w / 2 - arm_w / 2)
            if rolled:
                body_h = arm_top - leg_h - arm_w * 0.55
                P.append(part(rbox(arm_w * 0.9, body_h, body_d, 0.03, 2, soft=True).transformed(
                    T(x, leg_h + body_h / 2, body_z)), "main", role="arm"))
                roll = cylinder(arm_w * 0.55, arm_w * 0.55, body_d, 16).transformed(T(x, arm_top - arm_w * 0.55, body_z) @ R("x", math.pi / 2))
                P.append(part(roll, "main", role="arm"))
            else:
                P.append(part(rbox(arm_w, arm_top - leg_h, body_d, 0.045, 2, soft=True).transformed(
                    T(x, (leg_h + arm_top) / 2, body_z)), "main", role="arm"))

    # back panel (reclined around its bottom edge)
    back_bot = base_top - 0.05
    bh = h - back_bot
    back_w = w - 0.02 if arms else w        # inset so its ends never sit flush with the arms
    back = rbox(back_w, bh, back_t, 0.05, 2, soft=True).transformed(T(0, bh / 2, 0))
    P.append(part(back.transformed(T(0, back_bot, -d / 2 + back_t / 2) @ R("x", -recline)), "main", role="back"))

    # seat cushions with piping
    inner_w = w - 2 * arm_w
    cush_w = inner_w / seats
    seat_d = body_d - back_t - 0.03
    cz = -d / 2 + back_t + seat_d / 2 + 0.01
    for i in range(seats):
        x = -inner_w / 2 + cush_w * (i + 0.5)
        if chaise and x > w / 2 - cw:
            continue
        P.append(part(rbox(cush_w - 0.02, cush_t, seat_d, 0.055, 3, soft=True).transformed(T(x, seat_h - cush_t / 2, cz)),
                      "accent", role="cushion"))
        hw, hd = (cush_w - 0.06) / 2, (seat_d - 0.04) / 2
        y = seat_h - 0.012
        P.append(part(tube_path([(x - hw, y, cz - hd), (x + hw, y, cz - hd), (x + hw, y, cz + hd), (x - hw, y, cz + hd)], 0.007, 5),
                      "accent", shade=0.72, role="piping"))
    if chaise:
        cl = d - back_t - 0.03
        x = w / 2 - cw / 2 - arm_w / 2
        ccw = cw - arm_w
        P.append(part(rbox(ccw - 0.02, cush_t, cl, 0.055, 3, soft=True).transformed(T(x, seat_h - cush_t / 2, -d / 2 + back_t + cl / 2 + 0.01)),
                      "accent", role="cushion"))

    # back cushions (sofas, and chairs with tall backs)
    bc_h = (h - seat_h) * 0.82
    if sofa or (h - seat_h) > 0.35:
        n = seats
        bw = inner_w / n
        for i in range(n):
            x = -inner_w / 2 + bw * (i + 0.5)
            g = rbox(bw - 0.03, bc_h, 0.15, 0.06, 3, soft=True).transformed(T(0, bc_h / 2, 0))
            M = T(x, seat_h - 0.01, -d / 2 + back_t + 0.06) @ R("x", -recline - 0.12)
            P.append(part(g.transformed(M), "main", shade=0.94, role="backcushion"))
            if sp.get("tuft"):
                for bx in (-0.25, 0.25):
                    for by in (0.35, 0.68):
                        btn = sphere(0.013, 8, 5).transformed(M @ T(bx * (bw - 0.03), by * bc_h, 0.08))
                        P.append(part(btn, "accent", shade=0.55, role="button"))

    # legs
    inset = 0.08
    xs = [-w / 2 + inset, w / 2 - inset]
    zs = [body_z - body_d / 2 + inset, body_z + body_d / 2 - inset]
    spots = [(x, z) for x in xs for z in zs]
    if chaise:
        spots.append((w / 2 - inset, d / 2 - inset))
        spots.append((w / 2 - cw + inset, d / 2 - inset))
    if w > 2.2 and style != "sled":
        spots += [(0, zs[0]), (0, zs[1])]
    if style == "plinth":
        P.append(part(rbox(w - 0.08, leg_h, body_d - 0.08, 0.01, 1).transformed(T(0, leg_h / 2, body_z)), "accent", shade=0.5, role="leg"))
    elif style == "sled":
        for x in xs:
            rails = [(x, 0.012, zs[0]), (x, leg_h, zs[0]), (x, leg_h, zs[1]), (x, 0.012, zs[1])]
            P.append(part(tube_path(rails, 0.012, 6), "accent", metal=0.8, rough=0.35, role="leg"))
    else:
        for x, z in spots:
            if style == "taper":
                g = cylinder(0.028, 0.016, leg_h, 12).transformed(T(x, leg_h / 2, z))
            elif style == "turned":
                prof = [(0.016, 0), (0.022, leg_h * 0.12), (0.03, leg_h * 0.3), (0.018, leg_h * 0.55), (0.026, leg_h * 0.82), (0.028, leg_h)]
                g = lathe(prof, 12).transformed(T(x, 0, z))
            else:
                g = rbox(0.06, leg_h, 0.06, 0.008, 1).transformed(T(x, leg_h / 2, z))
            P.append(part(g, "accent", shade=0.8, role="leg"))
    return P


# ===========================================================================
# generic refinement of extracted Furniture.tsx parts
# ===========================================================================

SOFT_CATS = {"seating", "beds", "textiles", "nursery"}


def classify(p, it):
    """Map an extracted part's material to a slot."""
    c = p["color"].lower()
    if p["transparent"] and p["opacity"] < 0.9:
        return "glass", 1.0
    if p["emissiveIntensity"] > 0 and p["emissive"] != "#000000":
        return "glow", 1.0
    for slot, base in (("main", it["main"]), ("accent", it["accent"])):
        k = derived_shade(c, base.lower())
        if k is not None:
            return slot, k
    return "fixed", 1.0


def leaf_mesh(L, W, curl=0.25, segs=4):
    """A curved leaf strip along +X with a pointed tip, lying in the XZ plane."""
    v, f = [], []
    for i in range(segs + 1):
        t = i / segs
        half = W * 0.5 * math.sin(math.pi * min(1.0, t * 1.05)) ** 0.8
        y = curl * L * (t ** 2)
        v.append((t * L, y, -half))
        v.append((t * L, y + 0.15 * half, 0))
        v.append((t * L, y, half))
    for i in range(segs):
        a = i * 3
        f.append((a, a + 3, a + 4, a + 1))
        f.append((a + 1, a + 4, a + 5, a + 2))
    return Geo(v, f)


LEAF = {  # foliage type -> (leaf length, width as fraction of blob radius, curl, count factor)
    "broad": (0.62, 0.42, 0.3, 0.7), "tree": (0.42, 0.26, 0.2, 1.0), "bush": (0.34, 0.2, 0.2, 1.2),
    "palm": (0.8, 0.1, 0.35, 1.0), "fern": (0.5, 0.12, 0.45, 1.3), "trailing": (0.25, 0.18, 0.1, 1.2),
    "rosette": (0.45, 0.2, -0.1, 0.9), "vine": (0.25, 0.18, 0.1, 1.2),
}


LEAF_CAP = {2: 16, 1: 10, 0: 6}


def leaf_cluster(radius, M, kind, seed, detail=2):
    """Replace a foliage blob (sphere of `radius` under transform M) with leaves."""
    L0, W0, curl, cf = LEAF.get(kind, LEAF["bush"])
    rng = np.random.default_rng(seed)
    scale = np.linalg.norm(M[:3, :3], axis=0).mean()
    rr = radius * scale
    n = int(np.clip(cf * 16 * (rr / 0.18) ** 1.2, 4, LEAF_CAP[detail]))
    golden = math.pi * (3 - math.sqrt(5))
    out = []
    for i in range(n):
        yv = 1 - (i + 0.5) / n * 1.6          # mostly upper hemisphere
        rad = math.sqrt(max(0.0, 1 - yv * yv))
        th = golden * i
        u = np.array([math.cos(th) * rad, yv, math.sin(th) * rad])
        L = radius * L0 * rng.uniform(0.8, 1.15)
        Wd = radius * W0 * rng.uniform(0.85, 1.15)
        leaf = leaf_mesh(L, Wd, curl, segs=3 if detail >= 1 else 2)
        # orient leaf: +X along u (tilted up), base on the blob at 0.55 r
        tdir = u + np.array([0, 0.35, 0])
        tdir /= np.linalg.norm(tdir)
        side = np.cross(tdir, [0, 1, 0])
        if np.linalg.norm(side) < 1e-3:
            side = np.array([1.0, 0, 0])
        side /= np.linalg.norm(side)
        up = np.cross(side, tdir)
        B = np.eye(4)
        B[:3, 0], B[:3, 1], B[:3, 2] = tdir, up, side
        B[:3, 3] = u * radius * 0.5
        out.append(leaf.transformed(M @ B))
    return out


def blade(w, h, d):
    """Pointed upright leaf blade filling a thin box (snake plant, grasses)."""
    v, f = [], []
    segs = 5
    for i in range(segs + 1):
        t = i / segs
        half = w * 0.5 * (1 - t ** 1.6)
        bend = d * 0.4 * t * t
        v.append((-half, t * h - h / 2, bend))
        v.append((0, t * h - h / 2, bend + d * 0.15))
        v.append((half, t * h - h / 2, bend))
    for i in range(segs):
        a = i * 3
        f.append((a, a + 1, a + 4, a + 3))
        f.append((a + 1, a + 2, a + 5, a + 4))
    return Geo(v, f)


def wavy_sheet(w, h, d, folds):
    """Curtain panel: a sheet with soft vertical folds, centred, depth <= d."""
    nx, ny = max(24, folds * 8), 3
    amp = d * 0.45
    v, f = [], []
    for j in range(ny + 1):
        for i in range(nx + 1):
            x = -w / 2 + w * i / nx
            v.append((x, -h / 2 + h * j / ny, amp * math.sin(2 * math.pi * folds * i / nx)))
    for j in range(ny):
        for i in range(nx):
            a = j * (nx + 1) + i
            f.append((a, a + 1, a + nx + 2, a + nx + 1))
    return Geo(v, f)


def rumpled_slab(w, h, d, seed, amp=0.012):
    """Duvet/mattress top: subdivided box whose top surface has soft folds."""
    nx, nz = 10, 12
    rng = np.random.default_rng(seed)
    bumps = [(rng.uniform(-w / 2, w / 2), rng.uniform(-d / 2, d / 2), rng.uniform(0.15, 0.4)) for _ in range(6)]
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=nx, y_segments=nz, size=0.5)
    top = []
    for vert in bm.verts:
        x, z = vert.co.x * w, vert.co.y * d
        edge = min(1.0, (w / 2 - abs(x)) / 0.06, (d / 2 - abs(z)) / 0.06)
        dy = sum(amp * math.exp(-((x - bx) ** 2 + (z - bz) ** 2) / (2 * s * s)) for bx, bz, s in bumps)
        vert.co = Vector((x, h / 2 - amp * 1.2 + dy - (1 - max(0.0, edge)) * 0.03, z))
        top.append(vert)
    bm.verts.ensure_lookup_table()
    # walls down to the bottom
    ret = bmesh.ops.extrude_face_region(bm, geom=list(bm.faces))
    moved = [g for g in ret["geom"] if isinstance(g, bmesh.types.BMVert)]
    for vert in moved:
        vert.co.y = -h / 2
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return _bm_to_geo(bm, soft=True)


def refine_part(p, it, detail):
    """Rebuild one extracted primitive as refined geometry (three item space)."""
    t, a = p["type"], p["params"] or {}
    M = np.array(p["matrix"], float).reshape(4, 4).T
    cat = it["category"]
    slot, shade = classify(p, it)
    soft = cat in SOFT_CATS and slot in ("main", "accent")
    plant = cat in PLANT_CATS
    seg_c = 22 if detail >= 2 else 14 if detail == 1 else 10
    common = dict(rough=p["roughness"], metal=p["metalness"], opacity=p["opacity"],
                  emissive=p["emissive"], estrength=p["emissiveIntensity"])
    color = p["color"]
    texmap = p.get("map")

    # foliage blobs become leaf clusters
    if plant and slot in ("main", "fixed") and is_green(color) and t in ("SphereGeometry", "IcosahedronGeometry", "DodecahedronGeometry", "OctahedronGeometry"):
        r = a.get("radius", 0.1)
        kind = it["spec"].get("foliage", "bush")
        axes = np.linalg.norm(M[:3, :3], axis=0)
        if axes.min() < 0.6 * axes.max():
            # a flattened blob is a single large leaf: fill its ellipse with a leaf blade
            order = np.argsort(axes)              # thin, mid, long
            long_ax, mid_ax, thin_ax = order[2], order[1], order[0]
            lf = leaf_mesh(2 * r, 1.7 * r, curl=0.18, segs=6).transformed(T(-r, 0, 0))
            B = np.eye(4)
            cols = np.zeros((3, 3))
            cols[:, 0] = np.eye(3)[long_ax]
            cols[:, 1] = np.eye(3)[thin_ax]
            cols[:, 2] = np.cross(cols[:, 0], cols[:, 1])
            B[:3, :3] = cols
            return [part(lf.transformed(M @ B), slot, color, shade, double=True, **common)]
        seed = abs(hash((it["id"], tuple(np.round(M[:3, 3], 3))))) % (2 ** 31)
        rr = r * np.linalg.norm(M[:3, :3], axis=0).mean()
        if rr < 0.035:   # tiny vine beads: a few leaves, no core (hanging plants have dozens)
            leaves = leaf_cluster(r, M, kind, seed, 0)[:3]
            return [part(lf, slot, color, shade, double=True, **common) for lf in leaves]
        leaves = leaf_cluster(r, M, kind, seed, detail)
        core = sphere(r * 0.45, 8, 5).transformed(M)
        return [part(core, slot, color, shade * 0.75, **common)] + [part(lf, slot, color, shade, double=True, **common) for lf in leaves]

    if t == "BoxGeometry":
        w, h, d = a["width"], a["height"], a["depth"]
        mn = min(w, h, d)
        if plant and slot in ("main", "fixed") and is_green(color) and (min(w, d) < 0.03 and h > 0.15):
            g = blade(max(w, d) * 1.4, h, min(w, d) * 2)
            return [part(g.transformed(M), slot, color, shade, double=True, **common)]
        if cat == "textiles" and it["mount"] == "wall" and h > 0.8:
            folds = max(3, int(w / 0.18))
            g = wavy_sheet(w, h, max(d, 0.04), folds)
            g.soft = True
            return [part(g.transformed(M), slot, color, shade, double=True, **common)]
        if cat == "beds" and slot in ("main", "accent", "fixed") and w > 0.8 and d > 0.8 and h < 0.32:
            seed = abs(hash(it["id"])) % (2 ** 31)
            return [part(rumpled_slab(w, h, d, seed).transformed(M), slot, color, shade, **common)]
        if texmap:
            g = rbox(w, h, d, 0, 0)
            g.uvmode = "unit"
            return [part(g.transformed(M), slot, color, shade, texmap=texmap, **common)]
        if soft:
            r, seg = min(0.06, mn * 0.3), (2 if detail >= 1 else 1)
        else:
            r, seg = min(0.008, mn * 0.25), (1 if detail >= 1 else 0)
        if mn < 0.004:
            r, seg = 0, 0
        g = rbox(w, h, d, r, seg, soft=soft)
        return [part(g.transformed(M), slot, color, shade, **common)]

    if t == "CylinderGeometry":
        rt, rb, hh = a.get("radiusTop", 0.1), a.get("radiusBottom", 0.1), a.get("height", 0.1)
        r_world = max(rt, rb) * np.linalg.norm(M[:3, :3], axis=0)[[0, 2]].max()
        seg = 48 if r_world > 0.45 else seg_c if max(rt, rb) > 0.04 else max(8, seg_c // 2)   # big discs (round rugs, tables) stay round
        g = cylinder(rt, rb, hh, seg, a.get("openEnded", False), a.get("thetaStart", 0.0), a.get("thetaLength", 2 * math.pi))
        g.uvmode = "unit" if texmap else "world"
        return [part(g.transformed(M), slot, color, shade, texmap=texmap, double=a.get("openEnded", False), **common)]
    if t == "ConeGeometry":
        g = cylinder(0.0, a.get("radius", 0.1), a.get("height", 0.1), seg_c, a.get("openEnded", False),
                     a.get("thetaStart", 0.0), a.get("thetaLength", 2 * math.pi))
        return [part(g.transformed(M), slot, color, shade, **common)]
    if t == "SphereGeometry":
        r = a.get("radius", 0.1)
        ws, hs = (18, 11) if r > 0.06 else (10, 6)
        if detail == 0:
            ws, hs = max(8, ws // 2), max(5, hs // 2)
        g = sphere(r, ws, hs, a.get("phiStart", 0.0), a.get("phiLength", 2 * math.pi), a.get("thetaStart", 0.0), a.get("thetaLength", math.pi))
        g.soft = soft
        return [part(g.transformed(M), slot, color, shade, double=a.get("thetaLength", math.pi) < math.pi - 1e-3, **common)]
    if t == "TorusGeometry":
        g = torus(a.get("radius", 0.1), a.get("tube", 0.02), 8 if detail else 6, 24 if detail else 14, a.get("arc", 2 * math.pi))
        return [part(g.transformed(M), slot, color, shade, **common)]
    if t in ("RingGeometry", "CircleGeometry"):
        if t == "RingGeometry":
            g = disc(a.get("innerRadius", 0.05), a.get("outerRadius", 0.1), 24, a.get("thetaStart", 0.0), a.get("thetaLength", 2 * math.pi))
        else:
            g = disc(0.0, a.get("radius", 0.1), 24, a.get("thetaStart", 0.0), a.get("thetaLength", 2 * math.pi))
        return [part(g.transformed(M), slot, color, shade, double=True, texmap=texmap, **common)]
    if t == "PlaneGeometry":
        w, h = a.get("width", 1), a.get("height", 1)
        g = Geo([(-w / 2, -h / 2, 0), (w / 2, -h / 2, 0), (w / 2, h / 2, 0), (-w / 2, h / 2, 0)], [(0, 1, 2, 3)], "unit")
        return [part(g.transformed(M), slot, color, shade, double=True, texmap=texmap, **common)]
    if "positions" in p:
        return [part(raw_geo(p).transformed(M), slot, color, shade, **common)]
    return []


def rug_fringe(it, parts):
    """Short fringe along the two short edges of rectangular rugs (inside the footprint)."""
    if not it["spec"].get("rug") or it["spec"].get("round"):
        return []
    w, d = it["w"], it["d"]
    long_x = w >= d
    out = []
    n = int((d if long_x else w) / 0.035)
    for s in (-1, 1):
        for i in range(n):
            t = -0.5 + (i + 0.5) / n
            if long_x:
                x, z = s * (w / 2 - 0.02), t * d
                g = cylinder(0.004, 0.004, 0.04, 4).transformed(T(x, 0.003, z) @ R("z", math.pi / 2))
            else:
                x, z = t * w, s * (d / 2 - 0.02)
                g = cylinder(0.004, 0.004, 0.04, 4).transformed(T(x, 0.003, z) @ R("x", math.pi / 2))
            out.append(part(g, "main", shade=0.85))
    return out


def ensure_slots(P, it):
    """Every model needs real `main` and `accent` parts (they carry the colourways)."""
    def groups():
        g = {}
        for p in P:
            if p["slot"] == "fixed":
                g.setdefault(p["color"].lower(), []).append(p)
        return sorted(g.items(), key=lambda kv: -sum(volume(q["geo"]) for q in kv[1]))

    for slot, base in (("main", it["main"]), ("accent", it["accent"])):
        if any(p["slot"] == slot for p in P):
            continue
        cand = groups()
        if cand:
            color, members = cand[0]
            k = min(1.0, max(0.3, lum(hex_rgb(color)) / max(0.05, lum(hex_rgb(base)))))
            for q in members:
                q["slot"], q["shade"] = slot, k
            continue
        # no fixed parts: hand the smallest piece of the other slot over
        other = [p for p in P if p["slot"] in ("main", "accent")]
        if len(other) > 1:
            q = min(other, key=lambda p: volume(p["geo"]))
            q["slot"], q["shade"] = slot, 1.0
            continue
        # a single-piece fixture (light strips, flush lights): add slim end caps in the
        # missing slot, inside the existing bounding box so the fit is unchanged
        V = np.vstack([p["geo"].v for p in P])
        mn, mx = V.min(0), V.max(0)
        ext = mx - mn
        cw = max(0.006, min(0.025, ext[0] * 0.04))
        ctr = (mn + mx) / 2
        for x in (mn[0] + cw / 2, mx[0] - cw / 2):
            cap = rbox(cw, ext[1] * 0.92, ext[2] * 0.92, min(0.004, cw * 0.3), 1).transformed(T(x, ctr[1], ctr[2]))
            P.append(part(cap, slot, metal=0.6, rough=0.35, role="cap"))


# ===========================================================================
# assembling, fitting, materials
# ===========================================================================

def build_parts(it, parts_json, detail):
    if it["category"] == "seating" and it["kind"] in UPHOLSTERED:
        P = build_upholstered(it)
    else:
        P = []
        for p in parts_json[it["id"]]["parts"]:
            P.extend(refine_part(p, it, detail))
        P.extend(rug_fringe(it, P))
    ensure_slots(P, it)
    return P


def fit(P, it):
    """Scale/translate all geometry so the bounding box matches the spec box."""
    V = np.vstack([p["geo"].v for p in P])
    mn, mx = V.min(0), V.max(0)
    w, d, h, mount = it["w"], it["d"], it["h"], it["mount"]
    ext = np.maximum(mx - mn, 1e-6)
    s = np.array([w / ext[0], 1.0, d / ext[2]])
    c_old = (mn + mx) / 2
    new_min_y, sy = mn[1], 1.0
    if mount in ("floor", "surface", "opening"):
        sy, new_min_y = h / ext[1], 0.0
    stats = {"scale": [round(float(s[0]), 3), round(float(sy), 3), round(float(s[2]), 3)]}
    for p in P:
        v = p["geo"].v
        out = np.empty_like(v)
        out[:, 0] = (v[:, 0] - c_old[0]) * s[0]
        out[:, 2] = (v[:, 2] - c_old[2]) * s[2]
        out[:, 1] = (v[:, 1] - mn[1]) * sy + new_min_y
        p["geo"].v = out
    return stats


TEX_RULES = [  # (keyword in name/style/kind, texture)
    ("marble", "marble"), ("leather", "leather"), ("velvet", "velvet"), ("boucle", "boucle"),
    ("bouclé", "boucle"), ("rattan", "rattan"), ("wicker", "rattan"), ("woven", "rattan"), ("cane", "rattan"),
    ("basket", "rattan"), ("knit", "knit"), ("ceramic", "ceramic"), ("stoneware", "ceramic"), ("terracotta", "ceramic"),
]
WOODY = {"tables", "storage", "dining", "kitchen", "doors", "office", "closet", "pantry", "nursery", "walldecor", "outdoor"}
BATH = {"vanity", "bathtub", "shower", "toilet", "towelrack", "vamirror"}


def texture_for(it, slot, color, metal):
    if metal > 0.5:
        return "brushed_metal"
    text = f'{it["name"]} {it["style"]} {it["kind"]}'.lower()
    cat = it["category"]
    for kw, tex in TEX_RULES:
        if kw in text and not (tex == "rattan" and cat in PLANT_CATS and slot == "main"):
            return tex
    L = lum(hex_rgb(color))
    if cat in PLANT_CATS:
        return None if slot == "main" else "ceramic"
    if cat == "seating":
        if it["kind"] in UPHOLSTERED or slot == "main":
            if it["style"] in ("Glam", "Luxury"):
                return "velvet"
            if it["style"] in ("Organic Modern", "Japandi") or "curve" in text:
                return "boucle"
            return "linen"
        return "oak" if L > 0.45 else "walnut"
    if cat == "beds":
        return "linen" if (slot == "accent" or it["spec"].get("uphol")) else ("oak" if L > 0.45 else "walnut")
    if cat == "textiles":
        return "knit" if "throw" in text else "linen"
    if cat in BATH:
        return "ceramic" if L > 0.6 else "painted"
    if cat in ("ceilight", "walllight", "floorlamp", "archlight"):
        return "linen" if (slot == "main" and L > 0.55) else "painted"
    if cat in WOODY:
        return "oak" if L > 0.45 else "walnut"
    return "painted"


def to_blender(v):
    return np.c_[v[:, 0], -v[:, 2], v[:, 1]]


def face_uvs(verts3, face, mode):
    """Box-projected UVs (in metres x density) or unit UVs across the part."""
    P = verts3[list(face)]
    n = np.cross(P[1] - P[0], P[2] - P[0])
    ax = int(np.argmax(np.abs(n)))
    a, b = [(1, 2), (0, 2), (0, 1)][ax]
    if mode == "unit":
        return None
    return [(p[a] * UV_DENSITY, p[b] * UV_DENSITY) for p in P]


def unit_uvs(geo):
    """UVs 0..1 across the largest face direction (art, rugs)."""
    v = geo.v
    mn, mx = v.min(0), v.max(0)
    ext = mx - mn
    flat = int(np.argmin(ext))
    a, b = [i for i in range(3) if i != flat]
    out = []
    for face in geo.f:
        uv = []
        for i in face:
            p = v[i]
            u = (p[a] - mn[a]) / max(1e-6, ext[a])
            w = (p[b] - mn[b]) / max(1e-6, ext[b])
            if flat == 1:  # top face (rug): x across, z down the image
                uv.append((u, 1 - w))
            else:          # front face (art): x across, y up
                uv.append((u, w))
        out.append(uv)
    return out


def material_key(p):
    if p["slot"] in ("main", "accent"):
        return p["slot"] if not p["texmap"] else f'{p["slot"]}_map'
    if p["slot"] == "glass":
        return f'glass_{p["color"].lstrip("#")}'
    if p["slot"] == "glow":
        return f'glow_{p["color"].lstrip("#")}'
    if p["texmap"]:
        return "art"
    return f'fixed_{p["color"].lstrip("#")}'


def decode_png(data_url, gray=False):
    import base64
    import io
    from PIL import Image
    raw = base64.b64decode(data_url.split(",", 1)[1])
    im = Image.open(io.BytesIO(raw)).convert("RGBA")
    im.thumbnail((256, 256))
    if gray:
        g = np.asarray(im.convert("L"), float)
        g = g / max(1.0, np.percentile(g, 90)) * 255   # normalise so the tint stays true
        im = Image.fromarray(np.clip(g, 0, 255).astype(np.uint8), "L").convert("RGB")
    path = os.path.join(tempfile.gettempdir(), f"rc_map_{abs(hash(data_url)) % 10 ** 9}.png")
    im.save(path)
    return path


def make_material(key, p, it):
    m = bpy.data.materials.new(key)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    slot = p["slot"]
    if slot == "main":
        col = it["main"]
    elif slot == "accent":
        col = it["accent"]
    else:
        col = p["color"]
    lin = srgb_to_lin(hex_rgb(col))
    bsdf.inputs["Base Color"].default_value = (*lin, 1)
    bsdf.inputs["Roughness"].default_value = float(np.clip(p["rough"], 0.04, 1))
    bsdf.inputs["Metallic"].default_value = float(np.clip(p["metal"], 0, 1))
    if slot == "glass":
        bsdf.inputs["Transmission Weight"].default_value = 1.0
        bsdf.inputs["Roughness"].default_value = 0.05
        bsdf.inputs["IOR"].default_value = 1.45
    if slot == "glow":
        bsdf.inputs["Emission Color"].default_value = (*srgb_to_lin(hex_rgb(p["emissive"] if p["emissive"] != "#000000" else col)), 1)
        bsdf.inputs["Emission Strength"].default_value = float(max(1.0, p["estrength"] * 2.5))
    if p["metal"] >= 0.8 and p["rough"] <= 0.18:
        bsdf.inputs["Roughness"].default_value = 0.04   # mirror
    if p["texmap"]:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = bpy.data.images.load(decode_png(p["texmap"], gray=(slot in ("main", "accent"))))
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    m.use_backface_culling = not p["double"]
    m["rc_slot"] = slot if slot in ("main", "accent", "glass", "glow") else ("art" if p["texmap"] else "fixed")
    if slot in ("main", "accent") and not p["texmap"]:
        tx = texture_for(it, slot, col, p["metal"])
        if tx:
            m["rc_tex"] = tx
    return m


def build_object(it, P):
    """One mesh with material slots, UVs and a per-corner shade attribute."""
    keys, mats = [], []
    verts, faces, fmat, fshade, fuv, fsoft = [], [], [], [], [], []
    off = 0
    for p in P:
        k = material_key(p)
        if k not in keys:
            keys.append(k)
            mats.append(make_material(k, p, it))
        mi = keys.index(k)
        g = p["geo"]
        uvs_unit = unit_uvs(g) if (g.uvmode == "unit" or p["texmap"]) else None
        verts.append(g.v)
        for fi, face in enumerate(g.f):
            faces.append([i + off for i in face])
            fmat.append(mi)
            fshade.append(p["shade"])
            fsoft.append(g.soft)
            fuv.append(uvs_unit[fi] if uvs_unit else face_uvs(g.v, face, "world"))
        off += len(g.v)
    V3 = np.vstack(verts)
    me = bpy.data.meshes.new(it["id"])
    me.from_pydata([tuple(x) for x in to_blender(V3)], [], faces)
    me.validate(clean_customdata=False)
    for m in mats:
        me.materials.append(m)
    me.polygons.foreach_set("material_index", fmat[:len(me.polygons)])
    uv = me.uv_layers.new(name="UVMap")
    data = []
    for poly, uvs in zip(me.polygons, fuv):
        for k, li in enumerate(poly.loop_indices):
            data.append(uvs[k] if k < len(uvs) else (0, 0))
    uv.data.foreach_set("uv", [c for xy in data for c in xy])
    shade_attr = me.attributes.new("shade", "FLOAT", "CORNER")
    sv = []
    for poly, s in zip(me.polygons, fshade):
        sv.extend([s] * poly.loop_total)
    shade_attr.data.foreach_set("value", sv)
    me.shade_smooth()
    me.set_sharp_from_angle(angle=math.radians(40))
    if any(fsoft):   # soft goods (cushions, curtains, duvets) stay fully smooth
        sharp = me.attributes.get("sharp_edge")
        if sharp:
            soft_edges = set()
            for poly, sf in zip(me.polygons, fsoft):
                if sf:
                    soft_edges.update(poly.edge_keys)
            vals = np.zeros(len(me.edges), bool)
            sharp.data.foreach_get("value", vals)
            for e in me.edges:
                if e.key in soft_edges:
                    vals[e.index] = False
            sharp.data.foreach_set("value", vals)
    ob = bpy.data.objects.new(it["id"], me)
    bpy.context.scene.collection.objects.link(ob)
    return ob, len(V3)


def tri_count(P):
    return sum(sum(len(f) - 2 for f in p["geo"].f) for p in P)


# ===========================================================================
# scene, AO bake, export, renders
# ===========================================================================

def fresh_scene(samples=24):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    TEX_CACHE.clear()   # images die with the old scene
    s = bpy.context.scene
    s.render.engine = "CYCLES"
    s.cycles.device = "CPU"
    s.cycles.samples = samples
    s.cycles.use_denoising = True
    s.cycles.max_bounces = 4
    if os.environ.get("RC_THREADS"):          # parallel shards: one render thread each
        s.render.threads_mode = "FIXED"
        s.render.threads = int(os.environ["RC_THREADS"])
    s.render.film_transparent = True
    s.view_settings.view_transform = "Standard"
    w = bpy.data.worlds.new("w")
    s.world = w
    w.use_nodes = True
    w.node_tree.nodes["Background"].inputs["Color"].default_value = (0.9, 0.92, 0.95, 1)
    w.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.3
    w.light_settings.distance = 0.18
    return s


def bake_ao(ob, it):
    """Ambient occlusion into a vertex colour attribute, multiplied by the shade."""
    s = bpy.context.scene
    me = ob.data
    col = me.color_attributes.new("Col", "BYTE_COLOR", "CORNER")
    me.color_attributes.active_color = col
    helpers = []
    mn = np.array(ob.bound_box[0])
    mx = np.array(ob.bound_box[6])
    if it["mount"] in ("floor", "surface", "opening"):
        bpy.ops.mesh.primitive_plane_add(size=max(6.0, it["w"] * 3, it["d"] * 3), location=(0, 0, 0))
        helpers.append(bpy.context.active_object)
    elif it["mount"] == "wall":
        bpy.ops.mesh.primitive_plane_add(size=6.0, location=(0, mx[1] + 0.001, 0), rotation=(math.pi / 2, 0, 0))
        helpers.append(bpy.context.active_object)
    elif it["mount"] == "ceiling":
        bpy.ops.mesh.primitive_plane_add(size=6.0, location=(0, 0, mx[2] + 0.001))
        helpers.append(bpy.context.active_object)
    s.render.bake.target = "VERTEX_COLORS"
    s.cycles.samples = 24
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    try:
        bpy.ops.object.bake(type="AO")
    except RuntimeError as e:
        print("  AO bake failed:", e)
    for hpl in helpers:
        bpy.data.objects.remove(hpl, do_unlink=True)
    n = len(col.data)
    rgba = np.empty(n * 4, np.float32)
    col.data.foreach_get("color", rgba)
    rgba = rgba.reshape(-1, 4)
    shade = np.empty(n, np.float32)
    me.attributes["shade"].data.foreach_get("value", shade)
    ao = 0.6 + 0.4 * rgba[:, 0]              # keep AO gentle; buried vertices never go black
    f = np.clip(ao * shade, 0, 1)
    rgba[:, 0] = rgba[:, 1] = rgba[:, 2] = f
    rgba[:, 3] = 1
    col.data.foreach_set("color", rgba.ravel())
    me.attributes.remove(me.attributes["shade"])


def export_glb(ob, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_yup=True,
                              export_extras=True, export_materials="EXPORT", export_vertex_color="ACTIVE",
                              export_image_format="WEBP", export_image_quality=70, export_animations=False,
                              export_cameras=False, export_lights=False, export_texcoords=True,
                              export_normals=True)


TEX_CACHE = {}


def add_render_textures(ob):
    """For Blender renders only (after export): shared textures + AO vertex colours."""
    for m in ob.data.materials:
        nt = m.node_tree
        bsdf = nt.nodes["Principled BSDF"]
        has_ao = "Col" in ob.data.color_attributes
        vc = nt.nodes.new("ShaderNodeVertexColor") if has_ao else nt.nodes.new("ShaderNodeRGB")
        if has_ao:
            vc.layer_name = "Col"
        else:
            vc.outputs[0].default_value = (1, 1, 1, 1)
        base_link = bsdf.inputs["Base Color"].links
        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.inputs["Factor"].default_value = 1.0
        if base_link:
            nt.links.new(base_link[0].from_socket, mix.inputs[6])
        else:
            mix.inputs[6].default_value = bsdf.inputs["Base Color"].default_value
        m["_base_socket"] = 1
        tex_name = m.get("rc_tex")
        if tex_name:
            path = os.path.join(TEXDIR, f"{tex_name}.webp")
            if path not in TEX_CACHE:
                TEX_CACHE[path] = bpy.data.images.load(path) if os.path.exists(path) else None
            img = TEX_CACHE[path]
            if img:
                tn = nt.nodes.new("ShaderNodeTexImage")
                tn.image = img
                img.colorspace_settings.name = "Non-Color"
                mix2 = nt.nodes.new("ShaderNodeMix")
                mix2.data_type = "RGBA"
                mix2.blend_type = "MULTIPLY"
                mix2.inputs["Factor"].default_value = 1.0
                nt.links.new(mix.outputs[2], mix2.inputs[6])
                nt.links.new(tn.outputs["Color"], mix2.inputs[7])
                nt.links.new(vc.outputs["Color"], mix.inputs[7])
                nt.links.new(mix2.outputs[2], bsdf.inputs["Base Color"])
                m["_tint_node"] = mix.name
                continue
        nt.links.new(vc.outputs["Color"], mix.inputs[7])
        nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
        m["_tint_node"] = mix.name


def set_tint(ob, slot, hexcol):
    for m in ob.data.materials:
        if m.get("rc_slot") == slot and "_tint_node" in m:
            node = m.node_tree.nodes[m["_tint_node"]]
            if not node.inputs[6].links:
                node.inputs[6].default_value = (*srgb_to_lin(hex_rgb(hexcol)), 1)


def look_at(obj, target):
    d = Vector(target) - obj.location
    obj.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()


def render_thumbs(ob, it, outdir):
    """3/4 studio renders, one per colourway, with a shadow catcher."""
    s = bpy.context.scene
    s.cycles.samples = 12          # the denoiser cleans small renders well; 3 per item adds up
    s.render.resolution_x, s.render.resolution_y = THUMB_W, THUMB_H
    bb = np.array([ob.matrix_world @ Vector(c) for c in ob.bound_box])
    mn, mx = bb.min(0), bb.max(0)
    ctr = (mn + mx) / 2
    size = float(np.linalg.norm(mx - mn))
    view = np.array([0.75, -1.0, 0.55])
    view /= np.linalg.norm(view)
    cd = bpy.data.cameras.new("tcam")
    cd.type = "ORTHO"
    cam = bpy.data.objects.new("tcam", cd)
    s.collection.objects.link(cam)
    cam.location = Vector(ctr + view * size * 3)
    look_at(cam, ctr)
    bpy.context.view_layer.update()   # matrix_world is stale until the depsgraph updates
    # fit: project the bbox into camera space
    inv = cam.matrix_world.inverted()
    pts = np.array([inv @ Vector(c) for c in bb])
    ex = pts[:, 0].max() - pts[:, 0].min()
    ey = pts[:, 1].max() - pts[:, 1].min()
    cd.ortho_scale = max(ex, ey * THUMB_W / THUMB_H) * 1.12
    cd.shift_x = ((pts[:, 0].max() + pts[:, 0].min()) / 2) / cd.ortho_scale
    cd.shift_y = ((pts[:, 1].max() + pts[:, 1].min()) / 2) / cd.ortho_scale
    s.camera = cam
    rig = []
    for name, dirv, energy, colr, sz in (("key", (1.0, -0.6, 1.1), 260, (1, 0.95, 0.88), 1.0),
                                         ("fill", (-1.0, -0.8, 0.5), 90, (0.88, 0.92, 1), 1.4),
                                         ("rim", (-0.2, 1.0, 1.2), 180, (1, 1, 1), 0.8)):
        ld = bpy.data.lights.new(name, "AREA")
        ld.size = size * sz
        ld.energy = energy * (size / 2) ** 2
        ld.color = colr
        lo = bpy.data.objects.new(name, ld)
        s.collection.objects.link(lo)
        dv = np.array(dirv) / np.linalg.norm(dirv)
        lo.location = Vector(ctr + dv * size * 2.2)
        look_at(lo, ctr)
        rig.append(lo)
    if it["mount"] in ("floor", "surface", "opening"):
        bpy.ops.mesh.primitive_plane_add(size=size * 6, location=(ctr[0], ctr[1], 0))
        catcher = bpy.context.active_object
        catcher.is_shadow_catcher = True
        rig.append(catcher)
    paths = []
    for k, colour in enumerate(it["colourways"]):
        set_tint(ob, "main", colour)
        p = os.path.join(outdir, f'{it["id"]}_{k}.png')
        s.render.filepath = p
        bpy.ops.render.render(write_still=True)
        paths.append(p)
    set_tint(ob, "main", it["main"])
    for o in rig + [cam]:
        bpy.data.objects.remove(o, do_unlink=True)
    return paths


def render_symbol(ob, it, outdir):
    """Orthographic top view mapped exactly onto the w x d footprint (back at the top)."""
    s = bpy.context.scene
    s.cycles.samples = 16
    w, d = it["w"], it["d"]
    s.render.resolution_x = max(8, int(round(w * SYMBOL_PPM)))
    s.render.resolution_y = max(8, int(round(d * SYMBOL_PPM)))
    cd = bpy.data.cameras.new("scam")
    cd.type = "ORTHO"
    cd.ortho_scale = max(w, d)
    cam = bpy.data.objects.new("scam", cd)
    s.collection.objects.link(cam)
    top = max(c[2] for c in ob.bound_box)
    cam.location = (0, 0, top + 5)
    cam.rotation_euler = (0, 0, 0)
    s.camera = cam
    ld = bpy.data.lights.new("top", "SUN")
    ld.energy = 3.0
    ld.angle = math.radians(30)
    lo = bpy.data.objects.new("top", ld)
    s.collection.objects.link(lo)
    lo.rotation_euler = (math.radians(20), math.radians(-15), 0)
    p = os.path.join(outdir, f'{it["id"]}.png')
    s.render.filepath = p
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam, do_unlink=True)
    bpy.data.objects.remove(lo, do_unlink=True)
    return p


def measure(ob):
    """Bounding box in three.js coordinates (what the GLB will contain)."""
    me = ob.data
    co = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get("co", co)
    v = co.reshape(-1, 3)
    three = np.c_[v[:, 0], v[:, 2], -v[:, 1]]
    return three.min(0).round(4).tolist(), three.max(0).round(4).tolist()


def process(it, parts_json, args):
    detail = 2
    for attempt in range(3):   # detail 2 -> 1 -> 0 until under the triangle budget
        P = build_parts(it, parts_json, detail)
        tris = tri_count(P)
        if tris <= TRI_BUDGET or detail == 0:
            break
        detail -= 1
    stats = fit(P, it)
    fresh_scene()
    ob, nverts = build_object(it, P)
    if not args.no_ao:
        bake_ao(ob, it)
    glb = os.path.join(MODELS, it["category"], f'{it["id"]}.glb')
    export_glb(ob, glb)
    mn, mx = measure(ob)
    rec = {"id": it["id"], "category": it["category"], "mount": it["mount"], "tris": tris, "verts": nverts,
           "detail": detail, "bbox": [mn, mx], "fit_scale": stats["scale"],
           "materials": [m.name for m in ob.data.materials],
           "textures": sorted({m.get("rc_tex") for m in ob.data.materials if m.get("rc_tex")})}
    if not args.no_renders:
        add_render_textures(ob)
        render_thumbs(ob, it, os.path.join(OUT, "thumbs"))
        render_symbol(ob, it, os.path.join(OUT, "symbols"))
    return rec


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser()
    ap.add_argument("--category", nargs="*")
    ap.add_argument("--id", nargs="*")
    ap.add_argument("--phase", type=int, choices=[0, 1, 4])
    ap.add_argument("--shard", default="0/1")
    ap.add_argument("--no-renders", action="store_true")
    ap.add_argument("--no-ao", action="store_true")
    ap.add_argument("--verify-only", action="store_true")
    ap.add_argument("--resume", action="store_true", help="skip items that already have a manifest record")
    args = ap.parse_args(argv)

    items = json.load(open(os.path.join(HERE, "items.json")))["items"]
    if args.verify_only:
        os.execvp("node", ["node", os.path.join(HERE, "optimize.mjs"), "--audit-only"])
    parts_json = json.load(open(os.path.join(HERE, "parts.json")))
    sel = [it for it in items
           if (not args.category or it["category"] in args.category)
           and (not args.id or it["id"] in args.id)
           and (args.phase is None or PHASES[args.phase](it))]
    if args.resume:
        done = {f[:-5] for f in os.listdir(os.path.join(OUT, "manifest"))} if os.path.isdir(os.path.join(OUT, "manifest")) else set()
        sel = [it for it in sel if it["id"] not in done]
    k, n = map(int, args.shard.split("/"))
    sel = [it for i, it in enumerate(sel) if i % n == k]
    for d in ("thumbs", "symbols", "manifest"):
        os.makedirs(os.path.join(OUT, d), exist_ok=True)
    for i, it in enumerate(sel):
        try:
            rec = process(it, parts_json, args)
            json.dump(rec, open(os.path.join(OUT, "manifest", f'{it["id"]}.json'), "w"))
            print(f'[{i + 1}/{len(sel)}] {it["id"]} tris={rec["tris"]} scale={rec["fit_scale"]}', flush=True)
        except Exception as e:
            import traceback
            traceback.print_exc()
            print(f'[FAIL] {it["id"]}: {e}', flush=True)


if __name__ == "__main__":
    main()
