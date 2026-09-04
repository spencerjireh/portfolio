# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build Commands

```bash
npm run dev            # Vite dev server on port 8000 with HMR
npm run build          # Bake CMS content, then production build to dist/
npm run bake:content   # Fetch the CMS bundle to public/content.json on its own
npm run preview        # Preview production build
npm run typecheck      # tsc --noEmit
npm run lint           # biome check js/ scripts/
npm run bake           # Bake rose.blend -> assets/rose.glb (see docs/rose-spec.md)
npm run bake:branch    # Bake branch.blend -> assets/branch.glb (same pipeline, centroid check waived)
npm run package        # Build + create tar.gz archive for deployment
```

### The dev server: port 3334, and only 3334

When a dev server is needed for verification (Playwright, a screenshot, a probe session), it
runs on port 3334 and nowhere else. `vite.config.ts` still defaults to 8000, so pass the port:

```bash
npx vite --port 3334 --strictPort
```

Before starting one, check what is already listening on 3334:

```bash
lsof -nP -iTCP:3334 -sTCP:LISTEN
curl -s http://127.0.0.1:3334/ | grep -o "<title>[^<]*</title>"
```

- If the title is this portfolio's and the server answers, use it.
- If something answers on 3334 but it is not this site, or it is a portfolio server that no
  longer reflects the working tree (a stale process from an earlier session, a build preview,
  or a Vite whose HMR has dropped), it is stale: kill that process and start a fresh one on
  3334. Do not move to another port to get around it.
- Never start the server on 8000 or on any other port. Other projects use those.

Stop a server you started when the verification is done.

## Architecture

Portfolio website built with vanilla TypeScript, Vite, and Three.js. No frontend framework,
and deliberately so: the page is one document with one WebGL canvas, so a framework would add
a runtime without removing any work. Do not propose migrating to one.

### The atlas spread

The whole site is one spread of a 1930s cloud atlas, drawn from the *International Atlas of
Clouds and of States of the Sky* (Paris, 1930): cream paper, a bordered sky plate with the
specimen on it, a line diagram of the same specimen beneath it, and a caption naming the
specimen and its plate. The leaf is the verso (the text column, plain page, no border);
the plate page is the recto. There are no page sections and no navigation: a register runs down
the left of the leaf (start years for the chronology, `Fig. NN` for the work), and every row
opens a record.

**Why paper, why blue.** Before this (August to 2026-09-03) the site was a bone sheet on a dark
press table, and five rounds of work tried to make the black ground look like something: pointer
fields, a corner light, a lamp, shadows. Every one was struck by the user. The atlas gave the
answer: the ground is paper, the picture is a figure on it, and the blue is the one colour the
page has, confined to the plate. Do not reintroduce a dark ground or a continuous ambient field
on the paper.

**The plate page** (`<aside class="plate-page">`, `css/layout.css`) is a grid: running head
(`Pl. I`, italic, top right), the plate figure, the diagram figure, the caption. At ≥1024px it
stands fixed beside the leaf and the two figures share the height (1.3 : 0.7); below that it
follows the leaf in normal flow at 4:3 each. The canvas is its **first child**, absolute inside
it, so the figures' rects never move relative to the print and nothing is re-measured on scroll.
The figures are empty `<figure>` boxes with 1px ink borders; the canvas paints sky and print
inside the plate box, hairlines inside the diagram box, and paper everywhere else. The plate box
carries a flat `--sky` background until `boot.ts` adds `is-printed` on the first frame, so it is
never bare while three.js loads.

**One markup, two presentations.** The record lives in a single block (`.detail-panel`) that
carries three custom properties — `--panel-paper`, `--panel-ink`, `--panel-invert` — and every
rule in `components.css` draws with those rather than with `--ink`/`--bone` directly:

- **On the page (≥1024px) it is the PLATE LEGEND.** The plate's ink lifts, the sky and the
  diagram erode to paper through the screen, the figure borders and caption erode with them
  (`.plate-chrome`, driven by `body:has(.detail-panel.is-visible)`), and the record is set in
  ink over the whole recto. Transparent paper, ink type, ink-block/paper-type inversion.
- **Below 1024px it is the second sheet**: a full leaf from the foot behaving as a modal (body
  locked, focus trapped, `aria-modal`), with its own plate mark.

The legend's *box* spans the recto but takes no pointer events — only its type does
(`pointer-events` is `none` on the panel and `auto` on the runner, header and columns). The
words hold the reader's place; bare paper does not.

**The plate comes off for it.** `js/webgl/plate-restrike.ts` listens for the `recordchange` event
the panel dispatches and pulls the ink out of the plate (`u_printDensity` → 0), then puts it back
when the page is clear. One value erodes the rose, the sky and the diagram, so the figure leaves
whole. It listens rather than being called: everything three.js is behind a dynamic import, and
the legend has to set with or without it.

**Hover shows, click keeps.** On a pointer, hovering a row previews it *whether or not something
is pinned*. The pin does not decide whether hovering works; it decides where the reader lands
when they stop. Move away and the sheet returns to the pinned record at the scroll position it
was left at (`pinnedScrollTop`). The manicule stays on the pinned row throughout.

Opening waits out a 120ms intent delay so crossing five rows to reach the sixth sets only the
sixth; once the sheet is up, swapping between rows is immediate. Moving onto the record cancels
the settle, so a peek can be read.

**Everything on the recto arrives and leaves through the screen.** Records dissolve into each
other through the same blue-noise screen the rose is printed with, at the same 2px cell — see
"The dissolve" in `components.css`. Three states, all driven by one animated property
(`--dither-ink`) with everything else derived from it:

- **Arriving** re-forms out of the screen. **Swapping** erodes, fills at the trough, re-forms.
- **Leaving** erodes and stops, at 280ms rather than the swap's 170. The plate is told to return
  at the *start* of that erode, so the figure coming back and the type leaving are one exchange.
- The marks (arrows, close) sit out a swap but fade on a departure.

`dissolveTo` **coalesces** rather than queues; `sheetRecord` (what is printed) is tracked
separately from `shown` (what it is heading for); and `cancelClosing()` runs *before* the
identity check in `show()`. See `detail-panel.ts` for why each of those is load-bearing.

The record is a column stack — runner, scrolling text, catchword — so only the middle band moves:

- **Running head** (`Projects · Fig. 02 of 06`) locates the sheet in its register.
- **Arrows and ←/→** leaf through siblings. At either end the arrow is hidden rather than dimmed.
- **Two columns**: text in `.panel-main` (capped at 62ch), apparatus in `.panel-side` sized as a
  share (`0.4fr`), not a fixed width.
- **The catchword** at the foot names the next text still below the fold. With the **printed
  rail** (a styled scrollbar) it is the only indication the sheet continues. Declaring
  `scrollbar-width` alongside `::-webkit-scrollbar` opts Chrome into a zero-width overlay bar, so
  the Firefox declarations are fenced inside `@supports not selector(::-webkit-scrollbar)`.

`--sheet-w` in `layout.css` is the single source of truth for the leaf's width. It carries a
percentage, so it resolves against each element's own containing block. Change it in one place.

### Project Structure

```
js/
├── main.ts                    # Entry: binds UI, loads content, defers the rose
├── utils.ts                   # escUrl, inlineNodes (CMS inline-markup allowlist)
├── api/
│   ├── content-loader.ts      # Baked bundle first, live CMS revalidation second
│   ├── client.ts, cache.ts    # API fetch with ETag; localStorage fallback
│   ├── config.ts, types.ts    # API base URL; the bundle's record types
│   ├── renderers.ts           # Sets the leaf from the bundle
│   └── store.ts               # Typed records the detail panel reads by index
├── chat/
│   └── markdown.ts            # Renders the correspondence replies
├── ui/
│   ├── detail-panel.ts        # The record: legend on the recto, second sheet below 1024px
│   ├── copy-email.ts          # Delegated; confirms in place
│   ├── plate-page.ts          # Running head and caption on the recto
│   └── chat-widget.ts         # Correspondence panel
└── webgl/
    ├── boot.ts                # Dynamic-import boundary: everything three.js is behind this
    ├── three-manager.ts       # Renderer, plate + diagram passes, figure-rect fit, composite
    ├── scene-controller.ts    # Bloom reveal, ambient rotation, scroll spin-up, plate density ease
    ├── plate-restrike.ts      # Takes the plate off the page when a record replaces it
    ├── rose-mesh.ts           # Baked-asset loader for the bloom (the branch is struck; see below)
    ├── rose-params.ts         # Dials: inks, paper, sky, diagram, fit, wind, precession, scroll
    ├── sky-texture.ts         # Baked tileable noise the sky is drawn from
    ├── rose-probe.ts          # window.__rose, the in-tree print probe
    └── shaders/               # rose (G-buffer), diagram (edge G-buffer), dither (the composite)

css/
├── main.css           # @layer import orchestration
├── reset.css          # Base reset; holds the ::selection rubric
├── design-tokens.css  # Two-tone palette, golden ratio spacing
├── typography.css     # Self-hosted @font-face + base type
├── layout.css         # The leaf, the plate page, the register, the second sheet
├── components.css     # Everything set on paper, the figures and the caption
├── chat.css           # Chat widget (extends the components layer)
├── animations.css     # The one load sequence
└── utilities.css      # sr-only, is-sheet-open
```

### Performance shape

The critical path is deliberately short, and changes should keep it that way:

- The page is in `index.html`, so it paints on HTML + CSS alone. Nothing gates the first paint —
  there is no loading screen, and adding one would undo this. The plate figure carries a flat CSS
  sky until the first WebGL frame, so the box is never bare.
- Fonts are self-hosted woff2 (latin subset, 4 files, ~70KB) and preloaded. Do not reintroduce
  the Google Fonts stylesheet; it cost two handshakes and blocked rendering.
- `js/webgl/boot.ts` is the only dynamic-import boundary for three.js (~157KB gzip). Importing
  anything under `js/webgl/` from `main.ts` statically would pull it all back onto the main chunk.
- Content is baked to `public/content.json` at build time and served same-origin; the live CMS is
  revalidated afterwards, off the critical path. A failed bake is not a failed build.

### Content

Content comes from the Folionaut CMS. `index.html` holds the last-known content as real markup,
so a failed fetch leaves a complete sheet standing (and it is what search engines see). When
content changes shape, update both the renderer and the static markup.

`contact` and `hobby` records are chat-side only — the leaf's foot is set from `link`.

## Design System

See the "Printed Proofs" notes: one cream page (`--bone` `#F1ECDC`, which is also the white the
rose prints in), warm ink (`#100E0B`), the plate's sky (`--sky` / `--sky-deep`, only ever inside
the plate figure), and the rubric (`#AF4B46`) in three printer's marks — `::selection`, the chat
pilcrow, and the ASK stamp. Do not extend the rubric to new elements, and do not let the blue out
of the plate.

- Strict two-tone on paper: no grays. Hierarchy is size, italic, caps, and Courier Prime vs
  Sorts Mill Goudy. Neither family ships a bold, so `<strong>` and the caption's plate code are
  set as sperrsatz (letterspaced roman), not a faked weight.
- Compact marks (links, stamps, buttons) invert on hover — ink block, paper type. Larger rows
  underline instead.
- Square corners; `--border-radius-*` are all 0 except `--border-radius-full`. No drop shadows:
  a slip lying on the page carries a 1px plate mark, as the chat slip and FAB do.
- The only boxes on the page are the two figures and the second sheet's plate mark. The leaf has
  no border.

**Micro-strikes.** A compact mark's inversion is a strike, not a switch: the ink block resolves
through the same screen the records dissolve through. The block is a `::before` masked by
`--dither-screen` (on `:root`, so records, marks and the plate chrome share one screen) and
driven by the registered `--mark-ink` — which MUST keep `inherits: true`, because a
non-inheriting registered property never reaches a pseudo-element. `mask-composite: add` cannot
reach zero coverage, so `opacity: calc(var(--mark-ink) * 3)` finishes the job. The whole thing is
fenced in `@supports (mask-composite: add)` with the solid-invert rules left standing as the
fallback. The chat slip (≥640px) opens and closes through the legend's own
`legend-reform`/`legend-erode` keyframes via `is-opening`/`is-closing`.

**The pressman's seal.** `.edition-row` sets the edition line against `.edition-seal`, an inline
guilloche SVG in `index.html` — hairline `currentColor` rings. Few strands at low frequency on
purpose: dense lacework collapses into gray tone at 56px.

**The caption.** The species and the plate code, and nothing else. `plate-page.ts` sets both
from the bake's extras. The prose, the A/B/C key and the `S. J. Cebrian, MMXXVI` credit were
struck 2026-09-04 — the credit duplicates the edition line, and the key's letters were the
diagram's callouts, so those went with it (`diagram-callouts.ts` is deleted, along with
`RoseAsset.plates`/`.heart`, which existed only to feed it).

## Shader Conventions

Shaders export `{ vertexShader, fragmentShader }` with GLSL template strings. Uniforms defined at
the top of each shader. three r170 is WebGL2-only, so `texelFetch` and `textureLod` are always
available and every target is RGBA8.

**Three passes a frame** (`three-manager.ts`): the rose into the low-res **plate target** (one
texel per 2px cell; `.r` luma, `.g` plate/15, `.b` debug, `.a` coverage), the same scene with
`overrideMaterial = diagramMaterial` into the full-res **diagram target** (`shaders/diagram.ts`:
`.r` petal+1, `.g/.b` 16-bit depth over the bloom's own span, `.a` midrib hairline), then the
**composite** (`shaders/dither.ts`) over the whole canvas. The diagram material shares the rose
material's uniforms *object* by reference, so bloom, wind and the plate LUT stay in sync for
free; the diagram camera differs from the plate camera only by aspect and `zoom`, so the depth
and the deformation are identical in both passes.

**Figure rects are canvas pixels**, measured from the DOM boxes against the canvas and rounded,
so a plate cell is exactly one 2×2 block anchored at the box's top-left. Each box decides its
target's size and its camera's aspect; the fit solve (`applyFit`) frames the worst-case posed
hull against the plate box and solves the diagram camera's zoom in closed form against the
diagram box. `FIT.FILL` is the only size dial.

**The composite's invariant is "sky or exactly one flat ink" inside the plate.** Bone ink is the
paper colour, so the rose is the paper showing through the blue. The sky is the one continuous
term: a top-to-bottom gradient with cloud tone from a baked noise texture, aspect-corrected and
stretched horizontally, drifting on desktop only. It is never screened for tone, but it *leaves*
through the screen: `u_printDensity` multiplies coverage before the threshold (the print thins
into sparser grain) and gates the sky and the diagram on the same lattice, so the whole figure
erodes to paper when a record lifts the plate. Eased in `SceneController.update`; the mobile
demand-render sleep waits on it.

**Luma is COVERAGE, not brightness, and an ink's VALUE decides its polarity.** A cell prints one
flat ink or shows sky, so a run of cells reads as shading only if the ink sits on one side of
the sky in value. Bone (Y 0.838) is above the sky (0.360 at the head, 0.608 at the foot): more
coverage means lighter, and the bloom is a light form on blue. The four accent inks are below it
(0.146–0.233): for them the relation inverts, so `u_inkPolarity` flips their coverage and they
print as engravings, where the sky is the highlight and the ink is the shadow.

Until 2026-09-04 there was no flip and three of the accents sat *inside* the sky's own range, so
on four of five plates a lit area printed darker than a shaded one — the shading ran backwards
and the print read as mud. Two rules follow. **Move an ink's value across the sky and you must
move its polarity with it.** And in the plate branch of `shaders/dither.ts`, the coverage line
does three things whose order is load-bearing: `scene.a` gates on coverage (off the bloom the
index decodes to plate 0, and an inverted plate 0 would flood the plate with solid ink), the
flip comes next, and `u_printDensity` multiplies **last**, so both polarities erode toward zero
together instead of one of them eroding backwards.

The tone window's ends were opened at the same time (`u_shadowFloor` 0.2 → 0.13,
`u_highlightDensity` 0.88 → 0.97). The old pair kept the whole bloom inside the one coverage
band where a screen makes mid-grain and nothing else, which was the other half of the mud — and
a cell that is never solid is also free to blink as the bloom turns. Flat ink in the lit petals
is what a plate looks like; the halftone belongs in the transition band. 0.97 rather than 1.0
because bone *is* the paper colour, and a fully solid bone petal touching the figure border
reads as a bite out of the plate.

**The diagram is detected, not drawn.** A pixel is inked where the petal id changes and this
side is nearer (one line per boundary, on the occluding petal), where the second difference of
depth exceeds `u_foldThreshold` inside one petal, or where the midrib hairline runs. First
differences fire on every grazing surface; both sides of a boundary give 2px lines.

**The screen.** The plate is printed through a 64x64 blue-noise stipple (`noise64`), chosen in
the 2026-09-03 screen study over the original Bayer 8x8, clustered-dot halftones and line
screens. That study was STATIC, and blue noise's failure mode is a moving one: its dots are
aperiodic by design, so as the bloom turns they pop on and off individually rather than growing
and shrinking the way a halftone dot does. `cluster4` and `cluster8` are shipped alongside it
since 2026-09-04 so the comparison can be made in motion (`__rose.screen('cluster4')`); at
`DOT_SCALE` 2 they give an 8px and a 16px dot pitch, so `cluster4` is the realistic candidate.
`DEFAULT_SCREEN` is still `noise64`. Regenerating the registry needs a `biome check --write` on
the output afterwards; the committed file is formatted. `scripts/make-screen.mjs` is the single source of truth: it writes
`js/webgl/shaders/screens.generated.ts` and the CSS tile (`node scripts/make-screen.mjs css
noise64`) that `components.css` carries as `--dither-screen`/`--dither-tile`, so the legend's
type, the plate chrome and the plate dissolve through the same bytes. The dev probe swaps
screens at runtime (`__rose.screen('bayer8')`); the sky and diagram dials are plain uniforms for
`__rose.set`.

### What the pointer does (one thing) and does not do (struck 2026-08-25 and 2026-09-03)

Four rounds of pointer-driven and ambient treatment were built and removed. Round one (ae79454):
a per-vertex push under the cursor, and fallen-petal fragments scattered at depth. Round two
(c861f86): a camera parallax against a large leafed cane hung behind the bloom
(`assets/branch.glb`), and a whole-bloom sprung LEAN away from the pointer. Round three
(bd4f76d): the pointer bending the dither threshold instead of the object (a radial bias that
followed the eased pointer), and round four, shipped with it: a static corner light laying a
sparse dot field over the void. All four are gone from the runtime, along with the older
displacement ripple. The branch bake tooling (`npm run bake:branch`, `branch.blend`,
`scripts/scaffold/make_branch_blend.py`) is kept so the asset can be regrown if a future
approach wants it.

The pointer does two things and no more. Hovering a register row lifts the plate for the legend
(`plate-restrike.ts`). And since 2026-09-04 the bloom TILTS toward it: `TILT` in
`rose-params.ts`, the listener in `SceneController.setupPointerTilt`, applied inside
`ThreeManager.setPrecession`, which is the sole writer of the pose. It is the fifth attempt and
the first of the right shape — a rigid whole-body pose offset, which is precisely the class the
four struck rounds established as the only one that survives the screen. It does not touch the
spin (that is `spinGroup`), it is desktop-mouse only, and `TILT.MAX` is budgeted inside
`posedHull` at a cost of about 2.3% of the solved scale. Tune it live with `__rose.tilt(max)`,
which refits.

Note what the viewport-relative normalization means in practice: a reader working the register
holds the bloom yawed left for most of a session, and only crossing to the recto swings it back.
That is the intended reading — the bloom attends to the reader — but the visible range is the
near half, not the full sweep.

What the rounds established, and what any next attempt must respect:

- The dither quantizes small or incoherent motion into churning dots. Only a large, rigid
  silhouette change reads through a 2px screen.
- A secondary element that floats reads as debris; one that is frame-anchored and exits the
  frame reads as scenery. Even so, a second object under the bloom competed with it.
- Every pointer-coupled motion has to be budgeted inside the fit solve (`LEAN.MAX` was, and
  `TILT.MAX` is), never leaked into `HULL_PAD`.
- A continuous field on a dark ground, whether it follows the pointer or rests in a corner,
  reads as texture rather than as light when it is put through the screen. Nothing dithered
  goes on the page but the print.

**The dark table is gone (2026-09-03, later the same day).** After the shadows a lamp was
built and struck (a pool of light has a brightest point, and a brightest point on a dark ground
reads as a glow whatever its numbers), then the table itself: the user pointed at the cloud atlas
and the ground became paper. The sky is the only continuous tone left, and it lives inside a
bordered figure. Anything that wants to put tone on the paper outside the plate is a round six
of the same mistake.

## Deployment

Docker multi-stage: Node.js 20 Alpine builder -> Nginx Alpine. See `Dockerfile` and `nginx.conf`.
