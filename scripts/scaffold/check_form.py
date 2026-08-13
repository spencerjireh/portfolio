"""
Form probe for the generator. No Blender, no bake, ~200ms.

    uv run --no-project python scripts/scaffold/check_form.py

Reports the numbers that decide whether the bloom reads as a rose, so HEART and
WHORLS can be iterated against arithmetic instead of against a two-minute bake
and a browser reload.

The one that matters most is TIP Z. A hybrid tea is a nested cone: the spiral
eye stands highest, and each whorl must top out BELOW the level inside it, by
clear air. When levels share a tip height their petals are coplanar, and
coplanar petals can only read as blades radiating from a point -- the
starburst. Gaps under ~0.05 merge tonally once the dither has had its way.

Since the petals carry decorrelated per-parameter jitter, every check here runs
over ALL petals and reports worst cases -- a single "representative" petal
stopped being representative the day the jitter became naturalistic.
"""

import math
import os
import sys
import types

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# The generator imports bpy at module scope but only USES it inside main(), so a
# stub is enough to get at the pure geometry.
sys.modules.setdefault("bpy", types.ModuleType("bpy"))

import make_rose_blend as gen  # noqa: E402


def island_stats(verts):
    """(max radius, max z, min z) for one island's vertices."""
    max_r = max(math.hypot(v[0], v[1]) for v in verts)
    zs = [v[2] for v in verts]
    return max_r, max(zs), min(zs)


def mean(xs):
    return sum(xs) / len(xs)


def cv(xs):
    """Coefficient of variation -- std/mean. The raggedness number."""
    m = mean(xs)
    var = sum((x - m) ** 2 for x in xs) / len(xs)
    return math.sqrt(var) / m if m else 0.0


def spiral_probe():
    """Nominal spiral surface quantities (wave and end envelopes excluded)."""
    print("  -- heart spiral " + "-" * 46)
    segs = [gen.build_heart_segment(s, furled=False) for s in range(gen.N_HEART_SEGMENTS)]
    all_verts = [v for verts, _, _ in segs for v in verts]
    peak = max(v[2] for v in all_verts)
    reach = max(math.hypot(v[0], v[1]) for v in all_verts)
    sizes = [f"{len(verts)}v/{sum(len(f) - 2 for f in faces)}t" for verts, faces, _ in segs]
    print(f"  turns {gen.HEART['turns']}, segments {gen.N_HEART_SEGMENTS}: " + " ".join(sizes))
    print(f"  peak z {peak:+.3f}   outer reach {reach:.3f}")

    # Turn clearance at matched theta: the top edge of every turn must stay
    # radially INSIDE the next turn out (no piercing) while its reach still
    # exceeds the next turn's bottom radius (no sight-line gap -- imbricate).
    turns = gen.HEART["turns"]
    worst_gap = None
    worst_pierce = None
    n = 48
    for i in range(n + 1):
        u = i / n * (1.0 - 1.0 / turns)
        u2 = u + 1.0 / turns
        r1, zb1, h1, t1 = gen.heart_frame(u)
        r2, zb2, h2, t2 = gen.heart_frame(u2)
        phi1 = t1 + gen.HEART["curve1"] * gen.smoothstep((u - 0.5) / 0.5)
        phi2 = t2 + gen.HEART["curve1"] * gen.smoothstep((u2 - 0.5) / 0.5)
        # Worst-case free-edge wave (peak wf is ~1.2 before the radial scale)
        # can pull the rim short of its nominal reach; the shingle must survive.
        wave1 = gen.HEART["wave_amp"] * h1 * 1.2 * (0.35 + 0.65 * u)
        reach1 = r1 + math.sin(phi1) * h1 * 1.0 - math.sin(phi1) * wave1
        reach2 = r2 + math.sin(phi2) * h2
        shingle = reach1 - r2  # >0: inner turn's rim overlaps outer's base
        pierce = reach1 - reach2  # >0: inner rim outside outer rim entirely
        if worst_gap is None or shingle < worst_gap:
            worst_gap = shingle
        if worst_pierce is None or pierce > worst_pierce:
            worst_pierce = pierce
    gap_flag = "  <-- SIGHT-LINE GAP between turns" if worst_gap < 0 else ""
    pierce_flag = "  <-- INNER TURN PIERCES OUTER RIM" if worst_pierce > 0 else ""
    print(f"  shingle min {worst_gap:+.3f} (want > 0){gap_flag}")
    print(f"  pierce  max {worst_pierce:+.3f} (want < 0){pierce_flag}")
    return peak


def whorl_probe(spiral_peak):
    """Mean tip level is the invariant -- the starburst came from whorls
    coplanar ON AVERAGE. Individual petals interleaving across the boundary is
    naturalistic and fine; whole levels merging is not. `interleave` reports
    how deep the worst petal reaches into the level inside it, for the eye."""
    print("\n  -- whorls (all petals) " + "-" * 39)
    print("   w  n    tip z min/mean/max      tip r min/max   mean gap  interleave")
    prev_mean = spiral_peak
    prev_min = spiral_peak
    prev_label = "spiral peak"
    start = 0
    for w, whorl in enumerate(gen.WHORLS):
        tips_z = []
        tips_r = []
        for k in range(whorl["count"]):
            verts, _ = gen.build_petal(
                gen.petal_params(start + k, furled=False), gen.rand((start + k) * 5.3) * 3.0
            )
            max_r, max_z, _ = island_stats(verts)
            tips_z.append(max_z)
            tips_r.append(max_r)
        mean_gap = prev_mean - mean(tips_z)
        interleave = prev_min - max(tips_z)
        flag = ""
        if mean_gap < 0.05:
            flag = f"  <-- TOO CLOSE to {prev_label}, reads as one plane"
        print(
            f"  {w:2d} {whorl['count']:2d}   {min(tips_z):+.3f}/{mean(tips_z):+.3f}/{max(tips_z):+.3f}"
            f"   {min(tips_r):.3f}/{max(tips_r):.3f}    {mean_gap:+.3f}   {interleave:+.3f}{flag}"
        )
        prev_mean = mean(tips_z)
        prev_min = min(tips_z)
        prev_label = f"whorl {w}"
        start += whorl["count"]


def raggedness_probe():
    print("\n  -- silhouette raggedness " + "-" * 37)
    w = len(gen.WHORLS) - 1
    start = sum(x["count"] for x in gen.WHORLS[:w])
    count = gen.WHORLS[w]["count"]
    reach = []
    for k in range(count):
        verts, _ = gen.build_petal(
            gen.petal_params(start + k, furled=False), gen.rand((start + k) * 5.3) * 3.0
        )
        reach.append(island_stats(verts)[0])
    azimuths = sorted(a % (2.0 * math.pi) for a in gen.whorl_azimuths(w))
    gaps = [azimuths[i + 1] - azimuths[i] for i in range(len(azimuths) - 1)]
    gaps.append(2.0 * math.pi - azimuths[-1] + azimuths[0])
    reach_cv = cv(reach)
    flag = "  <-- TOO EVEN, silhouette will read as a circle" if reach_cv < 0.10 else ""
    print(f"  guard reach CV   {reach_cv:.3f} (want >= 0.10){flag}")
    print(f"  guard gap CV     {cv(gaps):.3f}   gaps {min(gaps):.2f}..{max(gaps):.2f} rad")


def jitter_probe():
    """Min/max of every jittered parameter -- catches a sign error making a
    negative width long before the browser does."""
    print("\n  -- jitter ranges (all petals) " + "-" * 32)
    keys = ["length", "width", "lean", "reflex", "cup", "curl", "margin_roll", "radius", "roll"]
    lo = {k: float("inf") for k in keys}
    hi = {k: float("-inf") for k in keys}
    for i in range(gen.N_PETALS):
        p = gen.petal_params(i, furled=False)
        for k in keys:
            lo[k] = min(lo[k], p[k])
            hi[k] = max(hi[k], p[k])
    for k in keys:
        bad = "  <-- NEGATIVE" if k in ("length", "width") and lo[k] <= 0 else ""
        print(f"  {k:12s} {lo[k]:+.3f} .. {hi[k]:+.3f}{bad}")


def main():
    spiral_peak = spiral_probe()
    whorl_probe(spiral_peak)
    raggedness_probe()
    jitter_probe()

    # Whole-bloom silhouette, which is what the fit solve bounds against.
    open_verts, faces, _, base_indices = gen.build_bloom(furled=False)
    furled_verts, faces_check, _, base_check = gen.build_bloom(furled=True)
    zs = [v[2] for v in open_verts]
    shift = -(min(zs) + max(zs)) * 0.5
    centred = [(v[0], v[1], v[2] + shift) for v in open_verts]
    radial = max(math.hypot(v[0], v[1]) for v in centred)
    axial = max(abs(v[2]) for v in centred)
    tris = sum(len(f) - 2 for f in faces)
    islands = gen.N_HEART_SEGMENTS + gen.N_PETALS

    print("\n  -- whole bloom " + "-" * 47)
    print(f"  vertices    {len(open_verts):,}  (budget ~28,000)")
    print(f"  triangles   {tris:,}  (warn 40,000, error 55,000)")
    print(f"  islands     {islands}  ({gen.N_HEART_SEGMENTS} heart + {gen.N_PETALS} petals)")
    print(f"  radial      {radial:.3f}   axial {axial:.3f}   ratio {axial / radial:.3f}")
    print(f"  Base group  {len(base_indices):,} verts (heart attachment)")
    print(f"  furled      {len(furled_verts):,} verts (must equal open)\n")

    if len(open_verts) != len(furled_verts):
        raise SystemExit("  POSES DISAGREE ON VERTEX COUNT -- the morph would be meaningless")
    if faces != faces_check:
        raise SystemExit("  POSES DISAGREE ON TOPOLOGY -- the morph would be meaningless")
    if base_indices != base_check:
        raise SystemExit("  POSES DISAGREE ON THE BASE GROUP")
    heart_verts = sum(
        len(gen.build_heart_segment(s, furled=False)[0]) for s in range(gen.N_HEART_SEGMENTS)
    )
    if base_indices and (min(base_indices) < 0 or max(base_indices) >= heart_verts):
        raise SystemExit("  BASE GROUP INDEXES OUTSIDE THE HEART SEGMENTS")


if __name__ == "__main__":
    main()
