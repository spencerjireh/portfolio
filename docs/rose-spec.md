# Rose mesh specification

**Status: DRAFT.** Expect this to shift once the code path is real. Anything marked
**LOCKED** below is safe to build against today; anything marked **SOFT** may move, so
don't invest heavily in it yet.

This is the contract between `rose.blend` and the renderer. `npm run bake` enforces every
hard rule and fails loudly, naming the offending island's world centroid — you should never
have to guess what it's unhappy about.

---

## 1. What the renderer does with your mesh

Worth understanding, because every rule below follows from it.

The bloom is printed, not shaded. The renderer draws your mesh into a low-resolution buffer
and then quantizes it through a blue-noise stipple screen (a 64×64 threshold tile at a 2px
cell; see `scripts/make-screen.mjs`) into **flat spot inks on a near-black void**. There is no gray. Every pixel on screen is either void or exactly one of five inks:

**This table is canonical.** The index order is restated in seven places that cannot share a
constant across the Python/JS/GLSL boundary — `js/webgl/rose-params.ts`, `shaders/dither.ts`,
`rose-mesh.ts`, `rose-probe.ts`, `scripts/bake_mesh.py`, `scripts/lib/rose-glb.mjs` and
`blender/addons/rose_tools/ops.py` — and each of them names this section. **Bone must stay
last**: the dither shader's decode chain ends in a fallthrough, so the final index is what an
out-of-range plate degrades to.

| # | Plate | Hex | Role |
|---|---|---|---|
| 0 | rose | `#A17267` | warm accent |
| 1 | madder | `#AD6052` | deep warm accent, rarest |
| 2 | sage | `#7F8874` | the calyx |
| 3 | crimson | `#AF4B46` | the wedge — not assigned per petal, see below |
| 4 | bone | `#F3F0E8` | the majority plate, ~70% of printed area |

All four accent inks sit BELOW the plate's sky in relative luminance (0.146–0.233 against
0.360 at the head of the sky) and bone sits above it (0.838 against 0.608 at the foot). That
is a constraint, not a palette: tone in the composite is coverage, so an ink's side of the sky
decides whether it prints where a surface is lit or where it is shaded. See `INK_POLARITY` in
`js/webgl/rose-params.ts`. Darkened 2026-09-04; crimson was already dark enough and is left
alone because it is byte-identical to the page's rubric.

**Each petal prints in one flat ink, edge to edge, plus the wedge.** Shading within a petal
comes entirely from dot density — how many screen cells pass the threshold. This is how a
chromolithograph stone works, and it is why the mesh has to be built the way it is: the
renderer needs to know which petal every pixel belongs to, and that comes from your mesh's
topology.

The one exception is **crimson**, which the renderer paints per fragment as a V-wedge: deep at
each petal's base along its midrib, tapering up and fading to that petal's own ink at the
flanks and tip — a bicolour rose. You do not assign it. It is keyed to `midrib × rim`, both
baked geometry, which is what keeps it honest: colour that follows the petal's own anatomy
cannot flicker in the breeze or swing with the spin, the way the tone-keyed model this project
abandoned did. The calyx is excluded and keeps its flat sage, and the wound heart's spiral
segments (flagged per island in `extras.rose.heart`, derived from `Base`-group membership)
get the wedge at reduced strength — full-strength wedges on the long arc segments print as
disconnected patches that fragment the eye.

On screen the bloom is roughly 400 dots across on a large display. That is about the
resolution of a newspaper halftone.

---

## 2. Hard rules

The bake checks all of these.

### File and object — **LOCKED**

1. One file, `rose.blend`, at the repo root.
2. One mesh object named exactly **`Rose`**. Everything else in the file is ignored — keep your
   cameras, lights, reference images, and reference planes, they cost nothing.
3. **Transform applied.** `location = (0,0,0)`, `rotation = (0,0,0)`, `scale = (1,1,1)`.
   `Ctrl+A → All Transforms`. The bake errors rather than silently baking in a transform.
4. **Object origin at the bloom's visual center**, on the axis it will spin about. The bake
   errors if the mesh's radial centroid is more than 5% of the radial extent off that axis.
5. **+Z up, stem pointing −Z.** Model it growing upward, the natural way. The renderer applies
   its own pose; you do not need to pre-tilt anything.

### Topology — **LOCKED**

6. **Every petal, sepal and the receptacle is a separate loose part, all joined into the one
   `Rose` object.** Select all → `Ctrl+J` to join, but **never merge vertices across parts**.
   No two petals may share a vertex.

   This is the single most important rule in the document. Petal identity — which ink a petal
   prints in, where its edges are, how it catches the breeze — is derived from connected
   components. Two welded petals become one petal and print in one ink.

   Check yourself: in Edit Mode, hover a petal and press `L`. It should select exactly that
   petal and nothing else. The bake reports the island count on every run; if it disagrees with
   your petal count, you have an accidental weld.

7. **No UV unwrapping.** The bake overwrites UV data. Don't spend time here.
8. No vertex colors, no custom attributes. The bake generates all of them.
9. **Open single-sided sheets are preferred** for petals. The material is double-sided and
   normals are computed per-pixel from screen-space derivatives, so a petal does not need
   thickness. A Solidify modifier is allowed but costs vertices for something the print
   mostly cannot resolve.
10. Non-manifold is fine. Don't chase it.

### Materials are plates — **LOCKED**

11. **Five material slots**, named exactly:

    ```
    PLATE_BONE   PLATE_ROSE   PLATE_MADDER   PLATE_SAGE   PLATE_CRIMSON
    ```

    The bake rejects unknown names but does not require every slot to be present or used.
    `PLATE_CRIMSON` normally has no islands assigned — crimson is painted per fragment by the
    wedge (section 1) — but the slot exists so you *can* assign it to a whole petal if that
    reads better on a particular bloom.

    Slot order is irrelevant; the bake matches by name. Their shader graphs are irrelevant to
    the renderer — but give each one a flat viewport color matching the ink above, so the
    Blender viewport previews the actual print separation while you work. That preview is the
    most useful feedback loop you have.

12. **Every island is exactly one material, edge to edge.** No island may mix slots. The bake
    hard-errors and lists every offender with its centroid.

    This is the by-hand ink assignment — it is how you compose the print. Select a petal with
    `L`, pick a slot, `Assign`.

13. Sepals and receptacle get `PLATE_SAGE`. This is a composition convention, not a technical
    requirement — break it if it looks better.

### Shape keys are the bloom — **LOCKED**

14. **Exactly two shape keys**, named exactly `Basis` and `Furled`. A third errors.
15. **`Basis` is the OPEN pose** — the final, resting bloom. This is what ships as the base mesh
    and what everything else is measured from. Sculpt this one first.
16. **`Furled` is the bud** — the closed load state. The page opens the bloom from `Furled` to
    `Basis` over 2.6 seconds when it loads, then holds open forever.
17. Petals may freely interpenetrate in the furled pose. Nobody sees the inside of a bud.

### Modifiers — **LOCKED**

18. The bake evaluates your modifier stack, so leave **topology-stable** modifiers on if you
    like: `Subdivision Surface`, `Solidify`, `Mirror`, `Array`.
19. **Apply these by hand before saving**: `Decimate`, `Remesh`, `Boolean`, `Weld`, `Mask`,
    and angle-limited `Bevel`. Their output topology depends on vertex positions, so they can
    produce different results for the open and furled poses, which makes the morph meaningless.
    The bake asserts both poses have identical vertex/loop/triangle counts and will tell you
    if one of these slipped through — but that's a late catch.
20. No `Triangulate` needed. The bake triangulates.

### Budget — **SOFT**

21. **Target ≤ 40 000 triangles**, and **≤ ~28 000 vertices**. The bake warns above 40k triangles
    and hard-errors above 55k.

    **Vertices are the binding constraint, not triangles.** Measured on the shipped asset:
    115 KB gzipped over 12 465 vertices, or 9.2 gzipped bytes per vertex against a 300 KB
    ceiling. Positions are 6 bytes plus morph deltas 6 plus `_ROSE` 4 — 16 bytes a vertex —
    where indices cost only 6 bytes a triangle. A 30 000-vertex sculpt lands at roughly 92% of
    budget on its own. Watch the bytes-per-vertex line in the bake's report.

    For scale: the scaffold is 12 465 vertices and 22 160 triangles. At ~40 petals that leaves
    roughly 700 vertices per petal, which is comfortable for a smooth curl with a cusped margin.

### Optional overrides — **SOFT**

22. A vertex group named **`Base`** marks each petal's attachment region explicitly (weight > 0.5).
    Without it the bake infers the attachment as the island vertices nearest the bloom center,
    which works fine for normal petals. Only paint `Base` where the inferred result looks wrong —
    check the bake's output and the `_ROSE.y` debug channel in the browser.

    The generator paints it on the wound heart's spiral segments: a ribbon arc attaches along
    its whole bottom edge, which spans a range of radii, so the radial-band inference would
    anchor the rim field to one END of the arc and the breeze, rim ink and wedge would all key
    to the wrong axis. `Base` membership is also how the bake knows which islands are the
    heart (`extras.rose.heart`).

    Painting it on one petal does **not** disturb the others: the resolution is per island, and
    islands you have not painted keep the inferred band. (This was a real bug until 2026-08-04 —
    a single painted vertex used to silently zero the rim field on every *other* petal, killing
    the breeze and the rim ink with no error anywhere.)

23. A vertex group named **`NoFurl`** excludes an island from *Rebuild Furled*. Use it for
    anything whose derived closing looks wrong and which you would rather pose by hand; the
    tool's `Selected Islands Only` option covers the same need per-run.

---

## 3. Art direction

**Sculpt broad simple forms and hard folds. Do not sculpt micro-detail.**

This is the rule most likely to cost you a week if ignored. Four flat inks through a 2px
stipple is a brutal low-pass filter: fine surface texture, subtle veining, and gentle
undulations do not become "detail," they become **noise** indistinguishable from the grain.
What survives at 400 dots across is

- silhouette,
- petal overlap and occlusion,
- large tonal masses,
- and hard creases, which the renderer draws as engraved contour lines.

So: strong petal shapes, decisive folds, clear separation between whorls, real variation in
petal size and length. Think botanical plate engraving, not photoreal scan.

**Form:** hybrid tea, high-centered. Roughly 30–40 petals, a tight furled cone at the center,
outer whorls reflexed (rolling back and under). The eye stays wound shut — no stamens, no
visible interior.

The generated mesh builds the eye as a **wound spiral strip** — one continuous ribbon
spiralling out from the axis, cut into 6 islands with an angular overlap so consecutive
segments shingle like imbricate petals (32 islands total: 6 heart + 26 petals). The defining
cue of a rose heart is a spiral of overlapping edges seen end-on, and overlap between
independently placed petals is a coincidence of parameters; a wound ribbon has it by
construction.

**Pose it will be seen in:** three-quarter, tilted roughly 45–55° so the face is visible *and*
the sepals and receptacle fan out below the outer whorl. Sculpt the calyx properly; unlike the
old procedural rose, it will be on screen. The bloom turns slowly and its spin axis traces a
shallow cone, so the silhouette changes over about 44 seconds — there is no single "hero angle"
to cheat toward, and asymmetry is welcome.

---

## 4. What the bake does for you

Don't do these by hand:

- Triangulates, and applies your modifier stack.
- Finds islands, assigns each a petal index.
- Computes **rim distance** per petal: 0 at the attachment, 1 at the free margin. Drives the
  inked petal edge and the breeze weighting, so the margin flutters while the base stays anchored.
- Computes **boundary distance** per petal: 0 on the open edge, 1 at the interior. Drives the
  engraved contour around every petal.
- Computes the **midrib coordinate** into `_ROSE2.x`: 0 at a petal's side margins, 1 along its
  centreline, at every height including the narrow claw where it attaches. It is a geodesic
  from the side margins only — seeding it from the attachment or the tip would pull the field
  along the petal, which is what rim distance already is — normalized **within rim bands**
  rather than per island. That banding is the whole trick: a petal is ~12% of its full width at
  the base, so an island-normalized field comes back small there and peaks mid-petal, which
  paints a blush floating in the middle instead of a wedge rooted at the base.

  It is baked as a plain stripe. The V is `midrib × rim` and lives in the shader, where it can
  be tuned against the print without a re-bake.
- Bakes **ambient occlusion** into `_ROSE.w`, by ray-casting your actual geometry. This is the
  one thing the renderer cannot work out for itself — it shades each fragment in isolation and
  has no idea what is buried behind what — so it is where the throat shadow and the separation
  between overlapping whorls come from. It is orientation-free (petals are zero-thickness
  sheets rendered double-sided, so there is no meaningful "outward" to measure a hemisphere
  about) and distance-weighted rather than binary, which matters: plain visibility saturates at
  a median of 0.88–1.00 inside a bloom this dense and carries no information at all.
  0 means unoccluded, so it costs nothing where nothing is buried.

  It follows that **deep, enclosed forms now pay off tonally**. A furled heart with real
  overlap will print with a dark centre for free; a splayed one will not, no matter what the
  shader does.
- Reads the plate index off your material slot and collapses everything to one draw call.
- Extracts both poses and stores the furled one as a morph target.
- Converts axes, and **normalizes scale** so the bloom's radius is exactly 1.0 — you can model
  at any size you like, it does not matter.
- Compresses, and verifies the compression didn't corrupt anything.

---

## 5. Workflow

> **A second asset rides this pipeline**: `branch.blend` (grown by
> `scripts/scaffold/make_branch_blend.py`) bakes to `assets/branch.glb` via
> `npm run bake:branch`. Same contract, two sanctioned waivers: the bake runs
> with `--skip-centroid` (a branch has no spin axis), and its `Furled` key is
> identity (no bud pose; the zero-delta morph satisfies every check).
> The runtime no longer loads it (struck 2026-08-25); the bake is kept for regrowing.

### Set up once

```
node scripts/scaffold/fetch_reference.mjs                                   # public-domain reference
blender -b --factory-startup -P scripts/scaffold/make_reference_blend.py    # places it on planes
```

Then install the tools: **Preferences → File Paths → Script Directories → +** `<repo>/blender`,
and enable **Rose Tools** in Add-ons. They appear in the 3D view sidebar under a "Rose" tab.

### Sculpt

```
1. Append the reference.          # File > Append > reference/reference.blend > Collection > REF
2. Sculpt the open bloom.         # this is Basis
3. Join everything into `Rose`.   # Ctrl+J, no vertex merging
4. Assign the four plates.        # L to select an island, pick a slot, Assign
5. Rose > Validate.               # catches welds NOW, not after a bake
6. Rose > Rebuild Furled.         # derives the bud; F9 to tune it live
7. Ctrl+A -> All Transforms. Save.
8. npm run bake
9. Look at it in the browser. Go back to 2.
```

**Do not sculpt the bud by hand.** *Rebuild Furled* derives it from `Basis` by swinging each
island upright about its own attachment, which keeps vertex correspondence exact by
construction. To tune it: set `Furled` to 1 in the shape key list, run the operator, then press
**F9** and drag the sliders — the bud rebuilds on every change. Re-running is a fixed point, so
you can do it as often as you like.

`npm run bake` prints an island count, per-plate area shares, triangle count, occlusion
percentiles and the compressed size. Read the island count every time — it is your weld
detector, and *Validate* is the same check without the round trip.

### The reference, and what it is good for

The plates and the nursery-catalogue chromolithographs answer different questions, and using
the wrong one for the wrong thing will cost you.

- **Redouté's plates** are the finest rose drawing ever made and are the aesthetic this piece
  imitates — but he died in 1840 and hybrid teas date from 1867, so he never drew one. A
  *centifolia* is **globular**, a packed sphere. Use these for petal shape, margin, calyx and
  how petals pack. Do not copy the overall form.
- **The catalogue chromolithographs** are hybrid teas, drawn to show the high centre off, and
  they are literally chromolithographs — flat spot inks, no gray. What survived their printing
  will survive ours. Use these for form: whorl heights, how far the guard petals reflex, and
  above all the heart, which is a **spiral of overlapping edges seen end-on**, never blades
  radiating from a point.

Images are not packed into `reference.blend`, so appending REF into `rose.blend` costs about
30 bytes rather than 10 MB. `reference/` is gitignored; the manifest that rebuilds it is not.

---

## 6. Pre-flight checklist

- [ ] Object named exactly `Rose`, transforms applied, origin on the spin axis
- [ ] `L` selects exactly one petal, everywhere
- [ ] Island count from the bake matches your petal count
- [ ] Five slots, named exactly, every island assigned to exactly one
- [ ] Exactly two shape keys: `Basis` (open) and `Furled` (bud)
- [ ] `Decimate` / `Remesh` / `Boolean` / `Weld` / `Bevel` applied
- [ ] Under 40k triangles **and under ~28k vertices**
- [ ] Broad forms and hard folds, no micro-detail
- [ ] **Rose > Validate** is clean

---

## 7. Open questions (things this DRAFT may still change)

- **Front/back occlusion.** `_ROSE.w` currently holds one orientation-free value per vertex.
  Packing front- and back-hemisphere occlusion as two nibbles, selected on `gl_FrontFacing`,
  would correctly make a guard petal's outer face bright and its inner face dark — which
  full-sphere occlusion cannot. It needs consistent winding across islands, hand sculpting
  will produce flipped ones, and the pipeline has no symptom for a flipped normal today. Gated
  behind adding a per-island winding check to the bake.
- **Triangle budget** may move once the first real mesh goes through compression. 40k is
  conservative; the real ceiling is likely 45–55k. The vertex ceiling is the one to watch.
- **The `Base` vertex group** may become mandatory if the inferred attachment turns out to be
  unreliable on reflexed outer petals.
- **Sage** (`#7F8874`) is deliberately low-chroma. If the calyx reads washed out against the
  bloom, it may move to a more saturated `#8AA363`. Doesn't affect modeling.
- **Whether the receptacle needs to be a closed solid.** Currently it may be open; if the
  boundary-distance field looks wrong there, it may need to be closed.
