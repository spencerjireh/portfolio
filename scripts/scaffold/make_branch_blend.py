"""
THE BRANCH GENERATOR. branch.blend is this script's output and this script is
the source of truth, the same arrangement as make_rose_blend.py.

    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
        -P scripts/scaffold/make_branch_blend.py -- --out branch.blend --force

It refuses to overwrite without --force for the same reason the rose generator
does: the file on disk may hold a tuned state that is not committed.

The asset is one leafed rose cane, hung at depth behind the bloom at runtime
(js/webgl/three-manager.ts attachBranch). It rides the same bake as the bloom
(`npm run bake:branch`) and obeys the same spec, with two sanctioned waivers:
the bake runs with --skip-centroid (a branch has no spin axis to be centred
on), and its Furled shape key is IDENTITY -- a branch has no bud pose, but the
pipeline requires exactly Basis+Furled and one morph target, and a zero-delta
key satisfies every check while meshopt compresses it to almost nothing.

Form notes:

  The branch is FRAME FURNITURE, not a specimen. It enters from the top-right
  corner and exits the frame, which is the whole trick: a large element
  anchored to the frame reads as a branch of a plant just out of view, where
  a small free-floating fragment reads as debris. (That fragment version was
  built and rejected; see the repo history.)

  Authored FLAT, like a pressed herbarium specimen, in the Blender XY plane
  facing +Z. The Blender->glTF conversion and the runtime's rotation.x = pi/2
  cancel exactly, so Blender coordinates ARE scene coordinates; the runtime
  group adds the tumble.

  Everything is PLATE_SAGE. A young rose cane is green, sage is the calyx
  plate the bloom stopped using, and sage is wedge-free by construction --
  a leaf must never blush.

  Budget discipline is the bloom's: broad forms, no micro-detail. Leaflet
  serration at ~400 dots across is noise, so the blades are smooth ovals with
  a cusped tip and a midrib crease -- the crease is what gives a flat leaf a
  lit side and a shaded side, and it is the only surface detail worth its
  triangles.

  The `Base` group is painted on every attachment row (leaflet bases, rachis
  and stub roots, the cane's thick proximal ring). This is REQUIRED, not
  polish: the bake infers each island's attachment from proximity to the
  object origin, and a leaflet on the far side of the S-curve pointing back
  toward the origin would get its rim field inverted -- flutter and rim ink
  keyed to the wrong end of the blade.
"""

import math
import os
import sys

import bpy

# ── Dials ────────────────────────────────────────────────────────────────────

# The cane's centreline, a gentle S from past the top-right corner down toward
# the lower left. Catmull-Rom through these (x, y, z) points; the proximal end
# is deliberately outside the eventual frame. z bows slightly toward the
# camera so the highlight walks along the limb instead of sitting still.
CANE = dict(
    points=[
        (1.10, 0.66, 0.05),
        (0.58, 0.40, 0.02),
        (0.06, 0.28, 0.00),
        (-0.44, 0.06, 0.02),
        (-0.96, -0.30, 0.06),
    ],
    r0=0.045,  # radius at the proximal (off-frame) end
    r1=0.010,  # radius at the distal tip
    rings=64,
    segs=9,
)

# Pinnate sprays along the cane. t is arclength fraction along the centreline,
# swing is the rachis' departure angle from the cane's tangent (radians,
# positive = counter-clockwise in the XY plane), droop bends the rachis tip
# down, scale multiplies the whole spray.
SPRAYS = [
    dict(t=0.22, swing=-1.25, droop=0.55, leaflets=5, length=0.34, scale=1.00),
    dict(t=0.38, swing=1.05, droop=0.35, leaflets=7, length=0.42, scale=1.05),
    dict(t=0.55, swing=-0.95, droop=0.45, leaflets=5, length=0.36, scale=0.92),
    dict(t=0.70, swing=1.30, droop=0.60, leaflets=7, length=0.40, scale=0.98),
    dict(t=0.86, swing=-1.10, droop=0.50, leaflets=5, length=0.30, scale=0.85),
]

LEAFLET = dict(
    length=0.175,  # terminal leaflet; laterals scale down toward the base
    width=0.050,  # half-width at the widest
    crease=0.62,  # midrib fold, in half-widths -- the leaf's one surface detail
    cup=0.15,  # gentle bowl across the blade
    droop=0.5,  # blade centreline arc, radians accumulated tip-ward
    len_segs=8,
    width_segs=6,
)

# Bare twig stubs -- pruned shoots. A cane with only perfect sprays reads as a
# plastic plant; the stubs are the asymmetry that makes it wood.
STUBS = [
    dict(t=0.30, swing=0.55, length=0.10),
    dict(t=0.63, swing=-0.70, length=0.13),
]

# Slot order and viewport colours, canonical -- see make_rose_blend.py.
PLATES = ["PLATE_ROSE", "PLATE_MADDER", "PLATE_SAGE", "PLATE_CRIMSON", "PLATE_BONE"]
SLOT = {name: i for i, name in enumerate(PLATES)}
PLATE_COLORS = {
    "PLATE_ROSE": (0.630, 0.449, 0.404, 1.0),
    "PLATE_MADDER": (0.678, 0.378, 0.321, 1.0),
    "PLATE_SAGE": (0.498, 0.532, 0.456, 1.0),
    "PLATE_CRIMSON": (0.686, 0.294, 0.275, 1.0),
    "PLATE_BONE": (0.953, 0.941, 0.910, 1.0),
}


def lerp(a, b, t):
    return a + (b - a) * t


def smoothstep(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3.0 - 2.0 * t)


def rand(seed):
    """Deterministic hash noise in [-1, 1]. Same branch on every machine."""
    x = math.sin(seed * 127.1 + 311.7) * 43758.5453
    return (x - math.floor(x)) * 2.0 - 1.0


# ── The cane ─────────────────────────────────────────────────────────────────


def catmull_rom(points, t):
    """Point on the spline at t in [0, 1], endpoints clamped."""
    n = len(points) - 1
    f = t * n
    i = min(int(f), n - 1)
    u = f - i
    p0 = points[max(i - 1, 0)]
    p1 = points[i]
    p2 = points[i + 1]
    p3 = points[min(i + 2, n)]
    out = []
    for a in range(3):
        out.append(
            0.5
            * (
                2 * p1[a]
                + (-p0[a] + p2[a]) * u
                + (2 * p0[a] - 5 * p1[a] + 4 * p2[a] - p3[a]) * u * u
                + (-p0[a] + 3 * p1[a] - 3 * p2[a] + p3[a]) * u * u * u
            )
        )
    return tuple(out)


def cane_frame(t):
    """(point, unit tangent in XY) at t along the cane."""
    p = catmull_rom(CANE["points"], t)
    q = catmull_rom(CANE["points"], min(t + 1e-3, 1.0))
    dx, dy = q[0] - p[0], q[1] - p[1]
    d = math.hypot(dx, dy) or 1e-6
    return p, (dx / d, dy / d)


def build_tube(samples, radii, segs):
    """A tube of circular rings around a polyline, plus its first-ring rows.

    Rings are laid in planes perpendicular to the local XY tangent (the tube
    is authored flat, so a vertical-ish normal never degenerates).
    """
    verts = []
    for (p, tan), r in zip(samples, radii):
        nx, ny = -tan[1], tan[0]  # in-plane normal
        for k in range(segs):
            a = 2.0 * math.pi * k / segs
            ca, sa = math.cos(a), math.sin(a)
            verts.append((p[0] + nx * r * ca, p[1] + ny * r * ca, p[2] + r * sa))
    faces = []
    rings = len(samples)
    for i in range(rings - 1):
        for k in range(segs):
            k2 = (k + 1) % segs
            a = i * segs + k
            b = i * segs + k2
            c = (i + 1) * segs + k2
            d = (i + 1) * segs + k
            faces.append((a, b, c, d))
    first_ring = list(range(segs))
    return verts, faces, first_ring


def build_cane():
    rings = CANE["rings"]
    samples = [cane_frame(i / rings) for i in range(rings + 1)]
    # Taper eases rather than running linear: a linearly tapered limb reads as
    # a cone, and wood thins fast near its tip.
    radii = [lerp(CANE["r0"], CANE["r1"], (i / rings) ** 0.7) for i in range(rings + 1)]
    return build_tube(samples, radii, CANE["segs"])


# ── Leaves ───────────────────────────────────────────────────────────────────


def leaf_width(s):
    """Half-width profile: ovate, widest a third of the way up, ACUTE tip.

    The tip exponent is the whole difference between a rose leaflet and a
    coin: at 0.55 the blades printed as round pads, at 0.9 they run out to
    the drawn point every botanical plate gives them.
    """
    s = max(1e-4, min(1.0, s))
    return (s**0.4) * ((1.0 - s) ** 0.9) * 3.6


def build_leaflet(origin, direction, length, seed):
    """One blade as a quad grid. Returns (verts, faces, base_row)."""
    len_segs = LEAFLET["len_segs"]
    width_segs = LEAFLET["width_segs"]
    width = LEAFLET["width"] * (length / LEAFLET["length"])
    droop = LEAFLET["droop"] * (1.0 + 0.3 * rand(seed * 2.1))

    dirx, diry = math.cos(direction), math.sin(direction)
    nx, ny = -diry, dirx

    verts = []
    y = z = 0.0
    for i in range(len_segs + 1):
        s = i / len_segs
        half = width * leaf_width(s)
        # The blade arcs away from its plane as it runs out -- a flat blade
        # shades like paper, a drooped one catches the light rig.
        bend = droop * smoothstep(s)
        for j in range(width_segs + 1):
            t = (j / width_segs) * 2.0 - 1.0
            x = half * t
            # Midrib crease: both margins fall away from a proud centreline.
            # This V is the leaf's entire surface story in the print.
            off = -LEAFLET["crease"] * half * abs(t) + LEAFLET["cup"] * half * (1.0 - t * t)
            px = origin[0] + dirx * y + nx * x
            py = origin[1] + diry * y + ny * x
            pz = origin[2] + z + off * math.cos(bend) + 0.012
            verts.append((px, py, pz))
        if i < len_segs:
            ds = length / len_segs
            y += ds * math.cos(droop * s * 0.6)
            z -= ds * math.sin(droop * s * 0.6) * 0.5

    faces = []
    for i in range(len_segs):
        for j in range(width_segs):
            a = i * (width_segs + 1) + j
            b = (i + 1) * (width_segs + 1) + j
            faces.append((a, b, b + 1, a + 1))
    base_row = list(range(width_segs + 1))
    return verts, faces, base_row


def build_spray(spray, seed):
    """A pinnate spray: rachis tube + leaflets in opposite pairs + terminal.

    Returns a list of (verts, faces, base_rows) islands, rachis first.
    """
    p, tan = cane_frame(spray["t"])
    angle = math.atan2(tan[1], tan[0]) + spray["swing"]
    length = spray["length"] * spray["scale"]

    # Rachis centreline: departs the cane, droops as it runs out.
    steps = 10
    samples = []
    x, y, z = p[0], p[1], p[2] + 0.008
    a = angle
    for i in range(steps + 1):
        s = i / steps
        dirx, diry = math.cos(a), math.sin(a)
        samples.append(((x, y, z), (dirx, diry)))
        if i < steps:
            ds = length / steps
            x += dirx * ds
            y += diry * ds
            z += 0.004 * math.sin(s * math.pi)  # lifts, then settles
            a -= spray["droop"] * ds / max(length, 1e-6) * 0.35
    radii = [lerp(0.008, 0.003, (i / steps) ** 0.8) for i in range(steps + 1)]
    rachis_v, rachis_f, rachis_ring = build_tube(samples, radii, 6)

    islands = [(rachis_v, rachis_f, [rachis_ring])]

    n = spray["leaflets"]
    pairs = (n - 1) // 2
    for k in range(pairs):
        s_along = 0.30 + 0.55 * (k / max(pairs - 1, 1))
        (ox, oy, oz), (dirx, diry) = samples[round(s_along * steps)]
        base_angle = math.atan2(diry, dirx)
        # Laterals shorten toward the rachis base, as rose leaflets do.
        l_len = length * lerp(0.42, 0.55, k / max(pairs - 1, 1))
        for side in (-1, 1):
            sd = seed * 7.7 + k * 3.1 + side
            leaf_angle = base_angle + side * (1.05 + 0.15 * rand(sd)) + 0.08 * rand(sd * 1.7)
            v, f, base = build_leaflet((ox, oy, oz), leaf_angle, l_len * (1.0 + 0.1 * rand(sd * 3.3)), sd)
            islands.append((v, f, [base]))

    # Terminal leaflet, the largest, continuing the rachis line.
    (ox, oy, oz), (dirx, diry) = samples[steps]
    v, f, base = build_leaflet((ox, oy, oz), math.atan2(diry, dirx), length * 0.62, seed * 11.3)
    islands.append((v, f, [base]))
    return islands


def build_stub(stub):
    p, tan = cane_frame(stub["t"])
    angle = math.atan2(tan[1], tan[0]) + stub["swing"]
    steps = 5
    samples = []
    x, y, z = p[0], p[1], p[2]
    for i in range(steps + 1):
        s = i / steps
        dirx, diry = math.cos(angle - s * 0.4), math.sin(angle - s * 0.4)
        samples.append(((x, y, z), (dirx, diry)))
        if i < steps:
            ds = stub["length"] / steps
            x += dirx * ds
            y += diry * ds
            z += 0.006
    radii = [lerp(0.012, 0.004, i / steps) for i in range(steps + 1)]
    return build_tube(samples, radii, 6)


# ── Assembly (the frame shared with make_rose_blend.py, duplicated on the
#    same grounds the scaffolds are self-contained at all) ───────────────────


def build_branch():
    """Every island into one soup. Returns (verts, faces, face_plate, base_indices)."""
    verts, faces, face_plate = [], [], []
    base_indices = []

    def add(island_verts, island_faces, plate, base_rows=()):
        base = len(verts)
        verts.extend(island_verts)
        for f in island_faces:
            faces.append(tuple(base + i for i in f))
            face_plate.append(SLOT[plate])
        for row in base_rows:
            base_indices.extend(base + i for i in row)

    cane_v, cane_f, cane_ring = build_cane()
    add(cane_v, cane_f, "PLATE_SAGE", [cane_ring])

    for si, spray in enumerate(SPRAYS):
        for v, f, rows in build_spray(spray, si + 1):
            add(v, f, "PLATE_SAGE", rows)

    for stub in STUBS:
        v, f, ring = build_stub(stub)
        add(v, f, "PLATE_SAGE", [ring])

    return verts, faces, face_plate, base_indices


def main():
    argv = sys.argv
    args = argv[argv.index("--") + 1 :] if "--" in argv else []
    out = "branch.blend"
    force = "--force" in args
    for i, a in enumerate(args):
        if a == "--out" and i + 1 < len(args):
            out = args[i + 1]

    if os.path.exists(out) and not force:
        raise SystemExit(
            f"\n  refusing to overwrite {out}.\n\n"
            "  The file on disk may hold a tuned state that is not committed.\n"
            "  Pass --force to regenerate it from this script, or move it aside first:\n\n"
            f"      mv {out} {out}.discarded\n"
        )

    bpy.ops.wm.read_factory_settings(use_empty=True)

    verts, faces, face_plate, base_indices = build_branch()

    # Centre on the bounding box so the runtime group's tumble pivots the
    # branch about its own middle rather than a corner of it.
    mins = [min(v[a] for v in verts) for a in range(3)]
    maxs = [max(v[a] for v in verts) for a in range(3)]
    mid = [(mins[a] + maxs[a]) * 0.5 for a in range(3)]
    verts = [(x - mid[0], y - mid[1], z - mid[2]) for (x, y, z) in verts]

    mesh = bpy.data.meshes.new("BranchMesh")
    mesh.from_pydata(verts, [], faces)
    mesh.update()

    # Named Rose because the bake looks for that object; a second name would
    # mean parameterizing bake_mesh.py for no other gain.
    obj = bpy.data.objects.new("Rose", mesh)
    bpy.context.collection.objects.link(obj)

    for name in PLATES:
        mat = bpy.data.materials.new(name=name)
        mat.diffuse_color = PLATE_COLORS[name]
        mat.use_nodes = False
        obj.data.materials.append(mat)
    for poly, plate in zip(mesh.polygons, face_plate):
        poly.material_index = plate

    vg = obj.vertex_groups.new(name="Base")
    vg.add(base_indices, 1.0, "REPLACE")

    # Both keys hold the same coordinates: the identity Furled morph that lets
    # a budless branch ride the bloom's pipeline unmodified.
    obj.shape_key_add(name="Basis", from_mix=False)
    obj.shape_key_add(name="Furled", from_mix=False)

    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)

    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(out))

    tris = sum(len(f) - 2 for f in faces)
    islands = 1 + len(STUBS) + sum(1 + s["leaflets"] for s in SPRAYS)
    print(f"  wrote      {out}")
    print(f"  islands    ~{islands} (cane + {len(SPRAYS)} sprays + {len(STUBS)} stubs)")
    print(f"  vertices   {len(verts):,}")
    print(f"  triangles  {tris:,}")
    print(f"  Base group {len(base_indices):,} vertices (attachment rows)")


if __name__ == "__main__":
    main()
