"""
THE GENERATOR. rose.blend is this script's output and this script is the
source of truth -- the hand sculpt the pipeline was originally built for never
happened, and on this branch the bloom is authored here, in code.

    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
        -P scripts/scaffold/make_rose_blend.py -- --out rose.blend --force

It still REFUSES to overwrite an existing rose.blend without --force, because
mid-iteration the file on disk may hold a tuned state you have not committed,
and `*.blend1` is gitignored so Blender's own backup will not save you.

Everything it emits obeys the spec the bake enforces: one object named Rose,
transforms applied, every island a separate loose part sharing no vertices with
its neighbours, five PLATE_* material slots with exactly one per island, a
`Base` vertex group marking the heart segments' attachment, and exactly two
shape keys -- Basis (open) and Furled (bud).

Form notes, since these are the decisions that matter more than the code:

  The heart is a WOUND SPIRAL STRIP, not petals. Independent petals placed by
  formula cannot make a rose's eye: the defining cue is a spiral of
  overlapping edges seen end-on, and overlap between independent petals is a
  coincidence of parameters, not a property. A continuous ribbon wound around
  the axis has that overlap by construction. It is cut into islands so the
  pipeline still sees "petals", with an angular overlap between consecutive
  segments so there is no radial sight-line through the heart.

  Whorl progression. Outward from the spiral, petals lengthen, broaden, lean
  over and reflex -- the tip rolls back under, which is the single strongest
  cue that this is a flower rather than a rosette. Cupping falls off as they
  open.

  No two petals alike. Every placement and shape parameter carries its own
  independent hash: correlated jitter (one hash driving width AND recurve AND
  radius) makes petals that vary together, which reads as clones of a wobbly
  template rather than as individuals.

  Budget. Broad forms and hard folds, no micro-detail: at ~400 dots across
  through five flat inks, fine surface texture becomes noise, not detail.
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
#   cup     how far the midline stands proud of the margins, IN HALF-WIDTHS
#   curl    asymmetric inward roll -- one margin tucks under, in half-widths
#   margin  backward roll of the side edges near the apex, in half-widths
#
# THE RULE THIS TABLE EXISTS TO SATISFY: tip height must fall MONOTONICALLY
# outward -- spiral heart first, then whorl by whorl -- with clear air between
# each. A hybrid tea's heart is a nested cone. Run
# `uv run --no-project python scripts/scaffold/check_form.py` after any edit
# here -- it prints the tip heights and flags whorls that have collapsed onto
# one plane, in about 200ms, without Blender.
#
# The two innermost petal whorls (6 + 8 petals) were REPLACED by the HEART
# spiral below. As discrete petals they always read as blades meeting at a
# point no matter how they were leaned, cupped or rolled -- overlap between
# independent petals is a coincidence of parameters, and the eye of a rose is
# nothing but overlap.
WHORLS = [
    # Steepened (lean 0.86 -> 0.68) so this whorl HUGS the spiral eye rather
    # than standing open around it -- the wash between eye and rim was these
    # petals' inner faces all catching the same tone at the same angle.
    dict(count=9, length=0.47, width=0.210, lean=0.68, recurve=0.46, start=0.70, radius=0.092, z=0.045, cup=0.78, curl=0.46, margin=0.06, roll=0.34),
    # Inserted whorl: the step from the eye-hugging row straight to the open
    # mid whorl left a broad tonal shelf with too few overlapping edges -- a
    # 37-petal bloom needs its petal count spent HERE, where the print shows
    # every margin.
    dict(count=9, length=0.54, width=0.240, lean=0.90, recurve=0.54, start=0.66, radius=0.120, z=0.018, cup=0.68, curl=0.32, margin=0.08, roll=0.22),
    # The mid-outer whorl carries the portrait: these are the petals a viewer
    # reads as "the big ones", so they get the width and the cup.
    dict(count=10, length=0.60, width=0.280, lean=1.00, recurve=0.62, start=0.62, radius=0.145, z=0.020, cup=0.66, curl=0.22, margin=0.10, roll=0.12),
    # Guard petals: a ROLLED FRINGE, not blades. Botanically the guards are the
    # largest petals, but in every chromolithograph they PRESENT small -- the
    # blade reflexes from just past the bowl's rim (start 0.38, recurve 1.05)
    # so the camera sees a rolled margin and a foreshortened strip, never the
    # full face. At start 0.55 half of each guard was a flat camera-facing
    # plane, and with the near-petal lens magnification the bottom guard
    # printed as an enormous blank tongue. They still CUP (the earlier lean
    # 1.56 flat-plate failure holds), and the length rises to keep the reach
    # the roll takes back.
    dict(count=9, length=0.66, width=0.290, lean=1.20, recurve=1.05, start=0.34, radius=0.195, z=-0.030, cup=0.44, curl=0.00, margin=0.20, roll=0.0),
]
N_PETALS = sum(w["count"] for w in WHORLS)

# The wound heart. One continuous ribbon spiralling out from the axis, cut into
# `segments` islands with an angular `overlap` so consecutive segments shingle
# like imbricate petals and there is no radial sight-line through the eye.
#
#   turns        revolutions from the axis to the handoff with WHORLS[0]
#   r0, r1       log-spiral radius of the ribbon's bottom edge, inner -> outer
#   z0, z1       bottom-edge height, inner -> outer (blends to WHORLS[0]'s z)
#   h0, h1       ribbon height along its own surface
#   tilt0, tilt1 outward lean of the ribbon from vertical (rad); near-zero
#                inside (wound shut), opening toward WHORLS[0]'s lean outside
#   curve1       extra outward lean accumulated by the TOP edge on the outer
#                turns -- the ribbon's free edge starts to reflex before the
#                discrete petals take over
#   wave_amp     free-edge waviness as a fraction of ribbon height; this is the
#                actual end-on cue -- overlapping crescent edges of UNEQUAL
#                height. A level spiral rim reads as a machined coil.
#   tuck         radial tuck (leading end) / flare (trailing end) at each cut,
#                so overlapped surfaces are separated, never coincident, and
#                every cut edge visibly slips under its predecessor
HEART = dict(
    turns=3.0,
    r0=0.012, r1=0.085,
    z0=0.162, z1=0.058,
    h0=0.375, h1=0.360,
    tilt0=0.06, tilt1=0.55,
    curve1=0.35,
    segments=6,
    overlap=math.radians(30.0),
    cols_per_rev=60,
    rows=8,
    wave_amp=0.13,
    tuck=0.006,
)
N_HEART_SEGMENTS = HEART["segments"]

# Plate slots. Order here is the slot order; the bake matches by name.
# Canonical order; see js/webgl/rose-params.ts and docs/rose-spec.md section 1.
# PLATE_CRIMSON has no islands assigned to it: crimson is painted per FRAGMENT
# by the wedge in shaders/rose.ts, from the petal's own midrib geometry. The
# slot exists so the bake's name check accepts the file and so a hand sculpt can
# assign it to a whole petal if that ever reads better.
PLATES = ["PLATE_ROSE", "PLATE_MADDER", "PLATE_SAGE", "PLATE_CRIMSON", "PLATE_BONE"]
SLOT = {name: i for i, name in enumerate(PLATES)}

# Viewport colours so the Blender viewport previews the actual separation.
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
            #
            # SCALED BY THE LOCAL HALF-WIDTH, which it was not originally, and
            # that was the largest single reason the bloom printed as a
            # starburst. As an absolute offset `cup` is unbounded by the petal
            # it is bending: at the old cup=0.58 a heart petal 0.14 wide bowed
            # 0.60 units off the axis -- 4.4x its own width -- so the innermost
            # whorl splayed out to the same radius as the guard petals instead
            # of closing into a cone. Relative to half-width, cup=1.0 means "the
            # midline stands one half-width proud of the margins", which is a
            # quantity a petal can actually have.
            bow = cup * half * (1.0 - t * t) * (0.35 + 0.65 * s)

            # One margin tucks under its neighbour and the other stays proud.
            # Every petal curls the SAME way, which is what makes the heart read
            # as a spiral seen end-on rather than as a ring of symmetric scoops.
            # `roll` alone cannot do this: it turns the whole cross-section
            # rigidly, so both margins rise together.
            curl = params["curl"] * half * ((t + 1.0) * 0.5) ** 2 * s

            # Cusped margin. Rose petals fold into discrete points rather than
            # gentle waves, so keep the sign of the sine and sharpen its
            # magnitude -- adjacent lobes fold opposite ways and meet at a
            # point. Confined to the outer margin, where a rose actually cusps.
            cusp_env = smoothstep((s - 0.45) / 0.55) * (abs(t) ** 2)
            sc = math.sin(t * math.pi * 1.5 + jitter_seed)
            cusp = math.copysign(abs(sc) ** 0.45, sc) * params["cusp"] * cusp_env

            # The side margins roll backward near the apex. `reflex` bends the
            # petal's whole centreline; nothing before this curled its EDGES,
            # and in every chromolithograph of a hybrid tea the outer petals
            # show a rolled margin against the sky. Opposite sign to the cup, so
            # it un-bowls the tip rather than deepening it.
            margin = -params["margin_roll"] * half * smoothstep((s - 0.55) / 0.45) * (t * t)

            off = bow + cusp + curl + margin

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


def heart_frame(u):
    """Spiral frame at global parameter u in [0, 1]: bottom-edge radius and
    height, ribbon height, outward lean. Radius is a genuine log spiral --
    constant growth per turn is what reads as "wound" seen end-on."""
    r = HEART["r0"] * (HEART["r1"] / HEART["r0"]) ** u
    z_b = lerp(HEART["z0"], HEART["z1"], u)
    h = lerp(HEART["h0"], HEART["h1"], u)
    tilt = lerp(HEART["tilt0"], HEART["tilt1"], smoothstep(u))
    return r, z_b, h, tilt


def heart_cuts():
    """Where the ribbon is cut into islands, in u. Interior cuts are jittered
    so the segment boundaries are not evenly spaced around the spiral."""
    n = HEART["segments"]
    ju = math.radians(10.0) / (2.0 * math.pi * HEART["turns"])
    cuts = [0.0]
    for i in range(1, n):
        cuts.append(i / n + ju * rand(700.0 + i * 3.1))
    cuts.append(1.0)
    return cuts


def build_heart_segment(seg, furled):
    """
    One island of the wound heart: a grid strip along the spiral.

    Returns (verts, faces, base_rows) where base_rows are the LOCAL indices of
    the bottom (v=0) edge, every column -- the attachment. They become the
    `Base` vertex group: the bake's radial-band inference assumes an island
    attaches at its point nearest the axis, and a ribbon arc attaches along its
    whole bottom edge, which spans a range of radii. Unpainted, the rim field
    would fan from one END of the arc and the breeze, rim ink and wedge would
    all key to the wrong axis.
    """
    cuts = heart_cuts()
    ov_u = HEART["overlap"] / (2.0 * math.pi * HEART["turns"])
    u_a = cuts[seg]
    u_b = min(1.0, cuts[seg + 1] + ov_u)
    span = u_b - u_a
    cols = max(6, round(HEART["cols_per_rev"] * HEART["turns"] * span))
    rows = HEART["rows"]

    verts = []
    base_rows = []
    for i in range(cols + 1):
        uu = i / cols
        u = u_a + span * uu
        r, z_b, h, tilt = heart_frame(u)
        if furled:
            # Same transform family as the discrete petals' furled branch, so
            # the bud closes as one mass. Near-identity on purpose: the eye is
            # wound shut in both poses.
            r *= 0.85
            z_b = z_b * 0.55 + 0.06
            h *= 0.95
        theta = 2.0 * math.pi * HEART["turns"] * u

        # Free-edge wave: two incommensurate frequencies plus hash noise, so
        # the rim never settles into a scallop the eye can count. Scaled DOWN
        # toward the axis -- the inner furl is wound tight and clean, and a
        # full-amplitude wave there can exceed the shingle margin between
        # turns and open a sight-line gap right at the eye.
        wf = (
            0.6 * math.sin(2.0 * math.pi * 5.3 * u + 1.7)
            + 0.4 * math.sin(2.0 * math.pi * 9.7 * u + 4.2)
            + 0.2 * rand(round(u * 180.0) * 2.3)
        ) * (0.35 + 0.65 * u)
        # Imbricate separation at the cuts: trailing 18% flares out, leading
        # 18% tucks in, so where two segments overlap in theta their surfaces
        # sit 2*tuck apart instead of coinciding.
        tuck = HEART["tuck"] * (smoothstep((uu - 0.82) / 0.18) - smoothstep((0.18 - uu) / 0.18))
        # Cut ends round off to ~80% height rather than tapering to a point --
        # a petal corner, not a spike, and no sight-line gap at the cut.
        env = 1.0 - 0.2 * (smoothstep((0.12 - uu) / 0.12) + smoothstep((uu - 0.88) / 0.12))

        ct, st = math.cos(theta), math.sin(theta)
        for j in range(rows + 1):
            v = j / rows
            # The top edge of the outer turns leans further out than the
            # bottom -- the ribbon's free edge starts to reflex.
            phi = tilt + HEART["curve1"] * smoothstep((u - 0.5) / 0.5) * v * v
            if furled:
                phi *= 0.45
            ln = v * h * env * (1.0 + HEART["wave_amp"] * wf * v**3)
            radial = r + math.sin(phi) * ln + tuck
            # Shallow inward bow mid-height: a flat ribbon shades like a flat
            # ribbon.
            radial -= 0.03 * h * v * (1.0 - v) * 4.0
            z = z_b + math.cos(phi) * ln
            verts.append((radial * ct, radial * st, z))
        base_rows.append(i * (rows + 1))

    faces = []
    for i in range(cols):
        for j in range(rows):
            a = i * (rows + 1) + j
            b = (i + 1) * (rows + 1) + j
            faces.append((a, b, b + 1, a + 1))
    return verts, faces, base_rows


def petal_index_to_whorl(index):
    """(whorl, position within it) for a flat petal index."""
    n = index
    for w, whorl in enumerate(WHORLS):
        if n < whorl["count"]:
            return w, n
        n -= whorl["count"]
    raise IndexError(index)


def whorl_azimuths(w):
    """
    Azimuths for every petal in whorl w: UNEVEN spacing from normalized
    cumulative weights, plus the golden-angle offset between whorls.

    Weights guarantee ordering -- the slots always sum to exactly 2*pi and no
    two petals can land on top of each other -- while making the scallop
    spacing visibly irregular, which independent per-petal jitter cannot
    promise. Strongest on the guard whorl, where the spacing IS the silhouette.

    The golden angle must not run per petal on top of the even step. Doing
    that adds 137.5 degrees to each petal's own 360/count, and at count=9 the
    sum is 177.5 -- so consecutive petals land almost exactly opposite each
    other and the whorl collapses into two clusters. The bloom printed as a
    bilateral pair of wings with the heart between them, which is a moth.
    Per WHORL it is fine, and it is what keeps whorl seams from stacking.
    """
    whorl = WHORLS[w]
    amp = 0.35 if w == len(WHORLS) - 1 else 0.20
    weights = [1.0 + amp * rand(101.0 + w * 37.0 + k * 7.7) for k in range(whorl["count"])]
    total = sum(weights)
    azimuths = []
    acc = 0.0
    for wt in weights:
        azimuths.append(2.0 * math.pi * (acc + 0.5 * wt) / total + GOLDEN_ANGLE * 1.7 * w)
        acc += wt
    return azimuths


def petal_params(index, furled):
    """
    One petal's placement, read off its whorl.

    The furled pose is the same petal swung upright and drawn in -- same grid,
    same length, same width, so the two poses correspond vertex for vertex.

    EVERY parameter carries its own hash. The old scheme drove width, recurve,
    reach and roll from ONE hash, so a wide petal was always also a far, rolled,
    recurved petal -- forty copies of a template with one slider wiggled, which
    is exactly what "the petals look cloned" means through a dither.
    """
    w, k = petal_index_to_whorl(index)
    whorl = WHORLS[w]
    guard = w == len(WHORLS) - 1

    def jit(channel):
        # The salt is TUNED, not arbitrary: sin-hash draws cluster, and a bad
        # salt hands every guard petal the same sign of jitter (measured sd
        # 0.32 with all nine positive at 47.59 after the whorl insert). Sweep
        # candidate salts offline for spread over the CURRENT guard indices
        # whenever the whorl layout changes petal numbering.
        return rand(index * 7.13 + channel * 83.47 + 9.7)

    azimuth = whorl_azimuths(w)[k]

    # Reach and length get extra range on the guard whorl -- petals of visibly
    # unequal reach are most of what keeps the silhouette off a circle, and
    # +-10% was not enough to see through a dither.
    length = whorl["length"] * (1.0 + (0.34 if guard else 0.18) * jit(1))
    width = whorl["width"] * (1.0 + 0.14 * jit(2))
    lean = whorl["lean"] * (1.0 + 0.12 * jit(3))
    recurve = whorl["recurve"] * (1.0 + 0.25 * jit(4))
    reflex_start = min(0.95, max(0.30, whorl["start"] + 0.06 * jit(5)))
    radius_scale = 1.0 + (0.30 if guard else 0.18) * jit(6)
    cup = whorl["cup"] * (1.0 + 0.30 * jit(8))
    curl = whorl["curl"] * (1.0 + 0.35 * jit(9))
    margin_roll = whorl["margin"] * (1.0 + 0.50 * jit(10))
    cusp = lerp(0.004, 0.026, w / (len(WHORLS) - 1)) * (1.0 + 0.40 * jit(11))
    base_z = whorl["z"] + 0.012 * jit(12)

    # A few guards droop -- by CURLING UNDER into the skirt, the way the
    # plates draw the bloom's bottom edge. The earlier version leaned them
    # toward the camera instead (+0.18), which broke the scallop but presented
    # even MORE flat petal face -- the exact thing the guard whorl must not do.
    if guard and rand(index * 15.9 + 2.2) > 0.55:
        lean += 0.06
        reflex_start = max(0.30, reflex_start - 0.10)
        recurve *= 1.15

    if furled:
        # A bud: everything swings upright and closes over the eye. Petals may
        # interpenetrate in here; nobody sees the inside of a bud. The furled
        # transform applies to the JITTERED values, so bud and bloom are the
        # same individual petal.
        lean = lean * 0.14 + 0.03
        recurve = recurve * 0.08
        radius = whorl["radius"] * 0.45
        base_z = base_z * 0.55 + 0.06
        cup = min(1.4, cup * 1.25)
        radius_scale = 1.0
    else:
        radius = whorl["radius"]

    return {
        "length": length,
        "width": width,
        "lean": lean,
        "reflex": recurve,
        "reflex_start": reflex_start,
        "cup": cup,
        "curl": curl,
        "margin_roll": margin_roll,
        "cusp": cusp,
        "radius": radius * radius_scale,
        "base_z": base_z,
        "azimuth": azimuth,
        # Inner petals are rolled hard about their own axis -- that twist IS the
        # furl. Without it the heart is a bundle of flat blades.
        "roll": whorl["roll"] * (1.0 if not furled else 1.3) + jit(7) * 0.20,
    }


def sepal_params(index, furled):
    """Sepals: narrow blades below the bloom. Reflexed down and back when open,
    closed up against the bud when furled.

    UNUSED -- build_bloom no longer emits a calyx; see the note there. Kept
    because re-adding it is one line, and the tuning below (reflex 58 degrees
    starting at 0.28, length against guard reach) was measured, not guessed.
    """
    a = index * (2.0 * math.pi / N_SEPALS) + 0.4
    j = rand(index * 17.3)
    if furled:
        lean = math.radians(28)
        reflex = math.radians(20)
        reflex_start = 0.40
        base_z = 0.02
    else:
        # Past 90 degrees, so they fall away below the bloom -- but only just.
        # At 118 degrees they dropped almost straight down and finished at 62%
        # of the guard petals' reach, entirely inside their shadow: sage printed
        # at 0.0% of the image, so the calyx the spec asks for was never on
        # screen at all. Shallower and longer puts the tips outside the
        # silhouette, where they can actually be seen against the void.
        lean = math.radians(102)
        # Heavily reflexed, and starting early. A sepal that only bends near its
        # tip is a straight blade, and whichever one happens to face the camera
        # projects as a vertical bar under the bloom -- which reads as a cut
        # stem. Curved over most of its length it reads as a sepal from any
        # angle, which matters because the specimen turns.
        reflex = math.radians(58)
        reflex_start = 0.28
        base_z = -0.040
    return {
        # Long enough to clear the guard whorl, short enough not to define the
        # silhouette themselves -- aim for ~85% of guard reach in check_form.
        "length": (0.62 if furled else 0.80) * (1.0 + 0.12 * j),
        # Narrow. At 0.085 they printed as thick green tongues hanging below the
        # bloom; a sepal is a thin pointed blade and should read as one.
        "width": 0.052 * (1.0 + 0.15 * j),
        "lean": lean,
        "reflex": reflex,
        "reflex_start": reflex_start,
        "cup": -0.55,  # sepals cup the other way
        "curl": 0.0,
        "margin_roll": 0.0,
        "cusp": 0.004,
        "radius": 0.10 if furled else 0.145,
        "base_z": base_z,
        "azimuth": a,
        "roll": j * 0.12,
    }


def build_receptacle(furled):
    """The hip below the bloom: a small closed-bottom cup, open at its rim.

    UNUSED, with sepal_params -- see the note in build_bloom.
    """
    rings = 8
    seg = 20
    verts = []
    top_z = 0.01 if not furled else 0.05
    for i in range(rings + 1):
        u = i / rings
        # A squat rounded urn, not a spike. The old profile tapered to a POINT
        # at its bottom over a span of 0.31, and at a 50-degree tilt with the
        # calyx opened out that printed as a green stalk holding the bloom up --
        # a cut stem, which this specimen does not have. It should read as the
        # swell the sepals spring from and nothing more.
        r = 0.130 * u**0.45
        z = lerp(-0.09, top_z, u**0.8)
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
    """Assemble every island into one vertex/face soup, with a plate per island.

    Returns (verts, faces, face_plate, base_indices). base_indices are the
    GLOBAL vertex indices of the heart segments' bottom edges, destined for the
    `Base` vertex group -- see build_heart_segment for why the heart cannot rely
    on the bake's radial-band attachment inference.
    """
    verts, faces, face_plate = [], [], []
    base_indices = []

    def add(island_verts, island_faces, plate):
        base = len(verts)
        verts.extend(island_verts)
        for f in island_faces:
            faces.append(tuple(base + i for i in f))
            face_plate.append(SLOT[plate])
        return base

    # The wound heart first, so the spiral islands are the innermost and the
    # bake's inside-out petal ordering starts at the eye.
    for s in range(N_HEART_SEGMENTS):
        v, fc, base_rows = build_heart_segment(s, furled)
        offset = add(v, fc, "PLATE_BONE")
        base_indices.extend(offset + b for b in base_rows)

    # EVERY island is bone, and the colour comes entirely from the wedge.
    #
    # The inner whorls used to be assigned flat madder and rose, which made the
    # heart one solid warm mass while every other petal was a red wedge fading
    # to white -- two different treatments in one bloom, and the centre read as a
    # blob rather than as petals. With one plate everywhere, each petal gets the
    # same base-to-margin gradient and the heart is dark because its petals
    # OVERLAP, not because it was painted a different colour.
    for i in range(N_PETALS):
        v, fc = build_petal(petal_params(i, furled), rand(i * 5.3) * 3.0)
        add(v, fc, "PLATE_BONE")

    # No calyx and no receptacle. They were modelled, and the sepals genuinely
    # cleared the guard petals -- but at this pose whichever sepal faced the
    # camera projected as a green bar below the bloom, which reads as a cut stem.
    # This specimen is a bloom alone, the way the rest of the page treats it: a
    # single plate, no stem, fixed forever. PLATE_SAGE now goes unused, which the
    # bake is happy with; the slot stays for a bloom that wants a calyx.
    return verts, faces, face_plate, base_indices


def main():
    argv = sys.argv
    args = argv[argv.index("--") + 1 :] if "--" in argv else []
    out = "rose.blend"
    force = "--force" in args
    for i, a in enumerate(args):
        if a == "--out" and i + 1 < len(args):
            out = args[i + 1]

    # Blender's save is unconditional and *.blend1 is gitignored, so without
    # this one stale shell-history recall silently erases whatever tuned state
    # is on disk but not in git.
    if os.path.exists(out) and not force:
        raise SystemExit(
            f"\n  refusing to overwrite {out}.\n\n"
            "  The file on disk may hold a tuned state that is not committed.\n"
            "  Pass --force to regenerate it from this script, or move it aside first:\n\n"
            f"      mv {out} {out}.discarded\n"
        )

    bpy.ops.wm.read_factory_settings(use_empty=True)

    open_verts, faces, face_plate, base_indices = build_bloom(furled=False)
    furled_verts, faces_check, _, base_check = build_bloom(furled=True)
    assert len(open_verts) == len(furled_verts), "poses disagree on vertex count"
    assert faces == faces_check, "poses disagree on topology"
    assert base_indices == base_check, "poses disagree on the Base group"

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

    # The heart segments' attachment edges. See build_heart_segment: without
    # this the bake infers each arc's attachment from a radial band and the rim
    # field fans from one end of the arc instead of rising from its bottom edge.
    vg = obj.vertex_groups.new(name="Base")
    vg.add(base_indices, 1.0, "REPLACE")

    obj.shape_key_add(name="Basis", from_mix=False)
    furled_key = obj.shape_key_add(name="Furled", from_mix=False)
    for i, co in enumerate(furled_verts):
        furled_key.data[i].co = co

    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)

    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(out))

    tris = sum(len(f) - 2 for f in faces)
    print(f"  wrote      {out}")
    print(f"  islands    {N_HEART_SEGMENTS} heart segments + {N_PETALS} petals, no calyx")
    print(f"  vertices   {len(open_verts):,}")
    print(f"  triangles  {tris:,}")
    print(f"  Base group {len(base_indices):,} vertices (heart attachment)")


if __name__ == "__main__":
    main()
