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

Do not run `npm run dev`. Assume it is already running in a separate terminal.

## Architecture

Portfolio website built with vanilla TypeScript, Vite, and Three.js. No frontend framework,
and deliberately so: the page is one document with one WebGL canvas, so a framework would add
a runtime without removing any work. Do not propose migrating to one.

### The single sheet

The whole site is one leaf of bone paper laid on a dark press table, with the dithered rose
printed on the table beside it. There are no page sections and no navigation — a register runs
down the left of the sheet (start years for the chronology, `Fig. NN` for the work), and every
row opens a record.

**One markup, two presentations.** The record lives in a single block (`.detail-panel`) that
carries three custom properties — `--panel-paper`, `--panel-ink`, `--panel-invert` — and every
rule in `components.css` draws with those rather than with `--ink`/`--bone` directly. Flipping
those three is what changes the presentation, so neither breakpoint has its own type stack:

- **On the table (≥1024px) it is the PLATE LEGEND.** The rose is lifted off the press table and
  the record is set in bone type in the void where the plate stood. There is no sheet under it,
  so it carries no plate mark, and it takes the whole void rather than a card's worth of it.
- **Below 1024px it is the second sheet**, exactly as it always was: a full bone leaf from the
  foot behaving as a modal (body locked, focus trapped, `aria-modal`). There is no table to
  print on down there and no hover to preview with.

The legend's *box* spans the void but takes no pointer events — only its type does
(`pointer-events` is `none` on the panel and `auto` on the runner, header and columns). The
words hold the reader's place; bare table does not. Without that, resting the pointer anywhere
on the right cancels the settle and the legend can only be dismissed by returning to the leaf.

**The plate comes off for it.** `js/webgl/plate-restrike.ts` listens for the `recordchange` event
the panel dispatches and pulls the ink out of the rose (`u_printDensity` → 0), then puts it back
when the table is clear. It listens rather than being called: everything three.js is behind a
dynamic import, and the legend has to set with or without it.

**Hover shows, click keeps.** On a pointer, hovering a row previews it *whether or not something
is pinned* — an earlier version stopped previewing once anything was pinned, which left the whole
leaf inert after the first click. The pin does not decide whether hovering works; it decides
where the reader lands when they stop. Move away and the sheet returns to the pinned record at
the scroll position it was left at (`pinnedScrollTop`). The manicule stays on the pinned row
throughout, because it marks the reader's place, not whatever is currently on the sheet.

Opening waits out a 120ms intent delay so crossing five rows to reach the sixth sets only the
sixth; once the sheet is up, swapping between rows is immediate. Moving onto the record cancels
the settle, so a peek can be read.

**Everything on the table arrives and leaves through the screen.** Records dissolve into each
other through the same 8x8 Bayer matrix the rose is printed with, at the same 2px cell — see
"The dissolve" in `components.css`. No slide and no fade: print is not moved into position, it
is struck. Three states, all driven by one animated property (`--dither-ink`) with everything
else derived from it so the type, the running head and the catchword cannot drift apart:

- **Arriving** re-forms out of the screen. **Swapping** erodes, fills at the trough, re-forms.
- **Leaving** erodes and stops, at 280ms rather than the swap's 170 — a swap is a page turn, a
  departure is handing the table back to the rose. The plate is told to return at the *start* of
  that erode, so the ink coming back to the rose and the ink leaving the type are one exchange
  rather than two events with a dead beat between them.
- The marks (arrows, close) sit out a swap — they are the sheet's furniture and stay usable
  while the record turns over — but fade on a departure, where there is no sheet left to belong to.

Two things that look like details and are not. `dissolveTo` **coalesces** rather than queues, so
a fast drag down the register produces one dissolve rather than a train of them; `sheetRecord`
(what is printed) is tracked separately from `shown` (what it is heading for), because a record
arriving mid-re-form would otherwise be dropped with `shown` already advanced past it. And
`cancelClosing()` runs *before* the identity check in `show()`: on the way out `shown` is still
the record, so hovering back onto that very row would report success and then let the close
finish underneath it.

The record is a column stack — runner, scrolling text, catchword — so only the middle band moves:

- **Running head** (`Projects · Fig. 02 of 06`) locates the sheet in its register.
- **Arrows and ←/→** leaf through siblings without returning to the leaf. At either end the arrow
  is hidden rather than dimmed; a dimmed mark would be the only gray on the sheet.
- **Two columns**: text in `.panel-main` (capped at 62ch — the sheet is landscape, and uncapped
  the measure ran to ~85 characters), apparatus in `.panel-side`. On the table the apparatus is
  sized as a *share* (`0.4fr`), not a fixed 13rem: fixed, it took the same 234px out of a 716px
  void as out of an 860px one, starving the measure to 39 characters at 1280x800.
- **The catchword** at the foot names the next text still below the fold, the way early printers
  set the next page's first word at the foot of the current one. With the **printed rail**
  (a styled scrollbar) it is the only indication the sheet continues: overlay scrollbars render
  at zero width, and a gradient fade would break the two-tone rule.

Note the rail's constraint: declaring `scrollbar-width` alongside `::-webkit-scrollbar` opts
Chrome into the standard property and back into a zero-width overlay bar. The Firefox
declarations are therefore fenced inside `@supports not selector(::-webkit-scrollbar)`.

`--sheet-w` in `layout.css` is the single source of truth for the leaf's width. It carries a
percentage, so it resolves against each element's own containing block — the body for the leaf,
the viewport for the fixed panel. Change it in one place.

### Project Structure

```
js/
├── main.ts                    # Entry: binds UI, loads content, defers the rose
├── utils.ts                   # escUrl, inlineNodes (CMS inline-markup allowlist)
├── api/
│   ├── content-loader.ts      # Baked bundle first, live CMS revalidation second
│   ├── client.ts, cache.ts    # API fetch with ETag; localStorage fallback
│   ├── renderers.ts           # Sets the leaf from the bundle
│   └── store.ts               # Typed records the detail panel reads by index
├── ui/
│   ├── detail-panel.ts        # The record: legend on the table, second sheet below 1024px
│   ├── copy-email.ts          # Delegated; confirms in place
│   ├── rose-caption.ts        # Plate line in the void; hides while a record is up
│   └── chat-widget.ts         # Correspondence panel
└── webgl/
    ├── boot.ts                # Dynamic-import boundary: everything three.js is behind this
    ├── three-manager.ts       # Renderer, dither pass, void-rect clearing, print density
    ├── scene-controller.ts    # Mouse tracking, idle, bloom reveal, plate density ease
    ├── plate-restrike.ts      # Takes the plate off the table when a record replaces it
    ├── rose-mesh.ts           # Baked-asset loader: the bloom, and the branch beside it
    └── shaders/               # rose, dither, displacement

css/
├── main.css           # @layer import orchestration
├── design-tokens.css  # Two-tone palette, golden ratio spacing
├── typography.css     # Self-hosted @font-face + base type
├── layout.css         # The leaf, the register, the second sheet
├── components.css     # Everything set on paper
├── chat.css           # Chat widget (extends the components layer)
├── animations.css     # The one load sequence
└── utilities.css      # sr-only, is-sheet-open
```

### Performance shape

The critical path is deliberately short, and changes should keep it that way:

- The sheet is in `index.html`, so it paints on HTML + CSS alone. Nothing gates the first paint —
  there is no loading screen, and adding one would undo this.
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

See the "Printed Proofs" notes: solid bone sheets (`#F3F0E8`) on the void (`#060708`), warm ink
(`#100E0B`), and the rubric (`#AF4B46`) in three printer's marks — `::selection`, the chat
pilcrow, and the ASK stamp. Do not extend the rubric to new elements. (The register manicule was
the fourth; it is set in ink by choice, so red is now reserved for the chat and for selection.)

- Strict two-tone: no grays on paper. Hierarchy is size, italic, caps, and Courier Prime vs
  Sorts Mill Goudy. Neither family ships a bold, so `<strong>` is set as sperrsatz (letterspaced
  roman), not a faked weight.
- Compact marks (links, stamps, buttons) invert on hover — ink block, bone type. Larger rows
  underline instead.
- Square corners; `--border-radius-*` are all 0 except `--border-radius-full`.

**Micro-strikes.** A compact mark's inversion is a strike, not a switch: the ink block resolves
through the same 8x8 screen the records dissolve through. The block is a `::before` masked by
`--bayer-screen` (now on `:root`, so records and marks share one screen) and driven by the
registered `--mark-ink` — which MUST keep `inherits: true`, because a non-inheriting registered
property never reaches a pseudo-element. `mask-composite: add` cannot reach zero coverage, so
`opacity: calc(var(--mark-ink) * 3)` finishes the job. The whole thing is fenced in
`@supports (mask-composite: add)` with the solid-invert rules left standing as the fallback.
The chat slip (≥640px) opens and closes through the legend's own `legend-reform`/`legend-erode`
keyframes via `is-opening`/`is-closing` (animationend cleans up in chat-widget.ts, and a resize
across 640px mid-strike is cleaned there too, or the classes strand); below 640px the modal
slide stays — a full sheet rises, like the second sheet.

**The pressman's seal.** `.edition-row` sets the edition line against `.edition-seal`, an inline
guilloche SVG in `index.html` — hairline `currentColor` rings, engraved rather than printed. The
generator was a throwaway script; the SVG in the markup is the artifact. Few strands at low
frequency on purpose: dense banknote lacework collapses into gray tone at 56px, which the
two-tone rule does not allow.

## Shader Conventions

Shaders export `{ vertexShader, fragmentShader }` with GLSL template strings. Uniforms defined at
the top of each shader. Ping-pong buffering used for the displacement simulation.

`u_voidRect` fades the rose to void under the only type set on the table (the plate caption), so
it stays legible without a DOM backing. `ThreeManager.updateVoidRect` measures it.

`u_printDensity` multiplies luma *before* the Bayer threshold, so the print thins into sparser
dots and then stops — the plate coming off the table when a record takes its place. It is a
screen, not a fade: at 0.4 the bloom is still fully drawn, just carrying less ink, so the dither
structure survives all the way down. An opacity ramp on the canvas would instead cross-fade the
two-tone print through tones that are not in the palette. Eased in `SceneController.update` so
it rides the loop that is already running, and the mobile demand-render sleep now waits on it —
otherwise the loop dozes off mid-fade and leaves the print half-inked.

The CSS dissolve screens the legend's *type* through the same 8x8 matrix, authored as an SVG
data URI in `components.css`. The two cannot generate each other (one is a `DataTexture`, one a
data URI), so they are kept in step by hand — `shaders/dither.ts` is the source of truth.

### The table's depth

The table is not flat. One leafed cane (`assets/branch.glb`) enters from the top-right corner
and exits the frame, hung BEHIND the bloom at a real scene depth (`BRANCH.Z`), and the pointer
drives a pure camera translation (`setParallax`) — so the branch carries the parallax while
the bloom, which recovers 75% of the camera shift (`PARALLAX.ROSE_FOLLOW`, applied by
`applyRoseOffset`, the ONE writer of the group's x/y), sits nearly still. Two things here are
load-bearing and were learned the expensive way. Scale and frame-anchoring: a large element
that exits the frame reads as a branch of a plant just out of view, where the small floating
petal fragments this replaced read as debris. And quieting the bloom by counter-shift rather
than by shrinking camera travel: the bloom-to-branch differential has to clear a 2px dither
cell or the whole layering quantizes to stillness.

The branch is its own bake (`npm run bake:branch`, grown by
`scripts/scaffold/make_branch_blend.py` the way the bloom is grown by its scaffold): all
sage, an IDENTITY Furled key so the budless asset satisfies the pipeline's morph contract
unmodified, `--skip-centroid` because it has no spin axis, and a `Base` group painted on
every attachment row — without it the bake's origin-proximity rim inference inverts the rim
field on leaflets that point back toward the origin. At runtime it shares the rose shader
family but never the bloom's transforms (own group, directly in the scene), with the
divergences a branch needs: `u_depthLift` 0 (depth tone is referenced to the bloom's plane —
at branch depth it drives every fragment to void), openRamp collapsed, no wedge, a leafier
breeze. `u_printDensity` screens the whole target, so the branch lifts off the table with the
plate for free. Desktop only; hidden below 1024px; its load failure is caught separately and
can never cost the bloom.

The cursor moves the flower as one rigid object: the bloom LEANS away from a pointer near it
and springs back (`LEAN` in rose-params.ts, springs in scene-controller, added into
`setPrecession`'s writes — still the one writer of the group's rotation). Whole-object
rotation, not a vertex field: a per-vertex push was built and rejected because the dither
quantizes small incoherent motion into churning dots — only a large coherent silhouette
change reads through the screen. The lean's target ramps through zero at the bloom's anchor
(the direction flip there would otherwise jitter) and fades out by `LEAN.FAR`, so a pointer
parked over the sheet leaves the flower alone. `LEAN.MAX` is budgeted INSIDE the fit solve's
worst-case pose sweep; the FILL slack's only tenant is the parallax residual, and the breeze
stays inside `HULL_PAD`. When something must shrink, the dial is `LEAN.MAX` or a `PARALLAX`
amplitude — never `HULL_PAD`.

## Deployment

Docker multi-stage: Node.js 20 Alpine builder -> Nginx Alpine. See `Dockerfile` and `nginx.conf`.
