"""
Marketing renders and the desktop app icon, composed from the generated models.

    python3 scripts/furniture/render_marketing.py [--samples 96]

Builds two staged rooms out of the actual library GLBs (the uncompressed copies
in scripts/furniture/out/raw/), dresses them with the shared textures and the
Pro floor/wall finishes, and renders them with Cycles:

  docs/marketing/hero-living.png      1600 x 1000
  docs/marketing/store-bedroom.png    1200 x 1200
  assets/icon-cycles.png              512 x 512 (make-icon.cjs turns it into assets/icon.png)
"""
import argparse
import json
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
RAW = os.path.join(HERE, "out", "raw")
TEX = os.path.join(ROOT, "public", "textures")
ENV = os.path.join(ROOT, "public", "env", "studio.webp")
DOCS = os.path.join(ROOT, "docs", "marketing")
ITEMS = {i["id"]: i for i in json.load(open(os.path.join(HERE, "items.json")))["items"]}


def lin(h):
    h = h.lstrip("#")
    c = np.array([int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)])
    return tuple(np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)) + (1,)


def scene(samples, w, h):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = "CYCLES"
    s.cycles.device = "CPU"
    s.cycles.samples = samples
    s.cycles.use_denoising = True
    s.render.resolution_x, s.render.resolution_y = w, h
    s.view_settings.view_transform = "AgX"
    s.view_settings.look = "AgX - Base Contrast" if "AgX - Base Contrast" in [l.identifier for l in s.view_settings.bl_rna.properties["look"].enum_items] else "None"
    world = bpy.data.worlds.new("w")
    s.world = world
    world.use_nodes = True
    nt = world.node_tree
    env = nt.nodes.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(ENV)
    nt.links.new(env.outputs["Color"], nt.nodes["Background"].inputs["Color"])
    nt.nodes["Background"].inputs["Strength"].default_value = 0.9
    return s


def textured(name, color_tex=None, tint=None, repeat=1.0, rough=0.8):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = rough
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (repeat, repeat, repeat)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])
    if color_tex:
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = bpy.data.images.load(os.path.join(TEX, f"{color_tex}.webp"))
        nt.links.new(mp.outputs[0], t.inputs["Vector"])
        nt.links.new(t.outputs["Color"], bsdf.inputs["Base Color"])
        n = nt.nodes.new("ShaderNodeTexImage")
        n.image = bpy.data.images.load(os.path.join(TEX, f"{color_tex}_n.webp"))
        n.image.colorspace_settings.name = "Non-Color"
        nt.links.new(mp.outputs[0], n.inputs["Vector"])
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = 0.6
        nt.links.new(n.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    elif tint:
        bsdf.inputs["Base Color"].default_value = lin(tint)
    return m


def plane(name, size, loc, rot, mat, uv_scale):
    bpy.ops.mesh.primitive_plane_add(size=1, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.name = name
    o.scale = (size[0], size[1], 1)
    bpy.ops.object.transform_apply(scale=True)
    for loop in o.data.uv_layers.active.data:
        loop.uv = (loop.uv[0] * size[0] / uv_scale, loop.uv[1] * size[1] / uv_scale)
    o.data.materials.append(mat)
    return o


def room(floor_tex, wall_tex, wall_tint):
    floor = textured("floor", floor_tex, rough=0.6)
    wall = textured("wall", wall_tex, tint=wall_tint, rough=0.95)
    plane("floor", (8, 7), (0, 0.5, 0), (0, 0, 0), floor, 2.0)
    plane("back", (8, 5), (0, 2.6, 2.5), (math.pi / 2, 0, 0), wall, 2.0 if wall_tex != "wall_brick" else 1.2)
    plane("left", (7, 5), (-3.2, 0.5, 2.5), (math.pi / 2, 0, math.pi / 2), wall, 2.0)


def place(item_id, x, y, rot_deg=0.0, z=None, colour=0):
    """Import an item GLB and dress its materials like the app does."""
    it = ITEMS[item_id]
    path = os.path.join(RAW, it["category"], f"{item_id}.glb")
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    new = [o for o in bpy.data.objects if o not in before]
    root = new[0]
    while root.parent:
        root = root.parent
    if z is None:
        z = it["h"] if it["mount"] == "wall" else 0.0
    root.location = (x, y, z)
    root.rotation_mode = "XYZ"
    root.rotation_euler = (math.pi / 2 if root.rotation_euler[0] else 0, 0, math.radians(rot_deg))
    for o in new:
        if o.type != "MESH":
            continue
        for slot in o.material_slots:
            m = slot.material
            if not m:
                continue
            nt = m.node_tree
            bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if not bsdf:
                continue
            name = m.name.split(".")[0]
            if name == "main":
                bsdf.inputs["Base Color"].default_value = lin(it["colourways"][colour])
            # AO vertex colours x tint x shared surface texture
            base = bsdf.inputs["Base Color"].default_value[:]
            vc = nt.nodes.new("ShaderNodeVertexColor")
            mix = nt.nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = 1
            mix.inputs[6].default_value = base
            nt.links.new(vc.outputs["Color"], mix.inputs[7])
            out = mix.outputs[2]
            tex = m.get("rc_tex")
            if tex and not bsdf.inputs["Base Color"].links:
                ti = nt.nodes.new("ShaderNodeTexImage")
                ti.image = bpy.data.images.load(os.path.join(TEX, f"{tex}.webp"), check_existing=True)
                ti.image.colorspace_settings.name = "Non-Color"
                mix2 = nt.nodes.new("ShaderNodeMix")
                mix2.data_type = "RGBA"
                mix2.blend_type = "MULTIPLY"
                mix2.inputs["Factor"].default_value = 1
                nt.links.new(out, mix2.inputs[6])
                nt.links.new(ti.outputs["Color"], mix2.inputs[7])
                out = mix2.outputs[2]
            if not bsdf.inputs["Base Color"].links:
                nt.links.new(out, bsdf.inputs["Base Color"])
    return root


def camera(loc, target, lens=30):
    cd = bpy.data.cameras.new("cam")
    cd.lens = lens
    cam = bpy.data.objects.new("cam", cd)
    bpy.context.scene.collection.objects.link(cam)
    cam.location = loc
    cam.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = cam
    return cam


def sun(rot, energy=3.0, color=(1, 0.95, 0.88)):
    ld = bpy.data.lights.new("sun", "SUN")
    ld.energy = energy
    ld.angle = math.radians(4)
    ld.color = color
    o = bpy.data.objects.new("sun", ld)
    bpy.context.scene.collection.objects.link(o)
    o.rotation_euler = rot


def area(loc, target, size, energy, color=(1, 1, 1)):
    ld = bpy.data.lights.new("area", "AREA")
    ld.size = size
    ld.energy = energy
    ld.color = color
    o = bpy.data.objects.new("area", ld)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()


def render(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    print("[render]", os.path.relpath(path, ROOT), flush=True)


def hero(samples):
    scene(samples, 1600, 1000)
    room("floor_oak", "wall_plaster", None)
    place("textiles-0", 0.1, 0.55)
    place("seating-0", 0.1, 2.05)
    place("tables-0", 0.1, 0.65)
    place("seating-1", -1.85, 0.55, rot_deg=-70)
    place("floorplants-0", 2.0, 2.15)
    place("tables-1", 1.55, 2.15)
    place("floorlamp-0", -1.6, 2.15)
    place("walldecor-0", 0.1, 2.58)
    place("storage-0", -2.85, 1.9, rot_deg=90)
    sun((math.radians(55), 0, math.radians(-35)), 3.5)
    area((3.5, -2.5, 3.2), (0, 1.2, 0.6), 4, 900, (1, 0.97, 0.92))
    camera((2.7, -3.4, 1.45), (-0.2, 1.2, 0.75), 28)
    render(os.path.join(DOCS, "hero-living.png"))


def bedroom(samples):
    scene(samples, 1200, 1200)
    room("floor_concrete", "wall_brick", None)
    place("beds-2", 0.0, 1.45)
    place("textiles-3", 0.0, -0.05)
    place("storage-1", -1.2, 2.25)
    place("storage-1", 1.2, 2.25)
    place("floorlamp-1", -1.2, 2.25, z=ITEMS["storage-1"]["h"])
    place("tableplants-0", 1.2, 2.25, z=ITEMS["storage-1"]["h"])
    place("floorplants-3", 2.2, 2.1)
    sun((math.radians(50), 0, math.radians(30)), 3.0)
    area((-3, -2.5, 3), (0, 1.4, 0.5), 4, 700, (0.95, 0.97, 1))
    camera((2.0, -2.15, 1.7), (-0.1, 1.2, 0.55), 30)
    render(os.path.join(DOCS, "store-bedroom.png"))


def icon(samples):
    """An armchair beside a glowing lamp on a soft tile, framed square."""
    s = scene(samples, 512, 512)
    s.render.film_transparent = True
    s.world.node_tree.nodes["Background"].inputs["Strength"].default_value = 1.1
    bpy.ops.mesh.primitive_plane_add(size=30)
    catcher = bpy.context.active_object
    catcher.is_shadow_catcher = True
    place("seating-1", 0.0, 0.0, rot_deg=-25)
    place("floorlamp-0", 0.62, 0.28)
    area((2, -2.5, 3), (0, 0, 0.4), 3, 500, (1, 0.96, 0.9))
    area((-2.5, -1, 2), (0, 0, 0.4), 3, 220, (0.9, 0.94, 1))
    cam = camera((2.3, -2.7, 1.6), (0.25, 0.1, 0.62), 50)
    render(os.path.join(ROOT, "assets", "icon-cycles-raw.png"))
    # compose onto the RoomCraft blue rounded tile
    from PIL import Image, ImageDraw
    art = Image.open(os.path.join(ROOT, "assets", "icon-cycles-raw.png")).convert("RGBA")
    S = 512
    tile = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    grad = Image.new("RGBA", (1, S))
    for y in range(S):
        t = y / (S - 1)
        grad.putpixel((0, y), (int(232 - 30 * t), int(238 - 24 * t), 255, 255))
    grad = grad.resize((S, S))
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle((8, 8, S - 9, S - 9), radius=110, fill=255)
    tile.paste(grad, (0, 0), mask)
    bbox = art.getchannel("A").point(lambda v: 255 if v > 60 else 0).getbbox()   # ignore the faint shadow
    art = art.crop(bbox)
    k = min(400 / art.width, 400 / art.height)
    art = art.resize((int(art.width * k), int(art.height * k)), Image.LANCZOS)
    tile.alpha_composite(art, ((S - art.width) // 2, (S - art.height) // 2 + 16))
    tile.save(os.path.join(ROOT, "assets", "icon-cycles.png"))
    os.remove(os.path.join(ROOT, "assets", "icon-cycles-raw.png"))
    print("[render] assets/icon-cycles.png", flush=True)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser()
    ap.add_argument("--samples", type=int, default=96)
    ap.add_argument("--only", nargs="*")
    a = ap.parse_args(argv)
    for name, fn in (("hero", hero), ("bedroom", bedroom), ("icon", icon)):
        if not a.only or name in a.only:
            fn(a.samples)


if __name__ == "__main__":
    main()
