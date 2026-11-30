"""
RoomCraft shared textures, baked from Blender procedural node setups.

    python3 scripts/furniture/textures.py

Writes to public/textures/:
  {name}.webp      greyscale surface detail (multiplied by the runtime tint)
  {name}_n.webp    tangent-space normal map
  contact.webp     soft contact-shadow decal used under floor pieces
  floor_*.webp / wall_*.webp   colour finishes for the 3D room (Pro)
and public/env/studio.webp, an equirectangular studio environment.

Every pattern is baked from a node tree, then made seamless by blending it
with a half-offset copy of itself, so it tiles with no visible edge.
"""
import math
import os
import sys
import tempfile

import bpy
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TEX = os.path.join(ROOT, "public", "textures")
ENV = os.path.join(ROOT, "public", "env")
SIZE = 512


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = "CYCLES"
    s.cycles.device = "CPU"
    s.cycles.samples = 1
    return s


def node_plane(build):
    """Plane with a material whose emission is the pattern built by `build`."""
    bpy.ops.mesh.primitive_plane_add(size=2)
    ob = bpy.context.active_object
    m = bpy.data.materials.new("pat")
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(emit.outputs[0], out.inputs[0])
    tc = nt.nodes.new("ShaderNodeTexCoord")
    value = build(nt, tc.outputs["UV"])
    nt.links.new(value, emit.inputs["Color"])
    img = bpy.data.images.new("bake", SIZE, SIZE, float_buffer=True)
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    nt.nodes.active = tex
    ob.data.materials.append(m)
    return ob, img


def bake(build):
    s = reset()
    ob, img = node_plane(build)
    s.render.bake.margin = 0
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.bake(type="EMIT")
    a = np.array(img.pixels[:], dtype=np.float32).reshape(SIZE, SIZE, 4)[::-1, :, :3]
    return a


def seamless(a):
    """Blend with a half-offset copy using a weight that is 0 at the edges."""
    h, w = a.shape[:2]
    y = np.abs(np.linspace(-1, 1, h))[:, None]
    x = np.abs(np.linspace(-1, 1, w))[None, :]
    wgt = ((1 - y) * (1 - x)) ** 0.8
    wgt = wgt[..., None] if a.ndim == 3 else wgt
    rolled = np.roll(np.roll(a, h // 2, 0), w // 2, 1)
    return a * wgt + rolled * (1 - wgt)


def normal_map(height, strength):
    gx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * strength
    gy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * strength
    n = np.dstack([-gx, gy, np.ones_like(height)])
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    return ((n * 0.5 + 0.5) * 255).astype(np.uint8)


# ---- node helpers ---------------------------------------------------------

def mapping(nt, vec, scale):
    m = nt.nodes.new("ShaderNodeMapping")
    m.inputs["Scale"].default_value = scale
    nt.links.new(vec, m.inputs["Vector"])
    return m.outputs[0]


def noise(nt, vec, scale, detail=4, rough=0.55, dist=0.0):
    n = nt.nodes.new("ShaderNodeTexNoise")
    n.inputs["Scale"].default_value = scale
    n.inputs["Detail"].default_value = detail
    n.inputs["Roughness"].default_value = rough
    n.inputs["Distortion"].default_value = dist
    nt.links.new(vec, n.inputs["Vector"])
    return n.outputs["Fac"]


def wave(nt, vec, scale, kind="BANDS", direction="X", profile="SIN", dist=0.0, detail=2.0):
    n = nt.nodes.new("ShaderNodeTexWave")
    n.wave_type = kind
    if kind == "BANDS":
        n.bands_direction = direction
    else:
        n.rings_direction = "SPHERICAL"
    n.wave_profile = profile
    n.inputs["Scale"].default_value = scale
    n.inputs["Distortion"].default_value = dist
    n.inputs["Detail"].default_value = detail
    nt.links.new(vec, n.inputs["Vector"])
    return n.outputs["Fac"]


def voronoi(nt, vec, scale, feature="F1", out="Distance"):
    n = nt.nodes.new("ShaderNodeTexVoronoi")
    n.feature = feature
    n.inputs["Scale"].default_value = scale
    nt.links.new(vec, n.inputs["Vector"])
    return n.outputs[out]


def brick(nt, vec, scale, c1, c2, mortar, mortar_size, row_h=0.25, brick_w=0.5, offset=0.5, smooth=0.1):
    n = nt.nodes.new("ShaderNodeTexBrick")
    n.offset = offset
    n.inputs["Scale"].default_value = scale
    n.inputs["Color1"].default_value = (*c1, 1)
    n.inputs["Color2"].default_value = (*c2, 1)
    n.inputs["Mortar"].default_value = (*mortar, 1)
    n.inputs["Mortar Size"].default_value = mortar_size
    n.inputs["Mortar Smooth"].default_value = smooth
    n.inputs["Row Height"].default_value = row_h
    n.inputs["Brick Width"].default_value = brick_w
    nt.links.new(vec, n.inputs["Vector"])
    return n.outputs["Color"], n.outputs["Fac"]


def math_node(nt, op, a, b=None, val=None):
    n = nt.nodes.new("ShaderNodeMath")
    n.operation = op
    if isinstance(a, float):
        n.inputs[0].default_value = a
    else:
        nt.links.new(a, n.inputs[0])
    if b is not None:
        if isinstance(b, float):
            n.inputs[1].default_value = b
        else:
            nt.links.new(b, n.inputs[1])
    return n.outputs[0]


def mix_rgb(nt, fac, c1, c2, blend="MIX"):
    n = nt.nodes.new("ShaderNodeMix")
    n.data_type = "RGBA"
    n.blend_type = blend
    if isinstance(fac, float):
        n.inputs["Factor"].default_value = fac
    else:
        nt.links.new(fac, n.inputs["Factor"])
    for i, c in ((6, c1), (7, c2)):
        if isinstance(c, tuple):
            n.inputs[i].default_value = (*c, 1)
        else:
            nt.links.new(c, n.inputs[i])
    return n.outputs[2]


# ---- surface detail patterns (greyscale height) -------------------------------

def p_oak(nt, uv):
    # long fine grain lines: noise stretched along the board plus soft growth bands
    streaks = noise(nt, mapping(nt, uv, (1, 14, 1)), 9, 6, 0.6)
    bands = wave(nt, mapping(nt, uv, (1, 3, 1)), 2.0, "BANDS", "X", "SIN", dist=1.5, detail=2)
    return math_node(nt, "ADD", math_node(nt, "MULTIPLY", streaks, 0.7), math_node(nt, "MULTIPLY", bands, 0.3))


def p_walnut(nt, uv):
    streaks = noise(nt, mapping(nt, uv, (1, 10, 1)), 7, 8, 0.65, dist=0.6)
    figure = wave(nt, mapping(nt, uv, (1, 2.5, 1)), 1.6, "BANDS", "X", "SIN", dist=3.0, detail=3)
    return math_node(nt, "ADD", math_node(nt, "MULTIPLY", streaks, 0.6), math_node(nt, "MULTIPLY", figure, 0.4))


def p_linen(nt, uv):
    a = wave(nt, uv, 60, "BANDS", "X", "SIN")
    b = wave(nt, uv, 60, "BANDS", "Y", "SIN")
    weave = math_node(nt, "MULTIPLY", math_node(nt, "ADD", a, b), 0.5)
    return math_node(nt, "ADD", math_node(nt, "MULTIPLY", weave, 0.7), math_node(nt, "MULTIPLY", noise(nt, uv, 40, 6), 0.3))


def p_boucle(nt, uv):
    loops = voronoi(nt, uv, 38, "SMOOTH_F1")
    return math_node(nt, "ADD", loops, math_node(nt, "MULTIPLY", noise(nt, uv, 90, 6), 0.4))


def p_leather(nt, uv):
    crack = voronoi(nt, uv, 26, "DISTANCE_TO_EDGE")
    soft = math_node(nt, "POWER", crack, 0.35)
    return math_node(nt, "ADD", soft, math_node(nt, "MULTIPLY", noise(nt, uv, 60, 5), 0.2))


def p_velvet(nt, uv):
    v = mapping(nt, uv, (1, 5, 1))
    return math_node(nt, "ADD", noise(nt, v, 6, 3, 0.4), math_node(nt, "MULTIPLY", noise(nt, uv, 120, 2), 0.15))


def p_marble(nt, uv):
    n = noise(nt, uv, 3, 8, 0.6, dist=1.5)
    veins = math_node(nt, "ABSOLUTE", math_node(nt, "SINE", math_node(nt, "MULTIPLY", n, 22.0)))
    return math_node(nt, "POWER", veins, 0.25)


def p_brushed(nt, uv):
    v = mapping(nt, uv, (1, 90, 1))
    return noise(nt, v, 6, 8, 0.7)


def p_rattan(nt, uv):
    a = wave(nt, mapping(nt, uv, (1, 1, 1)), 24, "BANDS", "X", "TRI")
    b = wave(nt, uv, 24, "BANDS", "Y", "TRI")
    chk = nt.nodes.new("ShaderNodeTexChecker")
    chk.inputs["Scale"].default_value = 12
    chk.inputs["Color1"].default_value = (1, 1, 1, 1)
    chk.inputs["Color2"].default_value = (0, 0, 0, 1)
    nt.links.new(uv, chk.inputs["Vector"])
    sel = mix_rgb(nt, chk.outputs["Fac"], a, b)
    bw = nt.nodes.new("ShaderNodeRGBToBW")
    nt.links.new(sel, bw.inputs[0])
    return bw.outputs[0]


def p_ceramic(nt, uv):
    speck = math_node(nt, "LESS_THAN", voronoi(nt, uv, 80, "F1"), 0.06)
    return math_node(nt, "SUBTRACT", math_node(nt, "ADD", 0.7, math_node(nt, "MULTIPLY", noise(nt, uv, 8, 3), 0.25)), math_node(nt, "MULTIPLY", speck, 0.25))


def p_painted(nt, uv):
    return math_node(nt, "ADD", 0.6, math_node(nt, "MULTIPLY", noise(nt, uv, 70, 4, 0.5), 0.35))


def p_knit(nt, uv):
    v = mapping(nt, uv, (1, 2, 1))
    a = wave(nt, v, 30, "BANDS", "X", "SAW")
    b = wave(nt, uv, 30, "BANDS", "Y", "SIN")
    return math_node(nt, "MULTIPLY", math_node(nt, "ADD", a, b), 0.5)


SURFACES = {
    # name: (pattern, albedo range low, normal strength)
    "oak": (p_oak, 0.72, 2.0), "walnut": (p_walnut, 0.62, 2.5), "linen": (p_linen, 0.78, 3.0),
    "boucle": (p_boucle, 0.7, 5.0), "leather": (p_leather, 0.74, 4.0), "velvet": (p_velvet, 0.8, 1.5),
    "marble": (p_marble, 0.7, 1.0), "brushed_metal": (p_brushed, 0.82, 1.5), "rattan": (p_rattan, 0.6, 6.0),
    "ceramic": (p_ceramic, 0.84, 1.0), "painted": (p_painted, 0.9, 1.0), "knit": (p_knit, 0.72, 5.0),
}


def save_surface(name, height, low, strength):
    h = height.mean(axis=2)
    h = (h - h.min()) / max(1e-6, h.max() - h.min())
    h = seamless(h)
    h = (h - h.min()) / max(1e-6, h.max() - h.min())
    albedo = (low + (1 - low) * h)
    Image.fromarray((albedo * 255).astype(np.uint8), "L").save(os.path.join(TEX, f"{name}.webp"), quality=72, method=6)
    nm = Image.fromarray(normal_map(h, strength * SIZE / 512 * 4)).resize((256, 256), Image.LANCZOS)
    nm.save(os.path.join(TEX, f"{name}_n.webp"), quality=55, method=6)


def contact_shadow():
    s = 256
    y, x = np.mgrid[-1:1:s * 1j, -1:1:s * 1j]
    # rounded-rectangle falloff so it suits long sofas as well as round tables
    d = np.sqrt(np.maximum(np.abs(x) - 0.45, 0) ** 2 + np.maximum(np.abs(y) - 0.45, 0) ** 2) / 0.55
    a = np.clip(1 - d, 0, 1) ** 2.2 * 0.55
    rgba = np.zeros((s, s, 4), np.uint8)
    rgba[..., 3] = (a * 255).astype(np.uint8)
    Image.fromarray(rgba, "RGBA").save(os.path.join(TEX, "contact.webp"), quality=80, method=6)


# ---- colour finishes for the room (Pro) ------------------------------------------

def f_oak_planks(nt, uv):
    col, fac = brick(nt, uv, 1.0, (0.55, 0.36, 0.2), (0.64, 0.44, 0.26), (0.22, 0.14, 0.08), 0.004,
                     row_h=0.125, brick_w=0.5, offset=0.37, smooth=0.0)
    grain = noise(nt, mapping(nt, uv, (12, 1, 1)), 10, 6, 0.6)
    g = mix_rgb(nt, 0.25, col, grain, "MULTIPLY")
    return mix_rgb(nt, math_node(nt, "MULTIPLY", noise(nt, uv, 30, 4), 0.25), g, (0.35, 0.22, 0.12))


def f_tile(nt, uv):
    col, fac = brick(nt, uv, 3.0, (0.9, 0.89, 0.86), (0.86, 0.85, 0.82), (0.62, 0.6, 0.57), 0.02,
                     row_h=0.333, brick_w=0.333, offset=0.0, smooth=0.05)
    return mix_rgb(nt, math_node(nt, "MULTIPLY", noise(nt, uv, 20, 3), 0.12), col, (0.75, 0.74, 0.7))


def f_concrete(nt, uv):
    n = math_node(nt, "POWER", noise(nt, uv, 5, 10, 0.7), 2.0)
    base = mix_rgb(nt, n, (0.42, 0.42, 0.4), (0.78, 0.78, 0.75))
    speck = math_node(nt, "LESS_THAN", voronoi(nt, uv, 60, "F1"), 0.05)
    return mix_rgb(nt, math_node(nt, "MULTIPLY", speck, 0.4), base, (0.4, 0.4, 0.38))


def f_plaster(nt, uv):
    n = math_node(nt, "POWER", noise(nt, uv, 3, 10, 0.68), 1.6)
    return mix_rgb(nt, n, (0.72, 0.68, 0.62), (0.97, 0.95, 0.91))


def f_brick(nt, uv):
    col, fac = brick(nt, uv, 5.0, (0.6, 0.3, 0.22), (0.68, 0.38, 0.27), (0.82, 0.8, 0.76), 0.018,
                     row_h=0.25, brick_w=0.5, offset=0.5, smooth=0.1)
    return mix_rgb(nt, math_node(nt, "MULTIPLY", noise(nt, uv, 25, 4), 0.3), col, (0.4, 0.2, 0.15))


FINISHES = {"floor_oak": f_oak_planks, "floor_tile": f_tile, "floor_concrete": f_concrete,
            "wall_plaster": f_plaster, "wall_brick": f_brick}


def save_finish(name, rgb):
    # baked emission is linear; convert to sRGB for an ordinary colour texture
    c = np.clip(rgb, 0, 1)
    srgb = np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)
    t = seamless(srgb)
    Image.fromarray((t * 255).astype(np.uint8), "RGB").save(os.path.join(TEX, f"{name}.webp"), quality=78, method=6)
    h = t.mean(axis=2)
    Image.fromarray(normal_map(h, 4.0)).resize((256, 256), Image.LANCZOS).save(os.path.join(TEX, f"{name}_n.webp"), quality=55, method=6)


def studio_env():
    """Equirectangular render of a soft studio: warm key, cool fill, bright top softbox."""
    s = reset()
    s.cycles.samples = 64
    s.render.resolution_x, s.render.resolution_y = 1024, 512
    s.render.film_transparent = False
    w = bpy.data.worlds.new("w")
    s.world = w
    w.use_nodes = True
    w.node_tree.nodes["Background"].inputs["Color"].default_value = (0.82, 0.84, 0.88, 1)
    w.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.6
    for name, loc, size, col, power in (("top", (0, 0, 6), 6, (1, 1, 1), 2500),
                                        ("key", (5, -4, 3), 3, (1, 0.93, 0.85), 1600),
                                        ("fill", (-5, -3, 2), 4, (0.85, 0.9, 1), 700),
                                        ("rim", (0, 6, 3), 3, (1, 1, 1), 900)):
        ld = bpy.data.lights.new(name, "AREA")
        ld.shape = "RECTANGLE"
        ld.size, ld.size_y, ld.energy, ld.color = size, size * 0.6, power, col
        o = bpy.data.objects.new(name, ld)
        s.collection.objects.link(o)
        o.location = loc
        o.rotation_euler = (-__import__("mathutils").Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        # make the softboxes visible in the reflection map
        bpy.ops.mesh.primitive_plane_add(size=1, location=loc)
        p = bpy.context.active_object
        p.scale = (size, size * 0.6, 1)
        p.rotation_euler = o.rotation_euler
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        bsdf = m.node_tree.nodes["Principled BSDF"]
        bsdf.inputs["Emission Color"].default_value = (*col, 1)
        bsdf.inputs["Emission Strength"].default_value = 6
        p.data.materials.append(m)
    bpy.ops.mesh.primitive_plane_add(size=60, location=(0, 0, -1))
    fl = bpy.context.active_object
    fm = bpy.data.materials.new("floor")
    fm.use_nodes = True
    fm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.55, 0.52, 0.48, 1)
    fl.data.materials.append(fm)
    cd = bpy.data.cameras.new("cam")
    cd.type = "PANO"
    cd.panorama_type = "EQUIRECTANGULAR"
    cam = bpy.data.objects.new("cam", cd)
    s.collection.objects.link(cam)
    cam.location = (0, 0, 1)
    cam.rotation_euler = (math.radians(90), 0, 0)
    s.camera = cam
    s.view_settings.view_transform = "Standard"
    tmp = os.path.join(tempfile.gettempdir(), "studio_env.png")
    s.render.filepath = tmp
    bpy.ops.render.render(write_still=True)
    os.makedirs(ENV, exist_ok=True)
    Image.open(tmp).convert("RGB").save(os.path.join(ENV, "studio.webp"), quality=80, method=6)


def main():
    os.makedirs(TEX, exist_ok=True)
    only = sys.argv[1:]
    for name, (fn, low, strength) in SURFACES.items():
        if only and name not in only:
            continue
        save_surface(name, bake(fn), low, strength)
        print("[tex]", name, flush=True)
    contact_shadow()
    for name, fn in FINISHES.items():
        if only and name not in only:
            continue
        save_finish(name, bake(fn))
        print("[finish]", name, flush=True)
    if not only or "env" in only:
        studio_env()
        print("[env] studio", flush=True)
    files = sorted(os.listdir(TEX))
    total = sum(os.path.getsize(os.path.join(TEX, f)) for f in files)
    print(f"[total] {len(files)} textures, {total / 1024:.0f} KB")


if __name__ == "__main__":
    main()
