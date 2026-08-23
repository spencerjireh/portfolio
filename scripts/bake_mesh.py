"""
Blender half of the rose bake.

Reads rose.blend, validates it against docs/rose-spec.md, derives the per-vertex
data the print shader needs, and writes a dumb intermediate for scripts/bake.mjs
to package as glTF.

Runs two ways:
    blender -b rose.blend --factory-startup -P scripts/bake_mesh.py -- --out .bake
    uv run --python 3.13 --with bpy==5.2.0 scripts/bake_mesh.py -- --blend rose.blend --out .bake

Blender's own glTF exporter is deliberately not used: it splits by material slot
into one primitive per plate, and splits vertices per loop on the assumption
there are UV/normal seams to preserve. For a mesh with neither, that inflates the
vertex count for nothing and then has to be undone.

Every check in here fails loudly and names the offending island's centroid.
The failures this guards against are silent ones -- a welded pair of petals
prints as one ink, and nothing anywhere reports an error.
"""

import json
import os
import sys

import bpy
import numpy as np

# Under `blender -b -P this_file`, sys.path[0] is Blender's own scripts/startup,
# not this script's directory, so the import below needs the explicit insert.
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "lib"))
import rose_mesh  # noqa: E402

OBJECT_NAME = "Rose"
BASIS_KEY = "Basis"
FURLED_KEY = "Furled"
BASE_GROUP = rose_mesh.BASE_GROUP

# Canonical plate order; see js/webgl/rose-params.ts and docs/rose-spec.md
# section 1. Bone must stay LAST -- the dither shader's decode chain ends in a
# fallthrough, so the final index is what an out-of-range plate degrades to.
PLATE_SLOTS = {
    "PLATE_ROSE": 0,
    "PLATE_MADDER": 1,
    "PLATE_SAGE": 2,
    "PLATE_CRIMSON": 3,
    "PLATE_BONE": 4,
}
PLATE_NAMES = ["rose", "madder", "sage", "crimson", "bone"]

TRI_WARN = 40_000
TRI_ERROR = 55_000
MAX_ISLANDS = 256

# The mesh's radial centroid must sit on the spin axis, or the bloom wobbles
# instead of turning.
CENTROID_TOLERANCE = 0.05


def fail(message):
    raise SystemExit(f"\n  bake failed: {message}\n")


def parse_args():
    argv = sys.argv
    args = argv[argv.index("--") + 1 :] if "--" in argv else []
    opts = {
        "out": ".bake",
        "blend": None,
        "ao": True,
        "ao_samples": rose_mesh.AO_SAMPLES,
        "ao_dist": rose_mesh.AO_DIST,
        "ao_bits": 6,
        # A branch has no spin axis to be centred on; its bake waives the check.
        "skip_centroid": False,
    }
    for i, a in enumerate(args):
        nxt = args[i + 1] if i + 1 < len(args) else None
        if a == "--out" and nxt:
            opts["out"] = nxt
        elif a == "--blend" and nxt:
            opts["blend"] = nxt
        elif a == "--no-ao":
            opts["ao"] = False
        elif a == "--skip-centroid":
            opts["skip_centroid"] = True
        elif a == "--ao-samples" and nxt:
            opts["ao_samples"] = int(nxt)
        elif a == "--ao-dist" and nxt:
            opts["ao_dist"] = float(nxt)
        elif a == "--ao-bits" and nxt:
            opts["ao_bits"] = int(nxt)
    if opts["ao_bits"] not in (8, 6, 5, 4):
        fail(f"--ao-bits {opts['ao_bits']} is not one of 8, 6, 5, 4")
    return opts


def load_blend(blend):
    """Under `blender -b file`, the file is already open. Under the bpy wheel it isn't."""
    if not bpy.data.filepath:
        if not blend:
            fail("no .blend loaded and no --blend given")
        if not os.path.exists(blend):
            fail(f"{blend} does not exist")
        bpy.ops.wm.open_mainfile(filepath=blend)


def get_object():
    obj = bpy.data.objects.get(OBJECT_NAME)
    if obj is None:
        names = [o.name for o in bpy.data.objects if o.type == "MESH"]
        fail(f"no object named '{OBJECT_NAME}'. Mesh objects present: {names or 'none'}")
    if obj.type != "MESH":
        fail(f"'{OBJECT_NAME}' is a {obj.type}, not a mesh")

    loc = tuple(round(v, 6) for v in obj.location)
    rot = tuple(round(v, 6) for v in obj.rotation_euler)
    scale = tuple(round(v, 6) for v in obj.scale)
    if loc != (0.0, 0.0, 0.0) or rot != (0.0, 0.0, 0.0) or scale != (1.0, 1.0, 1.0):
        fail(
            f"'{OBJECT_NAME}' has an unapplied transform "
            f"(location={loc} rotation={rot} scale={scale}). "
            "Apply it with Ctrl+A > All Transforms -- the bake will not silently absorb it."
        )
    return obj


# Modifiers whose OUTPUT TOPOLOGY depends on vertex positions. The shape key is
# applied before the stack, so these can decimate/remesh/cut the two poses
# differently and the morph delta becomes garbage -- vertex n of the open pose
# and vertex n of the furled pose stop being the same point.
POSITION_DEPENDENT_MODIFIERS = {
    "DECIMATE": "Decimate",
    "REMESH": "Remesh",
    "BOOLEAN": "Boolean",
    "WELD": "Weld",
    "MASK": "Mask",
    "EDGE_SPLIT": "EdgeSplit (angle-based)",
    "SKIN": "Skin",
}


def check_modifiers(obj):
    offenders = []
    for m in obj.modifiers:
        if not m.show_viewport:
            continue
        if m.type in POSITION_DEPENDENT_MODIFIERS:
            offenders.append(f"    '{m.name}' ({POSITION_DEPENDENT_MODIFIERS[m.type]})")
        elif m.type == "BEVEL" and getattr(m, "limit_method", None) == "ANGLE":
            offenders.append(f"    '{m.name}' (angle-limited Bevel)")
    if offenders:
        fail(
            "these modifiers produce topology that depends on vertex positions, so the open "
            "and furled poses would not correspond:\n"
            + "\n".join(offenders)
            + "\n\n  Apply them by hand before saving. See docs/rose-spec.md rule 19."
        )


def check_shape_keys(obj):
    keys = obj.data.shape_keys
    if keys is None:
        fail(f"'{OBJECT_NAME}' has no shape keys. The spec requires exactly '{BASIS_KEY}' (open) and '{FURLED_KEY}' (bud).")
    names = [kb.name for kb in keys.key_blocks]
    if names != [BASIS_KEY, FURLED_KEY]:
        fail(
            f"shape keys are {names}, expected exactly ['{BASIS_KEY}', '{FURLED_KEY}']. "
            f"'{BASIS_KEY}' must be the OPEN pose and '{FURLED_KEY}' the bud."
        )
    return keys


def check_materials(obj):
    """Map each material slot index to a plate index, by slot NAME."""
    if not obj.material_slots:
        fail(f"'{OBJECT_NAME}' has no material slots. The spec requires the four PLATE_* slots.")
    slot_to_plate = {}
    unknown = []
    for i, slot in enumerate(obj.material_slots):
        name = slot.material.name if slot.material else "<empty>"
        if name in PLATE_SLOTS:
            slot_to_plate[i] = PLATE_SLOTS[name]
        else:
            unknown.append(name)
    if unknown:
        fail(
            f"material slots {unknown} are not plates. "
            f"Slots must be named exactly: {', '.join(sorted(PLATE_SLOTS))}"
        )
    return slot_to_plate


def harvest(obj, depsgraph, want_topology):
    """Evaluate the modifier stack and pull the mesh out as numpy arrays."""
    evaluated = obj.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    try:
        nv = len(mesh.vertices)
        co = np.empty(nv * 3, dtype=np.float32)
        mesh.vertices.foreach_get("co", co)
        if not want_topology:
            return co.reshape(nv, 3), None

        mesh.calc_loop_triangles()
        nt = len(mesh.loop_triangles)
        tris = np.empty(nt * 3, dtype=np.int32)
        mesh.loop_triangles.foreach_get("vertices", tris)
        tri_mat = np.empty(nt, dtype=np.int32)
        mesh.loop_triangles.foreach_get("material_index", tri_mat)

        ne = len(mesh.edges)
        edges = np.empty(ne * 2, dtype=np.int32)
        mesh.edges.foreach_get("vertices", edges)

        # An edge is on the boundary when exactly one FACE uses it. Counting
        # triangulation edges would be wrong -- interior diagonals of a quad are
        # used by one triangle each and would read as boundary. Loops belong to
        # the original polygons, so counting edge references across loops gives
        # the real face count per edge.
        nl = len(mesh.loops)
        loop_edges = np.empty(nl, dtype=np.int32)
        mesh.loops.foreach_get("edge_index", loop_edges)
        edge_face_count = np.bincount(loop_edges, minlength=ne)

        base_mask = rose_mesh.base_mask_from(obj, mesh, BASE_GROUP)

        topology = {
            "tris": tris.reshape(nt, 3),
            "tri_mat": tri_mat,
            "edges": edges.reshape(ne, 2),
            "edge_face_count": edge_face_count,
            "base_mask": base_mask,
        }
        return co.reshape(nv, 3), topology
    finally:
        evaluated.to_mesh_clear()


def both_poses(obj, keys):
    """Open pose plus furled pose, asserting the topology didn't move under us."""
    furled = keys.key_blocks[FURLED_KEY]

    furled.value = 0.0
    bpy.context.view_layer.update()
    pos_open, topo = harvest(obj, bpy.context.evaluated_depsgraph_get(), True)

    furled.value = 1.0
    bpy.context.view_layer.update()
    pos_furled, topo_furled = harvest(obj, bpy.context.evaluated_depsgraph_get(), True)

    furled.value = 0.0
    bpy.context.view_layer.update()

    # Backstop for anything check_modifiers() didn't enumerate. Equal vertex
    # COUNTS are necessary but nowhere near sufficient -- a decimate can keep the
    # same number of different vertices -- so compare the actual connectivity.
    hint = (
        "A modifier whose output topology depends on vertex positions is on the stack. "
        "Apply it by hand. See docs/rose-spec.md rule 19."
    )
    if pos_furled.shape != pos_open.shape:
        fail(
            f"the two poses have different vertex counts ({pos_open.shape[0]} open, "
            f"{pos_furled.shape[0]} furled). {hint}"
        )
    if topo_furled["edges"].shape != topo["edges"].shape or not np.array_equal(topo_furled["edges"], topo["edges"]):
        fail(f"the two poses have different edge topology, so vertex correspondence is broken. {hint}")

    # Deliberately NOT compared: loop_triangles. Blender splits each quad along
    # its shorter diagonal, so the same quad can triangulate differently in the
    # two poses purely because the vertices moved. That is harmless -- the index
    # buffer is taken from the open pose alone and the morph delta is per-vertex,
    # so the diagonal choice never enters the correspondence. Edges are the real
    # topology signal, and a modifier that actually rewrites topology moves those.

    return pos_open, pos_furled, topo


def island_plates(island, count, tris, tri_mat, slot_to_plate, positions):
    """One plate per island, or a hard error naming every offender."""
    seen = [set() for _ in range(count)]
    for tri, mat in zip(tris, tri_mat):
        seen[island[tri[0]]].add(int(mat))

    plates = np.full(count, PLATE_SLOTS["PLATE_BONE"], dtype=np.int32)
    mixed = []
    for i, slots in enumerate(seen):
        if not slots:
            continue
        if len(slots) > 1:
            names = sorted(
                next(n for n, p in PLATE_SLOTS.items() if p == slot_to_plate[s]) for s in slots
            )
            centroid = positions[island == i].mean(axis=0)
            mixed.append(f"    island {i} at ({centroid[0]:+.3f}, {centroid[1]:+.3f}, {centroid[2]:+.3f}): {names}")
        else:
            plates[i] = slot_to_plate[slots.pop()]

    if mixed:
        fail(
            "these islands span more than one material slot, but each petal must be "
            "exactly one plate edge to edge:\n" + "\n".join(mixed)
        )
    return plates


def main():
    opts = parse_args()
    out_dir = opts["out"]
    load_blend(opts["blend"])

    obj = get_object()
    check_modifiers(obj)
    keys = check_shape_keys(obj)
    slot_to_plate = check_materials(obj)

    pos_open, pos_furled, topo = both_poses(obj, keys)
    nv = pos_open.shape[0]
    tris = topo["tris"]
    nt = tris.shape[0]

    if nt > TRI_ERROR:
        fail(f"{nt:,} triangles exceeds the hard limit of {TRI_ERROR:,}. See docs/rose-spec.md rule 21.")
    if nt > TRI_WARN:
        print(f"  warning: {nt:,} triangles is over the {TRI_WARN:,} target; watch the size budget")

    edges = topo["edges"]
    island = rose_mesh.find_islands(nv, edges)
    count = int(island.max()) + 1
    if count > MAX_ISLANDS:
        fail(f"{count} islands exceeds the {MAX_ISLANDS} the plate lookup can address")
    island = rose_mesh.order_islands_inside_out(island, pos_open, count)

    plates = island_plates(island, count, tris, topo["tri_mat"], slot_to_plate, pos_open)

    lengths = rose_mesh.edge_lengths(pos_open, edges)
    rim = rose_mesh.rim_distance(pos_open, island, count, edges, lengths, topo["base_mask"])
    boundary, closed = rose_mesh.boundary_distance(
        pos_open, island, count, edges, lengths, topo["edge_face_count"]
    )
    if closed:
        print(f"  note: {len(closed)} closed island(s) have no boundary; crease disabled there: {closed}")

    midrib = rose_mesh.midrib_coordinate(
        pos_open, island, count, edges, lengths, rim, topo["edge_face_count"]
    )

    # On the OPEN pose only. The morph carries positions, not attributes, so one
    # field serves both poses; the shader fades it in with u_bloom so a petal
    # wrapped on the outside of the bud is not wearing its open-bloom shadow.
    if opts["ao"]:
        print(f"  occlusion  {opts['ao_samples']} rays/vertex, cutoff {opts['ao_dist']:.2f}R ", end="", flush=True)
        ao = rose_mesh.ambient_occlusion(
            pos_open,
            tris,
            samples=opts["ao_samples"],
            max_dist_frac=opts["ao_dist"],
            progress=lambda v, n: print(".", end="", flush=True),
        )
        print()
    else:
        ao = np.zeros(nv, dtype=np.float32)
        print("  occlusion  skipped (--no-ao); _ROSE.w will be zero, which the shader reads as unoccluded")

    # Blender +Z up -> glTF +Y up. Determinant +1, so winding is preserved.
    def to_gltf(p):
        return np.stack([p[:, 0], p[:, 2], -p[:, 1]], axis=1).astype(np.float32)

    gl_open = to_gltf(pos_open)
    gl_furled = to_gltf(pos_furled)

    radial = np.hypot(gl_open[:, 0], gl_open[:, 2])
    extent = float(radial.max())
    if extent <= 0:
        fail("the mesh has no radial extent -- is it a single point?")
    if not opts["skip_centroid"]:
        offset = float(np.linalg.norm(gl_open[:, [0, 2]].mean(axis=0)))
        if offset > CENTROID_TOLERANCE * extent:
            fail(
                f"the mesh centroid sits {offset / extent:.1%} of the radius off the spin axis "
                f"(limit {CENTROID_TOLERANCE:.0%}). Move the object origin to the bloom's centre."
            )

    rose = np.zeros((nv, 4), dtype=np.uint8)
    rose[:, 0] = island.astype(np.uint8)
    rose[:, 1] = np.round(rim * 255).astype(np.uint8)
    rose[:, 2] = np.round(boundary * 255).astype(np.uint8)
    # Raw, with no gamma or percentile normalization -- shaping belongs in the
    # shader, where __rose.sweep can tune it live against the dithered print.
    # A normalization baked in here would silently re-scale itself under every
    # geometry change and move the meaning of u_aoStrength out from under you.
    rose[:, 3] = rose_mesh.quantize_ao(ao, opts["ao_bits"])

    # A second attribute rather than a channel of the first, because _ROSE has
    # none free. VEC4 is the smallest legal uint8 vertex attribute (glTF wants
    # 4-byte alignment), and the three reserved lanes are constant zero, which
    # meshopt collapses to almost nothing.
    rose2 = np.zeros((nv, 4), dtype=np.uint8)
    rose2[:, 0] = np.round(np.clip(midrib, 0.0, 1.0) * 255).astype(np.uint8)

    os.makedirs(out_dir, exist_ok=True)
    blobs = [
        ("positions", gl_open.reshape(-1)),
        ("deltas", (gl_furled - gl_open).reshape(-1)),
        ("rose", rose.reshape(-1)),
        ("rose2", rose2.reshape(-1)),
        ("indices", tris.reshape(-1).astype(np.uint32)),
    ]
    offsets = {}
    chunks = []
    cursor = 0
    for name, array in blobs:
        pad = (-cursor) % 4
        if pad:
            chunks.append(b"\x00" * pad)
            cursor += pad
        data = array.tobytes()
        offsets[name] = {"byteOffset": cursor, "byteLength": len(data)}
        chunks.append(data)
        cursor += len(data)

    with open(os.path.join(out_dir, "rose.bin"), "wb") as f:
        for chunk in chunks:
            f.write(chunk)

    tri_plates = plates[island[tris[:, 0]]]
    shares = [float((tri_plates == p).mean()) for p in range(len(PLATE_NAMES))]

    # Which islands are the wound heart. The generator paints `Base` only on
    # the spiral segments' attachment edges, so painted-Base membership IS the
    # heart flag -- robust against island reordering, unlike "first N islands".
    # The renderer reads this to soften the crimson wedge there: full-strength
    # wedges on the heart's arc segments print as disconnected patches that
    # fragment the eye.
    if topo["base_mask"] is not None:
        bm = topo["base_mask"]
        heart = [bool(bm[island == i].any()) for i in range(count)]
    else:
        heart = [False] * count

    ao_p2, ao_p50, ao_p98 = (float(np.percentile(ao, q)) for q in (2, 50, 98))

    manifest = {
        "vertices": int(nv),
        "triangles": int(nt),
        "islands": int(count),
        "plates": plates.tolist(),
        "heart": heart,
        "offsets": offsets,
        "blenderVersion": bpy.app.version_string,
        "sourceFile": bpy.data.filepath or opts["blend"] or "",
        "ao": {
            "enabled": bool(opts["ao"]),
            "samples": int(opts["ao_samples"]),
            "dist": float(opts["ao_dist"]),
            "bits": int(opts["ao_bits"]),
            "p2": ao_p2,
            "p50": ao_p50,
            "p98": ao_p98,
        },
    }
    with open(os.path.join(out_dir, "rose.json"), "w") as f:
        json.dump(manifest, f, indent=2)

    print(f"  blender    {bpy.app.version_string}")
    print(f"  islands    {count}")
    print(f"  vertices   {nv:,}")
    print(f"  triangles  {nt:,}")
    print(f"  plates     " + "  ".join(f"{n} {s:.1%}" for n, s in zip(PLATE_NAMES, shares)))
    if opts["ao"]:
        # Watch these across sculpts: a drift here moves the whole tone
        # distribution, and the window solve is what has to absorb it.
        print(f"  occlusion  p2 {ao_p2:.2f}  p50 {ao_p50:.2f}  p98 {ao_p98:.2f}  ({opts['ao_bits']}-bit)")


if __name__ == "__main__":
    main()
