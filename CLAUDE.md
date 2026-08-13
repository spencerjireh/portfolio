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
row opens the **detail panel**, which is the only depth mechanism at every breakpoint.

Desktop lays the panel over the leaf's right edge; below 1024px it comes up as a full sheet and
behaves as a modal (body locked, focus trapped, `aria-modal`).

**Hover shows, click keeps.** On a pointer, hovering a row previews it *whether or not something
is pinned* — an earlier version stopped previewing once anything was pinned, which left the whole
leaf inert after the first click. The pin does not decide whether hovering works; it decides
where the reader lands when they stop. Move away and the sheet returns to the pinned record at
the scroll position it was left at (`pinnedScrollTop`). The manicule stays on the pinned row
throughout, because it marks the reader's place, not whatever is currently on the sheet.

Opening waits out a 120ms intent delay so crossing five rows to reach the sixth sets only the
sixth; once the sheet is up, swapping between rows is immediate. Moving onto the panel cancels
the settle, so a peek can be read.

The panel is a column stack — runner, scrolling text, catchword — so only the middle band moves:

- **Running head** (`Projects · Fig. 02 of 06`) locates the sheet in its register.
- **Arrows and ←/→** leaf through siblings without returning to the leaf. At either end the arrow
  is hidden rather than dimmed; a dimmed mark would be the only gray on the sheet.
- **Two columns**: text in `.panel-main` (capped at 62ch — the sheet is landscape, and uncapped
  the measure ran to ~85 characters), apparatus in `.panel-side`.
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
│   ├── detail-panel.ts        # The second sheet
│   ├── copy-email.ts          # Delegated; confirms in place
│   ├── rose-caption.ts        # Plate line in the void
│   └── chat-widget.ts         # Correspondence panel
└── webgl/
    ├── boot.ts                # Dynamic-import boundary: everything three.js is behind this
    ├── three-manager.ts       # Renderer, dither pass, void-rect clearing
    ├── scene-controller.ts    # Mouse tracking, idle, bloom reveal
    ├── rose-mesh.ts           # GLB load + morph target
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

## Shader Conventions

Shaders export `{ vertexShader, fragmentShader }` with GLSL template strings. Uniforms defined at
the top of each shader. Ping-pong buffering used for the displacement simulation.

`u_voidRect` fades the rose to void under the only type set on the table (the plate caption), so
it stays legible without a DOM backing. `ThreeManager.updateVoidRect` measures it.

## Deployment

Docker multi-stage: Node.js 20 Alpine builder -> Nginx Alpine. See `Dockerfile` and `nginx.conf`.
