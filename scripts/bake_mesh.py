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
from heapq import heappop, heappush

import bpy
import numpy as np

OBJECT_NAME = "Rose"
BASIS_KEY = "Basis"
FURLED_KEY = "Furled"
BASE_GROUP = "Base"

# Plate indices must match rose-params.ts and the dither shader's decode chain.
PLATE_SLOTS = {
    "PLATE_ROSE": 0,
    "PLATE_MADDER": 1,
    "PLATE_SAGE": 2,
    "PLATE_BONE": 3,
}
PLATE_NAMES = ["rose", "madder", "sage", "bone"]

TRI_WARN = 40_000
TRI_ERROR = 55_000
MAX_ISLANDS = 256

# Fraction of each island's radial span treated as its attachment when no Base
# vertex group is painted. A band rather than a single vertex: sourcing the
# geodesic from one point makes the field fan out from it, where sourcing it
# from the attachment ARC makes it radiate along the petal, which is what the
# rim ink and the breeze weighting both assume.
BASE_BAND = 0.08

# The mesh's radial centroid must sit on the spin axis, or the bloom wobbles
# instead of turning.
CENTROID_TOLERANCE = 0.05


def fail(message):
    raise SystemExit(f"\n  bake failed: {message}\n")


def parse_args():
    argv = sys.argv
    args = argv[argv.index("--") + 1 :] if "--" in argv else []
    out = ".bake"
    blend = None
    for i, a in enumerate(args):
        if a == "--out" and i + 1 < len(args):
            out = args[i + 1]
        elif a == "--blend" and i + 1 < len(args):
            blend = args[i + 1]
    return out, blend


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

        base_group = obj.vertex_groups.get(BASE_GROUP)
        base_mask = None
        if base_group is not None:
            gi = base_group.index
            base_mask = np.zeros(nv, dtype=bool)
            for v in mesh.vertices:
                for g in v.groups:
                    if g.group == gi and g.weight > 0.5:
                        base_mask[v.index] = True
                        break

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


def find_islands(nv, edges):
    """Path-compressed union-find. Islands ARE petals; this is the load-bearing step."""
    parent = np.arange(nv, dtype=np.int32)

    def root(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for a, b in edges:
        ra, rb = root(a), root(b)
        if ra != rb:
            parent[rb] = ra

    labels = np.array([root(i) for i in range(nv)], dtype=np.int32)
    _, island = np.unique(labels, return_inverse=True)
    return island.astype(np.int32)


def order_islands_inside_out(island, positions, count):
    """Relabel so petal 0 is the eye. Makes plates[] readable and the probe sane."""
    radius = np.linalg.norm(positions, axis=1)
    centroid_r = np.array([radius[island == i].mean() for i in range(count)])
    order = np.argsort(centroid_r)
    remap = np.empty(count, dtype=np.int32)
    remap[order] = np.arange(count, dtype=np.int32)
    return remap[island]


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


def multi_source_geodesic(nv, edges, lengths, sources):
    """Dijkstra from every source at once. Islands are disconnected, so no cross-talk."""
    adjacency = [[] for _ in range(nv)]
    for (a, b), w in zip(edges, lengths):
        adjacency[a].append((b, w))
        adjacency[b].append((a, w))

    dist = np.full(nv, np.inf, dtype=np.float64)
    heap = []
    for s in sources:
        dist[s] = 0.0
        heappush(heap, (0.0, int(s)))

    while heap:
        d, v = heappop(heap)
        if d > dist[v]:
            continue
        for w, weight in adjacency[v]:
            nd = d + weight
            if nd < dist[w]:
                dist[w] = nd
                heappush(heap, (nd, w))
    return dist


def normalize_per_island(dist, island, count):
    """Scale each island's field into [0,1] independently -- petals differ in size."""
    out = np.zeros_like(dist, dtype=np.float32)
    for i in range(count):
        mask = island == i
        d = dist[mask]
        finite = d[np.isfinite(d)]
        if finite.size == 0 or finite.max() <= 0:
            continue
        out[mask] = np.where(np.isfinite(d), d / finite.max(), 1.0)
    return np.clip(out, 0.0, 1.0)


def rim_distance(positions, island, count, edges, lengths, base_mask):
    """0 at the attachment, 1 at the free margin."""
    if base_mask is not None and base_mask.any():
        sources = np.nonzero(base_mask)[0]
    else:
        radius = np.linalg.norm(positions, axis=1)
        sources = []
        for i in range(count):
            idx = np.nonzero(island == i)[0]
            r = radius[idx]
            cutoff = r.min() + BASE_BAND * (r.max() - r.min())
            picked = idx[r <= cutoff]
            sources.extend(picked.tolist() if picked.size else [int(idx[np.argmin(r)])])
        sources = np.array(sources, dtype=np.int32)

    return normalize_per_island(multi_source_geodesic(len(positions), edges, lengths, sources), island, count)


def boundary_distance(positions, island, count, edges, lengths, edge_face_count):
    """0 on the island's open edge, 1 at its interior maximum."""
    boundary_edges = edges[edge_face_count == 1]
    sources = np.unique(boundary_edges.reshape(-1)) if boundary_edges.size else np.array([], dtype=np.int32)

    dist = multi_source_geodesic(len(positions), edges, lengths, sources)
    result = normalize_per_island(dist, island, count)

    # A closed island (a receptacle with no open edge) has no source, so its
    # field is all-infinite. Flat 1.0 means "no crease", which is right -- there
    # is no edge there to engrave.
    closed = []
    for i in range(count):
        mask = island == i
        if not np.isfinite(dist[mask]).any():
            result[mask] = 1.0
            closed.append(i)
    if closed:
        print(f"  note: {len(closed)} closed island(s) have no boundary; crease disabled there: {closed}")
    return result


def main():
    out_dir, blend = parse_args()
    load_blend(blend)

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
    island = find_islands(nv, edges)
    count = int(island.max()) + 1
    if count > MAX_ISLANDS:
        fail(f"{count} islands exceeds the {MAX_ISLANDS} the plate lookup can address")
    island = order_islands_inside_out(island, pos_open, count)

    plates = island_plates(island, count, tris, topo["tri_mat"], slot_to_plate, pos_open)

    lengths = np.linalg.norm(pos_open[edges[:, 0]] - pos_open[edges[:, 1]], axis=1)
    rim = rim_distance(pos_open, island, count, edges, lengths, topo["base_mask"])
    boundary = boundary_distance(pos_open, island, count, edges, lengths, topo["edge_face_count"])

    # Blender +Z up -> glTF +Y up. Determinant +1, so winding is preserved.
    def to_gltf(p):
        return np.stack([p[:, 0], p[:, 2], -p[:, 1]], axis=1).astype(np.float32)

    gl_open = to_gltf(pos_open)
    gl_furled = to_gltf(pos_furled)

    radial = np.hypot(gl_open[:, 0], gl_open[:, 2])
    extent = float(radial.max())
    if extent <= 0:
        fail("the mesh has no radial extent -- is it a single point?")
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

    os.makedirs(out_dir, exist_ok=True)
    blobs = [
        ("positions", gl_open.reshape(-1)),
        ("deltas", (gl_furled - gl_open).reshape(-1)),
        ("rose", rose.reshape(-1)),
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

    manifest = {
        "vertices": int(nv),
        "triangles": int(nt),
        "islands": int(count),
        "plates": plates.tolist(),
        "offsets": offsets,
        "blenderVersion": bpy.app.version_string,
        "sourceFile": bpy.data.filepath or blend or "",
    }
    with open(os.path.join(out_dir, "rose.json"), "w") as f:
        json.dump(manifest, f, indent=2)

    print(f"  blender    {bpy.app.version_string}")
    print(f"  islands    {count}")
    print(f"  vertices   {nv:,}")
    print(f"  triangles  {nt:,}")
    print(f"  plates     " + "  ".join(f"{n} {s:.1%}" for n, s in zip(PLATE_NAMES, shares)))


if __name__ == "__main__":
    main()
