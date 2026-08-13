"""
Derive the `Furled` bud from whatever is sculpted as `Basis`.

Hand-sculpting 40 petal islands is a day's work. Hand-sculpting the SAME 40
petals a second time, closed into a bud, with vertex correspondence intact, is
not work anyone should do. So the bud is derived: each island gets swung upright
about its own attachment, drawn in toward the axis and lifted. Because that
moves the same vertices rather than making new ones, correspondence is exact and
free, which is the property rose-spec.md rules 14-17 are really about.

Two layers, deliberately split:

  compute_furled(...)   pure numpy. No bpy, no I/O. This is the algorithm, and
                        it is testable without Blender.
  rebuild_furled(obj)   the Blender datablock work: read Basis, call the above,
                        replace the Furled key. Raises FurlError; never prints.

Three shells sit on top -- the add-on operator, a headless CLI, and Blender's
Text Editor -- and all of them are thin.

The transform is intentionally NOT a model of what a bud is. It is five
intelligible numbers that rebuild in well under a second, so the shape gets
found by dragging sliders with Furled.value at 1, not by deriving a formula.
"""

import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rose_mesh  # noqa: E402

BASIS_KEY = "Basis"
FURLED_KEY = "Furled"
NOFURL_GROUP = "NoFurl"

DEFAULTS = {
    # How much of a petal's own lean it KEEPS when closed, plus a floor. The
    # proportional form is what makes this survive an arbitrary sculpt: a petal
    # you modelled more upright automatically moves less, and the sepals -- which
    # measure ~129 degrees, well past horizontal -- swing furthest without anyone
    # having to classify them.
    #
    # Do NOT replace this with a whorl lookup keyed on attachment radius. Measured
    # on the scaffold, the five sepals sit at r/S 0.114-0.122, interleaved BETWEEN
    # whorl 3 (0.094-0.101) and whorl 4 (0.145-0.156). A radius classifier files
    # them as petals and closes them like petals.
    "lean_keep": 0.18,
    "lean_bias": 0.10,
    # 0 is a rigid hinge, which preserves each petal's sculpted shape exactly.
    # Above 0 the rotation grows along the petal so the tip un-reflexes, which is
    # what a bud actually does -- but a position-varying rotation about a fixed
    # point shears neighbour distances, so at large bend*phi the margin visibly
    # stretches. Low by default; phi_max is the backstop.
    "bend": 0.35,
    # Radial draw-in as a TRANSLATION, never a scale. A radial scale narrows the
    # petals near the axis and widens the ones far out, quietly distorting the
    # sculpt. Measured furled/open anchor-radius ratio on the scaffold: median
    # 0.671, range 0.51-0.82.
    "draw_in": 0.55,
    "z_keep": 0.55,
    "z_bias": 0.06,
    # Twist about the petal's own arm. The most likely thing to look broken, and
    # the bud is on screen for 2.6 seconds. Off unless you go looking for it.
    "roll": 0.0,
    "phi_max": 2.2,
    # Below this azimuthal coherence an island wraps the spin axis and has no
    # meaningful "outward", so there is nothing to swing. Measured: receptacle
    # 0.13, every petal and sepal 0.84-1.00. The margin is enormous.
    "coherence_min": 0.35,
}


class FurlError(Exception):
    """Something about the file is wrong. The message is for a human."""


def _unit(v, fallback):
    n = float(np.linalg.norm(v))
    return np.asarray(v, dtype=np.float64) / n if n > 1e-12 else np.asarray(fallback, dtype=np.float64)


def _rodrigues(points, axis, angles):
    """Rotate each point about `axis` (through the origin) by its own angle."""
    k = np.asarray(axis, dtype=np.float64)
    c = np.cos(angles)[:, None]
    s = np.sin(angles)[:, None]
    cross = np.cross(np.broadcast_to(k, points.shape), points)
    dot = (points @ k)[:, None]
    return points * c + cross * s + k[None, :] * dot * (1.0 - c)


def azimuthal_coherence(points):
    """|mean(e^{i*az})|. 1 = a narrow wedge, 0 = wraps the axis."""
    az = np.arctan2(points[:, 1], points[:, 0])
    return float(np.hypot(np.cos(az).mean(), np.sin(az).mean()))


def petal_frame(points, rim, sources):
    """
    (anchor, radial, hinge, tip, lean) for one island, all in Blender space.

    The tip is the CENTROID of the rim>0.9 band, not the farthest vertex. Measured
    across the seven petals of one whorl -- which are the same petal jittered, so
    they should agree -- the extremal tip spreads their measured lean over 10.3
    degrees while the rim-band centroid spreads it over 1.8. Averaging across the
    petal's width is what stops a rolled or cusped margin dragging the estimate
    into one lateral corner.
    """
    anchor = points[sources].mean(axis=0) if len(sources) else points.mean(axis=0)
    radial = _unit([anchor[0], anchor[1], 0.0], _unit([points[:, 0].mean(), points[:, 1].mean(), 0.0], [1.0, 0.0, 0.0]))

    # Positive rotation about this axis lifts an outward-pointing petal toward
    # vertical. Check, because getting the sign backwards makes a bud that
    # explodes outward and reads as a modelling mistake rather than a bug:
    # for radial = +X, cross(X, Z) = -Y, and rotating +X about -Y by phi gives
    # X*cos(phi) + Z*sin(phi). Up. Correct.
    hinge = _unit(np.cross(radial, [0.0, 0.0, 1.0]), [0.0, 1.0, 0.0])

    band = rim > 0.9
    if band.sum() < 3:
        band = rim > 0.7
    if band.sum() < 1:
        band = rim >= rim.max()
    tip = points[band].mean(axis=0)

    arm = tip - anchor
    lean = float(np.arctan2(float(arm @ radial), float(arm[2])))
    return anchor, radial, hinge, tip, lean


def compute_furled(positions, island, count, rim, params=None, mask=None):
    """
    Positions of the closed bud, plus a per-island report.

    `positions` is the OPEN pose (Basis). `mask` optionally restricts which
    islands move -- islands outside it come through untouched, which is how
    hand-fixed petals survive a re-run.
    """
    p = dict(DEFAULTS)
    if params:
        p.update({k: v for k, v in params.items() if k in DEFAULTS})

    out = positions.astype(np.float64).copy()
    scale = float(np.linalg.norm(positions, axis=1).max()) or 1.0
    report = []

    for i in range(count):
        idx = np.nonzero(island == i)[0]
        if idx.size < 3:
            report.append({"island": i, "skipped": "fewer than 3 vertices"})
            continue
        if mask is not None and not mask[i]:
            report.append({"island": i, "skipped": "not selected"})
            continue

        pts = positions[idx].astype(np.float64)
        coherence = azimuthal_coherence(pts)
        if coherence < p["coherence_min"]:
            report.append({"island": i, "skipped": f"wraps the axis (coherence {coherence:.2f})"})
            continue

        island_rim = rim[idx].astype(np.float64)
        sources = np.nonzero(island_rim <= island_rim.min() + 1e-6)[0]
        anchor, radial, hinge, _tip, lean = petal_frame(pts, island_rim, sources)

        target = p["lean_bias"] + p["lean_keep"] * lean
        phi = float(np.clip(lean - target, 0.0, p["phi_max"]))

        # Rotation grows along the petal when bend > 0; constant when bend == 0.
        ramp = island_rim * island_rim * (3.0 - 2.0 * island_rim)
        weight = 1.0 + p["bend"] * (ramp - 1.0)

        local = pts - anchor
        local = _rodrigues(local, hinge, phi * weight)

        if p["roll"] != 0.0:
            arm = _unit(_tip - anchor, [0.0, 0.0, 1.0])
            local = _rodrigues(local, arm, p["roll"] * island_rim)

        moved = local + anchor
        anchor_r = float(np.hypot(anchor[0], anchor[1]))
        moved[:, 0] += radial[0] * (p["draw_in"] - 1.0) * anchor_r
        moved[:, 1] += radial[1] * (p["draw_in"] - 1.0) * anchor_r
        moved[:, 2] += (p["z_keep"] - 1.0) * anchor[2] + p["z_bias"] * scale

        out[idx] = moved
        report.append(
            {
                "island": i,
                "lean_deg": np.degrees(lean),
                "phi_deg": np.degrees(phi),
                "coherence": coherence,
                "anchor_r": anchor_r / scale,
            }
        )

    return out.astype(np.float32), report


# --------------------------------------------------------------------------
# Blender side
# --------------------------------------------------------------------------


def _key_positions(key_block, nv):
    co = np.empty(nv * 3, dtype=np.float32)
    key_block.data.foreach_get("co", co)
    return co.reshape(nv, 3)


def read_basis(obj):
    """
    The Basis key's geometry, and the checks that make reading it meaningful.

    Reads key_blocks[Basis].data, NOT mesh.vertices. With a shape key active,
    edits go to that key and mesh.vertices can be stale relative to Basis -- so
    the obvious read gives a plausible wrong answer rather than an error.
    """
    mesh = obj.data
    keys = mesh.shape_keys
    if keys is None or not keys.key_blocks:
        raise FurlError(
            f"'{obj.name}' has no shape keys. Sculpt the open bloom first; it becomes '{BASIS_KEY}'."
        )
    if keys.key_blocks[0].name != BASIS_KEY:
        raise FurlError(
            f"shape key 0 is '{keys.key_blocks[0].name}', expected '{BASIS_KEY}'. "
            f"'{BASIS_KEY}' must be the OPEN pose."
        )
    extra = [kb.name for kb in keys.key_blocks if kb.name not in (BASIS_KEY, FURLED_KEY)]
    if extra:
        raise FurlError(
            f"extra shape keys {extra}. rose-spec.md rule 14 allows exactly "
            f"['{BASIS_KEY}', '{FURLED_KEY}']; remove them by hand rather than "
            "having this tool guess which to discard."
        )
    return _key_positions(keys.key_blocks[BASIS_KEY], len(mesh.vertices))


def island_selection_mask(obj, island, count):
    """Which islands have at least one selected vertex."""
    mesh = obj.data
    sel = np.empty(len(mesh.vertices), dtype=bool)
    mesh.vertices.foreach_get("select", sel)
    mask = np.zeros(count, dtype=bool)
    if sel.any():
        mask[np.unique(island[sel])] = True
    return mask


def nofurl_mask(obj, island, count):
    """Islands the user has explicitly excluded via the NoFurl vertex group."""
    painted = rose_mesh.base_mask_from(obj, obj.data, NOFURL_GROUP)
    if painted is None or not painted.any():
        return None
    excluded = np.zeros(count, dtype=bool)
    excluded[np.unique(island[painted])] = True
    return excluded


def build(obj, params=None, only_selected=False):
    """Compute the bud without touching the file. Returns (positions, report)."""
    mesh = obj.data
    basis = read_basis(obj)

    _, edges = rose_mesh.mesh_arrays(mesh)
    island = rose_mesh.find_islands(len(basis), edges)
    count = int(island.max()) + 1 if island.size else 0
    island = rose_mesh.order_islands_inside_out(island, basis, count)

    lengths = rose_mesh.edge_lengths(basis, edges)
    base_mask = rose_mesh.base_mask_from(obj, mesh)
    rim = rose_mesh.rim_distance(basis, island, count, edges, lengths, base_mask)

    mask = None
    if only_selected:
        mask = island_selection_mask(obj, island, count)
    excluded = nofurl_mask(obj, island, count)
    if excluded is not None:
        mask = ~excluded if mask is None else (mask & ~excluded)

    furled, report = compute_furled(basis, island, count, rim, params, mask)
    return furled, report, count


def rebuild_furled(obj, params=None, only_selected=False, write=True):
    """
    Replace the `Furled` shape key with one derived from `Basis`.

    Idempotent: it reads Basis and the parameters, never the existing Furled, so
    re-running is a fixed point rather than an accumulation. `write=False` gives
    the same computation with no mutation, for a --check run.

    Caller is responsible for being in Object mode -- in Edit or Sculpt mode the
    live BMesh has not been flushed to obj.data and every read here is stale.
    """
    furled, report, count = build(obj, params, only_selected)
    mesh = obj.data
    keys = mesh.shape_keys

    existing = keys.key_blocks.get(FURLED_KEY)
    drift = None
    if existing is not None:
        previous = _key_positions(existing, len(mesh.vertices))
        drift = float(np.abs(furled - previous).max())

    if write:
        keep_value = existing.value if existing is not None else 0.0
        if existing is not None:
            obj.shape_key_remove(existing)
        block = obj.shape_key_add(name=FURLED_KEY, from_mix=False)
        block.data.foreach_set("co", furled.ravel())
        block.value = keep_value
        obj.active_shape_key_index = 0
        mesh.update()

    moved = [r for r in report if "skipped" not in r]
    return {
        "islands": count,
        "moved": len(moved),
        "skipped": [r for r in report if "skipped" in r],
        "drift": drift,
        "shared": mesh.users > 1,
        "report": report,
    }
