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
and then quantizes it with an ordered 8×8 Bayer screen into **flat spot inks on a near-black
void**. There is no gray. Every pixel on screen is either void or exactly one of four inks:

| Plate | Hex | Role |
|---|---|---|
| bone | `#F3F0E8` | the majority plate, ~70% of printed area |
| rose | `#CE9384` | warm accent |
| madder | `#C06B5B` | deep warm accent, rarest |
| sage | `#A3AE95` | the calyx |

**Each petal prints in one flat ink, edge to edge.** Shading within a petal comes entirely
from dot density — how many Bayer cells pass the threshold. This is how a chromolithograph
stone works, and it is why the mesh has to be built the way it is: the renderer needs to know
which petal every pixel belongs to, and that comes from your mesh's topology.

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

11. **Exactly four material slots**, named exactly:

    ```
    PLATE_BONE   PLATE_ROSE   PLATE_MADDER   PLATE_SAGE
    ```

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

21. **Target ≤ 40 000 triangles** after modifiers. The bake warns above 40k and hard-errors
    above 55k.

    For scale: the current procedural rose is 57 344 triangles, so this is *cheaper* than what
    ships today. At ~40 petals that's about 1 000 triangles per petal, which is a comfortable
    amount for a smooth curl with a cusped margin.

### Optional override — **SOFT**

22. A vertex group named **`Base`** marks each petal's attachment region explicitly (weight > 0.5).
    Without it the bake infers the attachment as the island vertices nearest the bloom center,
    which works fine for normal petals. Only paint `Base` where the inferred result looks wrong —
    check the bake's output and the `_ROSE.y` debug channel in the browser.

---

## 3. Art direction

**Sculpt broad simple forms and hard folds. Do not sculpt micro-detail.**

This is the rule most likely to cost you a week if ignored. Four flat inks through an ordered
dither is a brutal low-pass filter: fine surface texture, subtle veining, and gentle
undulations do not become "detail," they become **noise**. What survives at 400 dots across is

- silhouette,
- petal overlap and occlusion,
- large tonal masses,
- and hard creases, which the renderer draws as engraved contour lines.

So: strong petal shapes, decisive folds, clear separation between whorls, real variation in
petal size and length. Think botanical plate engraving, not photoreal scan.

**Form:** hybrid tea, high-centered. Roughly 30–40 petals, a tight furled cone at the center,
outer whorls reflexed (rolling back and under). The eye stays wound shut — no stamens, no
visible interior.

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
- Reads the plate index off your material slot and collapses everything to one draw call.
- Extracts both poses and stores the furled one as a morph target.
- Converts axes, and **normalizes scale** so the bloom's radius is exactly 1.0 — you can model
  at any size you like, it does not matter.
- Compresses, and verifies the compression didn't corrupt anything.

---

## 5. Workflow

```
1. Sculpt the open bloom.          # this is Basis
2. Join everything into `Rose`.    # Ctrl+J, no vertex merging
3. Assign the four plates.         # L to select an island, pick a slot, Assign
4. Add the `Furled` shape key and sculpt the bud.
5. Ctrl+A -> All Transforms. Save.
6. npm run bake
7. Look at it in the browser. Go back to 1.
```

`npm run bake` prints an island count, per-plate area shares, triangle count, and the
compressed size. Read the island count every time — it is your weld detector.

---

## 6. Pre-flight checklist

- [ ] Object named exactly `Rose`, transforms applied, origin on the spin axis
- [ ] `L` selects exactly one petal, everywhere
- [ ] Island count from the bake matches your petal count
- [ ] Four slots, named exactly, every island assigned to exactly one
- [ ] Exactly two shape keys: `Basis` (open) and `Furled` (bud)
- [ ] `Decimate` / `Remesh` / `Boolean` / `Weld` / `Bevel` applied
- [ ] Under 40k triangles
- [ ] Broad forms and hard folds, no micro-detail

---

## 7. Open questions (things this DRAFT may still change)

- **Triangle budget** may move once the first real mesh goes through compression. 40k is
  conservative; the real ceiling is likely 45–55k.
- **The `Base` vertex group** may become mandatory if the inferred attachment turns out to be
  unreliable on reflexed outer petals.
- **Sage** (`#A3AE95`) is deliberately low-chroma. If the calyx reads washed out against the
  bloom, it may move to a more saturated `#8AA363`. Doesn't affect modeling.
- **Whether the receptacle needs to be a closed solid.** Currently it may be open; if the
  boundary-distance field looks wrong there, it may need to be closed.
