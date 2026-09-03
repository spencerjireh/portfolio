"""
Mesh analysis shared by the bake and the sculpting tools.

Everything here is pure numpy over (positions, edges, triangles) -- no bpy, no
global state, no printing. That is deliberate: `bake_mesh.py` runs it headless
under two different Pythons, and `blender/addons/rose_tools/` runs it inside a
live GUI session where a stray `print` goes to a console nobody is looking at
and a `SystemExit` kills the operator. Callers decide how to report.

The two exceptions are `base_mask_from` and `islands_from_mesh`, which take
Blender datablocks -- but they only duck-type over them, so this module still
imports without bpy present.

Import it with an explicit path insert. Under `blender -b -P script.py`,
`sys.path[0]` is Blender's own scripts/startup, NOT the running script's
directory, so a bare `import rose_mesh` finds nothing:

    import os, sys
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "lib"))
    import rose_mesh

There is deliberately no __init__.py here: bake.mjs runs bake_mesh.py as a loose
file, not as part of a package.
"""

from heapq import heappop, heappush

import numpy as np

# Fraction of each island's radial span treated as its attachment when no Base
# vertex group is painted. A band rather than a single vertex: sourcing the
# geodesic from one point makes the field fan out from it, where sourcing it
# from the attachment ARC makes it radiate along the petal, which is what the
# rim ink and the breeze weighting both assume.
BASE_BAND = 0.08

BASE_GROUP = "Base"


# --------------------------------------------------------------------------
# Islands
# --------------------------------------------------------------------------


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


# --------------------------------------------------------------------------
# Geodesic fields
# --------------------------------------------------------------------------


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


def attachment_sources(positions, island, count, base_mask=None, band=BASE_BAND):
    """
    Per-island attachment vertex indices, as one index array per island.

    A painted `Base` group wins PER ISLAND, and islands it does not cover fall
    back to the radial band. That per-island resolution is the whole point.
    The obvious global form --

        if base_mask is not None and base_mask.any():
            sources = np.nonzero(base_mask)[0]

    -- is what this replaces, and it was a live bug: rose-spec.md rule 22 tells
    you to paint `Base` only on the petals where the inferred attachment looks
    wrong, so the moment you painted one vertex every OTHER island lost its
    source. Their geodesics came back all-inf, normalize_per_island left the
    field at 0, and rim distance silently became identically zero on every
    unpainted petal -- which kills the breeze (it weights by vRim*vRim), kills
    the rim ink, and inverts the crease suppression. No error anywhere.
    """
    radius = np.linalg.norm(positions, axis=1)
    sources = []
    for i in range(count):
        idx = np.nonzero(island == i)[0]
        if idx.size == 0:
            sources.append(np.empty(0, dtype=np.int32))
            continue

        if base_mask is not None:
            painted = idx[base_mask[idx]]
            if painted.size:
                sources.append(painted.astype(np.int32))
                continue

        r = radius[idx]
        cutoff = r.min() + band * (r.max() - r.min())
        picked = idx[r <= cutoff]
        if picked.size == 0:
            picked = idx[[int(np.argmin(r))]]
        sources.append(picked.astype(np.int32))
    return sources


def rim_distance(positions, island, count, edges, lengths, base_mask=None, band=BASE_BAND):
    """0 at the attachment, 1 at the free margin."""
    per_island = attachment_sources(positions, island, count, base_mask, band)
    sources = np.concatenate(per_island) if per_island else np.empty(0, dtype=np.int32)
    dist = multi_source_geodesic(len(positions), edges, lengths, sources)
    return normalize_per_island(dist, island, count)


MIDRIB_BINS = 24
MIDRIB_MIN_PER_BIN = 6
MIDRIB_RIM_LO = 0.06
MIDRIB_RIM_HI = 0.94


def midrib_coordinate(positions, island, count, edges, lengths, rim, edge_face_count, bins=MIDRIB_BINS):
    """
    Across-petal coordinate: 0 at the side margins, 1 along the centreline, at
    EVERY height including the narrow claw where the petal attaches.

    This is a STRIPE, not a wedge. The V the renderer draws is this crossed with
    `rim`, and that combination lives in the shader where it can be tuned against
    the print instead of re-baked -- the same division of labour as occlusion.

    Two details carry the whole function.

    Sources are the SIDE margins only, found by excluding boundary vertices near
    either end of the rim field. Seeding from the attachment arc or the tip arc
    would pull the field ALONG the petal, and that is what `rim` already is.

    Normalization is PER RIM BAND, not per island. A petal is ~12% of its full
    width where it attaches, so a field normalized against the island maximum
    comes back small at the base and peaks mid-petal -- which paints a blush
    floating in the middle of the petal rather than a wedge rooted at its base.
    Banding rescales each height against its own width, so the centreline reads
    1 all the way down.

    The band statistic is the 98th percentile rather than the max: one vertex
    that happens to sit deepest should not set the scale for its whole band. The
    small plateau that leaves along the centreline is wanted anyway, since a
    razor-thin ridge would not survive the dither.
    """
    nv = len(positions)
    boundary = np.zeros(nv, dtype=bool)
    boundary_edges = edges[edge_face_count == 1]
    if boundary_edges.size:
        boundary[np.unique(boundary_edges.reshape(-1))] = True

    side = boundary & (rim > MIDRIB_RIM_LO) & (rim < MIDRIB_RIM_HI)

    sources = []
    for i in range(count):
        idx = np.nonzero(island == i)[0]
        picked = idx[side[idx]]
        if picked.size == 0:
            # A stub island with no distinguishable flank. Fall back to its whole
            # boundary; a closed island has none, and comes back all-inf below.
            picked = idx[boundary[idx]]
        sources.append(picked.astype(np.int32))
    src = np.concatenate(sources) if sources else np.empty(0, dtype=np.int32)

    dist = multi_source_geodesic(nv, edges, lengths, src)

    out = np.zeros(nv, dtype=np.float32)
    edges_b = np.linspace(0.0, 1.0, bins + 1)
    centres = 0.5 * (edges_b[:-1] + edges_b[1:])
    for i in range(count):
        mask = island == i
        d = dist[mask]
        if not np.isfinite(d).any():
            # Closed island (the receptacle). Left at 0, which the shader reads
            # as "no wedge here" -- correct, it is not a petal.
            continue
        d = np.where(np.isfinite(d), d, 0.0)
        r = rim[mask]

        b = np.clip(np.digitize(r, edges_b[1:-1]), 0, bins - 1)
        counts = np.bincount(b, minlength=bins)
        width = np.zeros(bins)
        for k in range(bins):
            sel = d[b == k]
            if sel.size >= MIDRIB_MIN_PER_BIN:
                width[k] = np.percentile(sel, 98.0)
            elif sel.size:
                width[k] = sel.max()

        good = counts > 0
        if not good.any():
            continue
        # Fill bands no vertex landed in, then smooth so the rescaling does not
        # step from band to band and print as contour rings across the petal.
        width = np.interp(centres, centres[good], width[good])
        width = np.convolve(np.pad(width, 1, mode="edge"), [0.25, 0.5, 0.25], mode="valid")
        out[mask] = np.clip(d / np.maximum(np.interp(r, centres, width), 1e-6), 0.0, 1.0)
    return out


def boundary_distance(positions, island, count, edges, lengths, edge_face_count):
    """
    0 on the island's open edge, 1 at its interior maximum.

    Returns (field, closed_islands). A closed island (a receptacle with no open
    edge) has no source, so its field is all-infinite. Flat 1.0 means "no
    crease", which is right -- there is no edge there to engrave. The caller
    decides whether to mention it.
    """
    boundary_edges = edges[edge_face_count == 1]
    sources = np.unique(boundary_edges.reshape(-1)) if boundary_edges.size else np.array([], dtype=np.int32)

    dist = multi_source_geodesic(len(positions), edges, lengths, sources)
    result = normalize_per_island(dist, island, count)

    closed = []
    for i in range(count):
        mask = island == i
        if not np.isfinite(dist[mask]).any():
            result[mask] = 1.0
            closed.append(i)
    return result, closed


# --------------------------------------------------------------------------
# Occlusion
# --------------------------------------------------------------------------

# Cutoff for the cavity search, as a fraction of the bloom's radial extent.
# Short on purpose: it makes the field LOCAL, so it reads as a throat shadow and
# as separation between overlapping whorls, rather than as a smooth "distance
# from the middle of the flower" that the depth-lift term already provides.
AO_DIST = 0.22
AO_SAMPLES = 128
AO_SETS = 16


def _rotation_from(seed):
    """Deterministic rotation matrix. Same bloom on every machine, no RNG state."""
    # Three fixed irrational-ish frequencies; any consistent hash would do.
    a = (np.sin(seed * 12.9898) * 43758.5453) % 1.0 * 2.0 * np.pi
    b = (np.sin(seed * 78.2330) * 12345.6789) % 1.0 * 2.0 * np.pi
    c = (np.sin(seed * 39.4260) * 24634.6345) % 1.0 * 2.0 * np.pi
    ca, sa, cb, sb, cc, sc = np.cos(a), np.sin(a), np.cos(b), np.sin(b), np.cos(c), np.sin(c)
    rz = np.array([[ca, -sa, 0.0], [sa, ca, 0.0], [0.0, 0.0, 1.0]])
    ry = np.array([[cb, 0.0, sb], [0.0, 1.0, 0.0], [-sb, 0.0, cb]])
    rx = np.array([[1.0, 0.0, 0.0], [0.0, cc, -sc], [0.0, sc, cc]])
    return rz @ ry @ rx


def _fibonacci_sphere(n):
    """n roughly-equidistant directions on the unit sphere."""
    i = np.arange(n, dtype=np.float64) + 0.5
    phi = np.arccos(1.0 - 2.0 * i / n)
    theta = np.pi * (1.0 + 5.0**0.5) * i
    return np.stack(
        [np.cos(theta) * np.sin(phi), np.sin(theta) * np.sin(phi), np.cos(phi)], axis=1
    )


def direction_sets(samples=AO_SAMPLES, sets=AO_SETS):
    """`sets` independently-rotated copies of one Fibonacci sphere."""
    base = _fibonacci_sphere(samples)
    return [base @ _rotation_from(k + 1).T for k in range(sets)]


def ambient_occlusion(
    positions, tris, samples=AO_SAMPLES, max_dist_frac=AO_DIST, sets=AO_SETS, progress=None
):
    """
    Orientation-free, distance-weighted cavity occlusion per vertex. 0 open, 1 buried.

    Orientation-free is forced, not stylistic. The renderer ships no NORMAL
    attribute -- it derives normals per fragment from screen-space derivatives
    and flips them on gl_FrontFacing -- so occlusion baked about a stored normal
    would be wrong on every back-facing fragment, and a petal is a zero-thickness
    sheet whose "outward" side is whatever the modelling happened to wind.

    DISTANCE-WEIGHTED, not binary visibility. Measured on the real bloom, binary
    full-sphere occlusion has a median of 0.88-1.00 at every cutoff distance: a
    vertex on a sheet inside a dense bloom blocks nearly the whole sphere, so the
    field saturates to a near-constant and carries no information. Accumulating
    `1 - t/maxd` per hit instead gives a real distribution (p2 0.06 / p50 0.70 /
    p98 0.95 at the default cutoff) and cuts sampling variance at the same count.

    Returns float32[nv] in [0,1]. Rotation-invariant, so it does not matter
    whether it runs before or after the axis conversion.
    """
    # Imported here, not at module scope, so the rest of this module stays
    # importable outside Blender.
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree

    nv = len(positions)
    ao = np.zeros(nv, dtype=np.float64)
    if nv == 0 or len(tris) == 0:
        return ao.astype(np.float32)

    extent = float(np.linalg.norm(positions, axis=1).max())
    if extent <= 0:
        return ao.astype(np.float32)
    maxd = max_dist_frac * extent
    eps = 1e-4 * extent

    tree = BVHTree.FromPolygons(
        [Vector(p) for p in positions.tolist()],
        [tuple(int(i) for i in t) for t in tris.tolist()],
        all_triangles=True,
    )

    # Pre-wrapped so the inner loop allocates nothing. Indexing the sets by
    # vertex means neighbours use decorrelated directions, which turns residual
    # sampling variance into something the dither can absorb instead of a
    # coherent pattern.
    wrapped = [
        [(Vector(d), Vector(d) * eps) for d in s.tolist()] for s in direction_sets(samples, sets)
    ]
    inv_maxd = 1.0 / maxd
    step = max(1, nv // 10)

    for v in range(nv):
        origin = Vector(positions[v].tolist())
        acc = 0.0
        for direction, nudge in wrapped[v % sets]:
            # The origin MUST be pushed off the surface along the ray. ray_cast
            # reports only the FIRST hit, so casting from the vertex itself hits
            # one of its own incident triangles at t~0 on every single ray --
            # measured, 128 of 128 -- and rejecting those on distance then throws
            # the whole ray away rather than looking past them. The field comes
            # back identically zero, which reads as "no occlusion anywhere"
            # rather than as an error.
            hit = tree.ray_cast(origin + nudge, direction, maxd)
            # (location, normal, index, distance); the distance test is a
            # backstop for rays running nearly tangent to the sheet.
            if hit[0] is not None and hit[3] > eps:
                acc += 1.0 - hit[3] * inv_maxd
        ao[v] = acc
        if progress is not None and v % step == 0:
            progress(v, nv)

    ao /= samples
    return np.clip(ao, 0.0, 1.0).astype(np.float32)


def quantize_ao(ao, bits=6):
    """
    Pack occlusion into a uint8 at `bits` of real precision.

    Six bits is 64 levels. The print's screen resolves at most 256 tone levels
    (one byte; it was 64 under the original Bayer 8x8), and occlusion is one
    term among several before the tone window, so 64 steps are below what the
    print can show. Dropping the low bits roughly halves what the new byte
    plane costs after meshopt.

    OCCLUSION, not openness, so that 0 means "unoccluded" and therefore means
    "no effect". Every _ROSE.w written before this existed is zero, so a stale
    rose.glb renders exactly as it did rather than turning the bloom black.
    """
    levels = (1 << bits) - 1
    return (np.round(np.clip(ao, 0.0, 1.0) * levels).astype(np.uint8) * (255 // levels)).astype(np.uint8)


# --------------------------------------------------------------------------
# Blender datablock readers (duck-typed; this module never imports bpy)
# --------------------------------------------------------------------------


def base_mask_from(obj, mesh, group=BASE_GROUP):
    """Boolean per-vertex mask of the `Base` vertex group, or None if unpainted."""
    vertex_group = obj.vertex_groups.get(group)
    if vertex_group is None:
        return None

    gi = vertex_group.index
    mask = np.zeros(len(mesh.vertices), dtype=bool)
    for v in mesh.vertices:
        for g in v.groups:
            if g.group == gi and g.weight > 0.5:
                mask[v.index] = True
                break
    return mask


def mesh_arrays(mesh):
    """
    Positions and edges off a mesh datablock, as numpy.

    Note this reads `mesh.vertices`, which is the BASE mesh -- correct for the
    bake (which harvests an evaluated copy) and for island-finding, but NOT for
    reading a shape key's geometry. For that, read key_blocks[name].data.
    """
    nv = len(mesh.vertices)
    co = np.empty(nv * 3, dtype=np.float32)
    mesh.vertices.foreach_get("co", co)

    ne = len(mesh.edges)
    edges = np.empty(ne * 2, dtype=np.int32)
    mesh.edges.foreach_get("vertices", edges)

    return co.reshape(nv, 3), edges.reshape(ne, 2)


def edge_lengths(positions, edges):
    return np.linalg.norm(positions[edges[:, 0]] - positions[edges[:, 1]], axis=1)


def islands_from_mesh(mesh):
    """(island, count, edges, positions) off a base mesh, ordered inside-out."""
    positions, edges = mesh_arrays(mesh)
    island = find_islands(len(positions), edges)
    count = int(island.max()) + 1 if island.size else 0
    island = order_islands_inside_out(island, positions, count)
    return island, count, edges, positions
