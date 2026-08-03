"""
Generate rose.blend -- a hybrid tea rose, built to satisfy docs/rose-spec.md.

    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
        -P scripts/make_rose_blend.py -- --out rose.blend

This is an AUTHORING tool, not part of the bake. It runs once to produce a
.blend you then open and refine by hand; re-running it discards those edits.

Everything it emits obeys the spec the bake enforces: one object named Rose,
transforms applied, every petal a separate loose part sharing no vertices with
its neighbours, four PLATE_* material slots with exactly one per island, and
exactly two shape keys -- Basis (open) and Furled (bud).

Form notes, since these are the decisions that matter more than the code:

  Phyllotaxis. Petals are placed on the golden angle, which is what stops a
  bloom reading as a clock face. Real roses are not perfectly phyllotactic, so
  a per-petal jitter rides on top.

  Whorl progression. Inner petals are short, narrow, steeply upright and
  tightly cupped, forming the furled cone a hybrid tea is named for. Outward,
  petals lengthen, broaden, lean over and reflex -- the tip rolls back under,
  which is the single strongest cue that this is a flower rather than a
  rosette. Cupping falls off as they open.

  Budget. Broad forms and hard folds, no micro-detail: at ~400 dots across
  through four flat inks, fine surface texture becomes noise, not detail.
"""

import math
import os
import sys

import bpy

GOLDEN_ANGLE = math.pi * (3.0 - math.sqrt(5.0))  # 137.507 degrees

N_SEPALS = 5
LEN_SEGS = 20
WIDTH_SEGS = 14

# Explicit whorls, innermost first. A continuous phyllotactic spiral was tried
# first and printed as an undifferentiated mass: 38 petals at similar radii with
# no layer boundaries, which the dither turns into one lumpy disc. Real rose
# petals sit in discrete whorls, each offset half a step from the one inside it,
# and it is those layer edges that make a bloom legible at 400 dots across.
#
#   count   petals in this whorl
#   length  how far the petal reaches
#   width   half-width at its widest
#   lean    angle from vertical the petal leaves the receptacle at
#   recurve extra angle accumulated by the tip -- the roll-back
#   start   where along the petal the recurve begins (late = only the tip rolls)
#   radius  attachment distance from the axis
#   z       attachment height
#   cup     how deeply it bows across its width
WHORLS = [
    # The furled heart. SMALL and tight -- roughly a third of the bloom's reach.
    # Made too long first, and the inner whorls read as a pink starburst sitting
    # on top of the flower rather than the eye inside it. Broad-but-rolled, not
    # narrow: a furl is petals wrapped into a cone, and narrow petals print as
    # spikes.
    # More petals than feels necessary, and steeper than feels necessary. The
    # heart of a hybrid tea is CLOSED -- you see a spiral of overlapping edges,
    # not individual blades. Too few petals leaning too far out and the centre
    # prints as a splayed star sitting in the middle of the flower.
    dict(count=5, length=0.30, width=0.130, lean=0.07, recurve=0.08, start=0.82, radius=0.014, z=0.21, cup=0.58, roll=0.70),
    dict(count=7, length=0.40, width=0.170, lean=0.20, recurve=0.16, start=0.76, radius=0.045, z=0.16, cup=0.50, roll=0.52),
    dict(count=7, length=0.52, width=0.225, lean=0.50, recurve=0.36, start=0.70, radius=0.090, z=0.09, cup=0.36, roll=0.26),
    dict(count=7, length=0.64, width=0.295, lean=1.08, recurve=0.68, start=0.62, radius=0.140, z=0.03, cup=0.21, roll=0.08),
    # Guard petals: broad, nearly horizontal, tips recurving down and back.
    dict(count=8, length=0.80, width=0.365, lean=1.44, recurve=0.95, start=0.56, radius=0.178, z=-0.01, cup=0.12, roll=0.0),
]
N_PETALS = sum(w["count"] for w in WHORLS)

# Plate slots. Order here is the slot order; the bake matches by name.
PLATES = ["PLATE_ROSE", "PLATE_MADDER", "PLATE_SAGE", "PLATE_BONE"]
SLOT = {name: i for i, name in enumerate(PLATES)}

# Viewport colours so the Blender viewport previews the actual separation.
PLATE_COLORS = {
    "PLATE_ROSE": (0.808, 0.576, 0.518, 1.0),
    "PLATE_MADDER": (0.753, 0.420, 0.357, 1.0),
    "PLATE_SAGE": (0.639, 0.682, 0.584, 1.0),
    "PLATE_BONE": (0.953, 0.941, 0.910, 1.0),
}


def lerp(a, b, t):
    return a + (b - a) * t


def smoothstep(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3.0 - 2.0 * t)


def rand(seed):
    """Deterministic hash noise in [-1, 1]. Same bloom on every machine."""
    x = math.sin(seed * 127.1 + 311.7) * 43758.5453
    return (x - math.floor(x)) * 2.0 - 1.0


def petal_width(s):
    """
    Half-width profile along the petal.

    A narrow claw at the attachment, broadening fast, and -- the part that
    matters -- ending BROAD AND ROUNDED rather than at a point. Tapering to
    zero was tried first and the bloom printed as a pointed star: pointed
    petals read as a dahlia or an aster, and roundness at the tip is most of
    what separates a rose silhouette from either.
    """
    s = max(0.0, min(1.0, s))
    return (0.12 + 0.88 * math.sqrt(s)) * (1.0 - 0.42 * s**8)


def build_petal(params, jitter_seed):
    """
    One petal as a (verts, faces) island in bloom space.

    The centreline is integrated from an angle that grows along the petal's own
    length, so the tip genuinely rolls back rather than ending in a flat tab.
    """
    length = params["length"]
    width = params["width"]
    lean = params["lean"]
    reflex = params["reflex"]
    cup = params["cup"]
    radius = params["radius"]
    base_z = params["base_z"]
    azimuth = params["azimuth"]
    roll = params["roll"]

    # Integrate the centreline in the petal's own YZ plane, y outward, z up.
    centre = []
    frames = []
    y = z = 0.0
    steps = LEN_SEGS
    for i in range(steps + 1):
        s = i / steps
        # Angle from vertical: the lean it leaves the receptacle at, plus the
        # reflex it accumulates along its length.
        angle = lean + reflex * smoothstep((s - params["reflex_start"]) / max(1e-6, 1.0 - params["reflex_start"]))
        centre.append((y, z))
        frames.append(angle)
        if i < steps:
            ds = length / steps
            y += math.sin(angle) * ds
            z += math.cos(angle) * ds

    verts = []
    for i in range(steps + 1):
        s = i / steps
        cy, cz = centre[i]
        angle = frames[i]
        # Surface normal in the YZ plane, perpendicular to the tangent.
        ny, nz = math.cos(angle), -math.sin(angle)
        half = width * petal_width(s)

        for j in range(WIDTH_SEGS + 1):
            t = (j / WIDTH_SEGS) * 2.0 - 1.0  # -1 .. 1 across the width
            x = half * t

            # Cupping: the petal bows across its width into a bowl. Strongest
            # low on the petal and in the inner whorls; a flat ribbon shades
            # like a flat ribbon no matter what the lighting does.
            bow = cup * (1.0 - t * t) * (0.35 + 0.65 * s)

            # Cusped margin. Rose petals fold into discrete points rather than
            # gentle waves, so keep the sign of the sine and sharpen its
            # magnitude -- adjacent lobes fold opposite ways and meet at a
            # point. Confined to the outer margin, where a rose actually cusps.
            cusp_env = smoothstep((s - 0.45) / 0.55) * (abs(t) ** 2)
            sc = math.sin(t * math.pi * 1.5 + jitter_seed)
            cusp = math.copysign(abs(sc) ** 0.45, sc) * params["cusp"] * cusp_env

            off = bow + cusp

            # Twist the cross-section about the petal's own tangent, growing
            # from nothing at the base to full at the tip. This is what a furl
            # IS -- petals wrapped into a cone rather than a bundle of flat
            # blades -- and it also keeps outer petals off a mechanical fan.
            twist = roll * s
            ct, st = math.cos(twist), math.sin(twist)
            x_t = x * ct - off * st
            off_t = x * st + off * ct

            rx = x_t
            py = cy + ny * off_t
            pz = cz + nz * off_t
            ry = py

            # Place it: push out to its attachment radius, then swing to azimuth.
            ay = ry + radius
            az = pz + base_z
            wx = rx * math.cos(azimuth) - ay * math.sin(azimuth)
            wy = rx * math.sin(azimuth) + ay * math.cos(azimuth)
            verts.append((wx, wy, az))

    faces = []
    for i in range(steps):
        for j in range(WIDTH_SEGS):
            a = i * (WIDTH_SEGS + 1) + j
            b = (i + 1) * (WIDTH_SEGS + 1) + j
            faces.append((a, b, b + 1, a + 1))
    return verts, faces


def petal_index_to_whorl(index):
    """(whorl, position within it) for a flat petal index."""
    n = index
    for w, whorl in enumerate(WHORLS):
        if n < whorl["count"]:
            return w, n
        n -= whorl["count"]
    raise IndexError(index)


def petal_params(index, furled):
    """
    One petal's placement, read off its whorl.

    The furled pose is the same petal swung upright and drawn in -- same grid,
    same length, same width, so the two poses correspond vertex for vertex.
    """
    w, k = petal_index_to_whorl(index)
    whorl = WHORLS[w]
    j = rand(index * 3.7)
    j2 = rand(index * 9.1 + 4.0)

    # Even spacing within the whorl, each whorl offset half a step from the one
    # inside it so petals cover the gaps below rather than stacking on them.
    step = 2.0 * math.pi / whorl["count"]
    azimuth = k * step + 0.5 * step * w + GOLDEN_ANGLE * w * 0.35 + j * 0.10

    if furled:
        # A bud: everything swings upright and closes over the eye. Petals may
        # interpenetrate in here; nobody sees the inside of a bud.
        lean = whorl["lean"] * 0.14 + 0.03
        recurve = whorl["recurve"] * 0.08
        radius = whorl["radius"] * 0.45
        base_z = whorl["z"] * 0.55 + 0.06
        cup = min(0.55, whorl["cup"] * 1.25)
    else:
        lean = whorl["lean"] * (1.0 + 0.09 * j)
        recurve = whorl["recurve"] * (1.0 + 0.16 * j2)
        radius = whorl["radius"]
        base_z = whorl["z"]
        cup = whorl["cup"]

    return {
        "length": whorl["length"] * (1.0 + 0.10 * j),
        "width": whorl["width"] * (1.0 + 0.11 * j2),
        "lean": lean,
        "reflex": recurve,
        "reflex_start": whorl["start"],
        "cup": cup,
        "cusp": lerp(0.004, 0.026, w / (len(WHORLS) - 1)),
        "radius": radius,
        "base_z": base_z,
        "azimuth": azimuth,
        # Inner petals are rolled hard about their own axis -- that twist IS the
        # furl. Without it the heart is a bundle of flat blades.
        "roll": whorl["roll"] * (1.0 if not furled else 1.3) + j2 * 0.16,
    }


def sepal_params(index, furled):
    """Sepals: narrow blades below the bloom. Reflexed down and back when open,
    closed up against the bud when furled."""
    a = index * (2.0 * math.pi / N_SEPALS) + 0.4
    j = rand(index * 17.3)
    if furled:
        lean = math.radians(28)
        reflex = math.radians(20)
        base_z = 0.02
    else:
        # Past 90 degrees, so they fall away below the bloom.
        lean = math.radians(118)
        reflex = math.radians(52)
        base_z = -0.03
    return {
        "length": 0.62 * (1.0 + 0.12 * j),
        "width": 0.075 * (1.0 + 0.15 * j),
        "lean": lean,
        "reflex": reflex,
        "reflex_start": 0.35,
        "cup": -0.10,  # sepals cup the other way
        "cusp": 0.004,
        "radius": 0.10,
        "base_z": base_z,
        "azimuth": a,
        "roll": j * 0.12,
    }


def build_receptacle(furled):
    """The hip below the bloom: a small closed-bottom cup, open at its rim."""
    rings = 8
    seg = 20
    verts = []
    top_z = 0.01 if not furled else 0.05
    for i in range(rings + 1):
        u = i / rings
        r = 0.155 * math.sin(u * math.pi * 0.62) ** 0.7
        z = lerp(-0.30, top_z, u**0.85)
        for k in range(seg):
            a = 2.0 * math.pi * k / seg
            verts.append((r * math.cos(a), r * math.sin(a), z))
    faces = []
    for i in range(rings):
        for k in range(seg):
            k2 = (k + 1) % seg
            a = i * seg + k
            b = i * seg + k2
            c = (i + 1) * seg + k2
            d = (i + 1) * seg + k
            faces.append((a, b, c, d))
    return verts, faces


def build_bloom(furled):
    """Assemble every island into one vertex/face soup, with a plate per island."""
    verts, faces, face_plate = [], [], []

    def add(island_verts, island_faces, plate):
        base = len(verts)
        verts.extend(island_verts)
        for f in island_faces:
            faces.append(tuple(base + i for i in f))
            face_plate.append(SLOT[plate])

    for i in range(N_PETALS):
        w, _ = petal_index_to_whorl(i)
        # Ink by whorl. Bone must dominate by AREA, which it does naturally:
        # the two outer whorls carry most of the visible surface, so madder and
        # rose at the heart stay accents rather than taking over.
        plate = {0: "PLATE_MADDER", 1: "PLATE_ROSE"}.get(w, "PLATE_BONE")
        v, fc = build_petal(petal_params(i, furled), rand(i * 5.3) * 3.0)
        add(v, fc, plate)

    for i in range(N_SEPALS):
        v, fc = build_petal(sepal_params(i, furled), rand(i * 2.1) * 3.0)
        add(v, fc, "PLATE_SAGE")

    v, fc = build_receptacle(furled)
    add(v, fc, "PLATE_SAGE")

    return verts, faces, face_plate


def main():
    argv = sys.argv
    args = argv[argv.index("--") + 1 :] if "--" in argv else []
    out = "rose.blend"
    for i, a in enumerate(args):
        if a == "--out" and i + 1 < len(args):
            out = args[i + 1]

    bpy.ops.wm.read_factory_settings(use_empty=True)

    open_verts, faces, face_plate = build_bloom(furled=False)
    furled_verts, faces_check, _ = build_bloom(furled=True)
    assert len(open_verts) == len(furled_verts), "poses disagree on vertex count"
    assert faces == faces_check, "poses disagree on topology"

    # Centre the bloom on its own axis so the object origin is the spin axis.
    zs = [v[2] for v in open_verts]
    z_shift = -(min(zs) + max(zs)) * 0.5
    xs = sum(v[0] for v in open_verts) / len(open_verts)
    ys = sum(v[1] for v in open_verts) / len(open_verts)
    open_verts = [(x - xs, y - ys, z + z_shift) for (x, y, z) in open_verts]
    furled_verts = [(x - xs, y - ys, z + z_shift) for (x, y, z) in furled_verts]

    mesh = bpy.data.meshes.new("RoseMesh")
    mesh.from_pydata(open_verts, [], faces)
    mesh.update()

    obj = bpy.data.objects.new("Rose", mesh)
    bpy.context.collection.objects.link(obj)

    for name in PLATES:
        mat = bpy.data.materials.new(name=name)
        mat.diffuse_color = PLATE_COLORS[name]
        mat.use_nodes = False
        obj.data.materials.append(mat)
    for poly, plate in zip(mesh.polygons, face_plate):
        poly.material_index = plate

    obj.shape_key_add(name="Basis", from_mix=False)
    furled_key = obj.shape_key_add(name="Furled", from_mix=False)
    for i, co in enumerate(furled_verts):
        furled_key.data[i].co = co

    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)

    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(out))

    tris = sum(len(f) - 2 for f in faces)
    print(f"  wrote      {out}")
    print(f"  islands    {N_PETALS + N_SEPALS + 1} ({N_PETALS} petals, {N_SEPALS} sepals, 1 receptacle)")
    print(f"  vertices   {len(open_verts):,}")
    print(f"  triangles  {tris:,}")


if __name__ == "__main__":
    main()
