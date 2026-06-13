# Changelog

All notable changes are documented here. Format loosely follows [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

### Changed
- **Editor pointer model ported from Excalidraw** (`packages/excalidraw` App pointer handling) instead of the hand-rolled version. A `pointerDownState` captures the hit + origin but commits to nothing until the pointer travels past `DRAGGING_THRESHOLD` (10px, Excalidraw's constant), so a click never becomes an accidental nudge. Double-click is detected by comparing successive hit-test results within a 350ms window (not raw `evt.target`, which pointer-capture retargets to the svg) — replaces the brittle capture-phase tap hack. Marquee selection is now directional like Excalidraw (issue #692): drag-right requires full enclosure, drag-left selects on touch/intersect. Hidden components are excluded from selection.

### Added
- **Embedded title + subtitle.** The diagram title/subtitle now render inside the SVG (negative-y band, no content shift), so PNG/SVG export carries them — previously they lived in the HTML chrome and were cropped out of exports. The legend already lived in-SVG.
- **Double-click element editor.** In edit mode, double-clicking a component, connection, or group opens an inline dialog: edit title/sublabel, a multiline feature-bullet textarea (one bullet per line), permission, and a Visible toggle. Boxes re-size and boundaries restretch live. Inline **markdown** — `**bold**`, `*italic*`, `` `code` `` — renders as styled `<tspan>`s (the canonical SVG idiom; no heavyweight md library needed). Edits serialize into `.arch`.
- **Hide / show.** `{hide}` on a component or connection in `.arch` (and the dialog's Visible toggle) keeps the element in the source but `display:none` in the render — toggle elements on/off without deleting them.
- **More size knobs.** `set icon <m>` (logo/glyph size) and `set border <m>` (box stroke width) join `set font` / `set stroke`. All four persist through the editor.
- **Flow animation.** `set animate on` rides a SMIL flow dot along every connection (speed ∝ length, colored by variant); a Pause/Play-flow toolbar button calls `svg.pauseAnimations()`. Pure SMIL — ships inside the SVG export, no JS runtime needed to replay.

### Added
- **Banded "poster" layout for plane-heavy systems.** The heuristic band engine now competes as a scored candidate against every ELK attempt (score = aspect distance + total edge length + canvas waste), and wraps its flow columns into rows toward the print aspect — group-level wrapping with gutter routing, so edges do not snake the way ELK MULTI_EDGE wrapping does. A 50-component microservice platform now lands at ~1.2:1 with edge/services/data-plane bands instead of a 3:1 strip. ELK attempt matrix also gained coarse-band partitioned candidates and per-attempt debug scores (ARCHIFY_DEBUG=1).
- **`set font <m>` / `set stroke <m>`.** Font-size and line-thickness multipliers applied across components, labels, bullets and connection strokes; auto-sizing scales boxes to match. Persisted by the editor.
- **Rubber-band multi-select.** In edit mode, dragging on empty canvas (including inside a group frame) draws a marquee; intersecting components highlight blue and drag together as one unit. Arrows are not selectable — they follow their endpoints. Group frames now drag only by their dashed border or label (within 14px), freeing the group interior for selection.

### Fixed
- Label sampler escalates to off-segment offsets (up to ±80px) so short adjacent-box edges (e.g. a CDC link between neighboring stores) always find a clear label spot.
- elkjs crash when MULTI_EDGE wrapping combines with EDGE_LENGTH post-compaction (disabled for wrapped attempts).

### Added
- **Brand logos by name.** Components resolve a real product logo from the `simple-icons` package (3400+ brands): explicitly via `{icon: postgresql}` in the `.arch` DSL / `icon` in JSON, or auto-guessed from the label ("PostgreSQL 17" → postgresql, "Kafka 3.8" → apachekafka via alias table, OpenBao/vLLM/Milvus/Istio/Kong/Keycloak/Next.js all covered). Logos are inlined as `<symbol>` paths colored by the type accent — output stays self-contained, no icon CDN. Unresolved names warn and fall back to the per-type glyph. Component lines now parse any number of `{perm: ...}`/`{icon: ...}` attribute braces.

### Added
- **Component + boundary icons.** Every architecture component renders a per-type icon chip (monitor/gear/cylinder/shield/arrow/cloud/person) left of a now left-aligned title/sublabel, and boundary labels carry a kind icon — the hero-image card style. Icons are inline SVG `<symbol>`s filled via the existing `t-<type>` accent classes, so they theme-switch with everything else and the output stays self-contained (no icon CDN).
- **`set theme light|dark`.** Picks the default theme for first paint (template normally falls back to `prefers-color-scheme`); the toolbar toggle and a saved user preference still win afterwards. Schema: `meta.theme`.

### Changed
- `autoSize()` accounts for the 29px icon inset so left-aligned titles never clip.

### Added
- **Layout knobs** (adopted from the DHTMLX layout-API survey): `meta.spacing` — a multiplier over every ELK node/edge gap (their `graphPadding` idea, but proportional); `meta.edgeStyle: "direct"` — diagonal polyline connectors (their "direct mode") as an alternative to the default orthogonal routing. In the `.arch` DSL: `set spacing 1.3`, `set edgeStyle direct`, `set aspect 1.4`; the editor's Save .arch persists them.

### Added
- **Draggable arrows.** In edit mode every connection gets a wide invisible hit path; grab any interior segment and slide it perpendicular to its direction (a straight arrow grows a bend pair first). Endpoints re-anchor along their box border so stubs stay orthogonal and attached. ELK's collinear duplicate bend points are normalized before segment ops.
- **Edge route pins in `.arch`.** Connections accept a full polyline pin — `a ==> b : label [perm: x] @ x1,y1 x2,y2 ...` — and "Save .arch" writes every edge's current geometry, so a re-render reproduces dragged arrow shapes exactly (byte-deterministic). Delete the pin to hand the edge back to the router.
- **Collision-aware live re-routing.** The editor's post-drag router now runs the same shortest-collision-free candidate ladder as the CLI (arrows are repelled by all component boxes with a 6px margin) instead of naive center mid-routing; pinned-route labels still get a sampled clear spot on re-render.

### Changed
- **Aspect tuning no longer wraps layers.** ELK layer wrapping (MULTI_EDGE) met the print ratio but made edges snake around wrapped rows — violating the shortest-arrow rule. Replaced with an iterative scheme: plain layered layouts (edges stay shortest) are run with progressively narrower boundary-group grids (group aspect 2.4 → 0.7) and the result whose width:height ratio lands closest to the target wins. VDS reference: 1.73:1 with no snaking edges.
- **Edge-length compaction.** Adopted from the ELK layered reference after doc verification: `elk.layered.compaction.postCompaction.strategy: EDGE_LENGTH` and `compaction.connectedComponents: true` — post-compaction explicitly minimizes total edge length (16.0k px total, 57 bends across 26 edges on the VDS reference).

### Added
- **Group dragging.** Boundary frames render as `g[data-boundary]` and the editor drags a whole group (frame + every member + their edges) by grabbing the dashed frame or its label; dragging a single member stretches its boundary live to keep wrapping it.
- **Live overlap guard.** While editing, components closer than the validator's 8px minimum are outlined red and "Save .arch" refuses with the offending pair list — an editor session can no longer produce a file the renderer would reject.
- **Print-aspect rule.** ELK layouts now wrap layers (`elk.layered.wrapping.strategy: MULTI_EDGE`) toward a target width:height ratio — default 1.6, tunable per diagram via `meta.aspect` — so big systems stop spreading into unprintable landscape strips (the VDS reference diagram went from 2.68:1 to 1.46:1, near A4 landscape).

### Fixed
- Post-drag edge re-routing picks facing sides from the dominant axis gap, keeping live-edited arrows orthogonal and axis-aligned instead of clinging to the sides chosen by the original layout.

### Added
- **ELK layout backend.** `renderers/architecture/elk-adapter.mjs`: when `elkjs` is installed, auto layout runs through the Eclipse Layout Kernel (layered algorithm, `INCLUDE_CHILDREN` compound hierarchy, orthogonal edge routing, ELK-placed edge labels) — global crossing minimization and short readable arrows that the heuristic engine cannot match. Edge-section coordinates are resolved against their ELK `container` frame; edge-less boundary groups are shaped into grids via invisible ordering chains (ELK would otherwise stack them into one tall layer). The heuristic engine remains the zero-dependency fallback.
- **`.arch` text DSL.** `renderers/architecture/arch-dsl.mjs` + `.arch` input support in the shared CLI: a mermaid-weight syntax for architecture diagrams with something mermaid/C4 lack — first-class permission annotations (`[perm: ...]` on edges, `{perm: ...}` on components, rendered as lock-tagged labels). Arrows: `-->` default, `==>` emphasis, `-.->` dashed, `~~>` security. `parse()`/`serialize()` are lossless inverses (by id); a fully `@ x,y`-pinned file parses as `layout: "manual"`.
- **In-browser drag editor with exact save-back.** Generated architecture HTML embeds the post-layout IR and an editor: an Edit toolbar button enables dragging components (8px snap) with live orthogonal edge re-routing; "Save .arch" downloads the diagram as DSL source with every position pinned. Re-rendering that file is byte-deterministic — the edited layout reproduces exactly.
- **Manual-mode edge router.** `routeConnections()` in `auto-layout.mjs`: pinned/hand-placed diagrams without explicit routing hints get the same shortest-collision-free candidate ladder and label sampling as auto layouts, so a dragged-and-saved file re-renders with clean edges. Explicit `route`/`fromSide`/`labelDx`-style hints are always respected.

### Changed
- `loadDiagram` is now async (dynamic DSL import); all five renderers `await` it.
- `schemas/architecture.schema.json`: connections accept `perm` and pre-routed `points`.

### Added
- **Architecture auto-layout.** `renderers/architecture/auto-layout.mjs`: when `meta.layout` is `"auto"` or any component omits `pos`, the renderer assigns every coordinate itself. Pipeline: size from content -> group by boundary membership -> classify bands (flow / data / external rails, with source-only externals on the left) -> longest-path layering of the flow groups -> grid packing per group -> orthogonal edge routing through component-free gutters, picking the shortest collision-free candidate from a route-family ladder with lane spreading, and sampling a clear spot for each connection label. Output is plain IR (`pos`/`size`/`via`/`fromSide`/`toSide`/`labelAt`), so the existing validator still gates the result.
- **Component feature bullets.** Components accept `bullets: [string]` (max 6) and render as capability cards: title, accent sublabel, left-aligned bullet list. Boxes self-size from their content (also in hand-placed diagrams when `size` is omitted).
- **Auto-layout example + tests.** `archify/examples/microservices-auto.architecture.json` (rendered to `examples/microservices-auto-rendered.html`, wired into `render-examples.mjs`) and `archify/test/auto-layout.test.mjs` (5 tests: validator-clean render, no-overlap guarantee, routed vias, bullet sizing, manual-pos untouched).

### Changed
- `schemas/architecture.schema.json`: `pos` is now optional (auto-layout fills it), `meta.layout` enum (`auto`/`manual`) and component `bullets` added.

## [2.6.0] — 2026-06-12

### Added
- **Architecture renderer.** The default, highest-traffic mode now has a constrained renderer (`renderers/architecture/render-architecture.mjs`) and JSON Schema (`schemas/architecture.schema.json`), bringing it to validation parity with the four typed modes — without auto-layout. Claude still picks all coordinates (`pos`/`size`); the renderer handles the mechanical work: the two-rect `c-mask` pattern, arrows-before-boxes z-order, an auto-built legend, and an auto-fitted `viewBox`.
- **Boundaries from `wraps`.** A `region` or `security-group` boundary lists the component ids it encloses; the renderer computes the box with correct 30/50 padding automatically, eliminating the hand-arithmetic that caused the v2.2.1 padding bug.
- **Architecture example.** Added `archify/examples/web-app.architecture.json` rendered to `examples/web-app-rendered.html`, wired into the golden suite (5th entry).
- **Geometry unit tests.** `archify/test/geometry.test.mjs` directly tests the pure helpers every renderer depends on (`rectsOverlap`, `anchor`, `roundedPath`, `labelPoint`, `chosenSide`, `textUnits`, …) — previously covered only transitively by golden byte-compares.
- **Layout-rule coverage matrix.** `archify/test/layout-rules.test.mjs` drives one minimal-violation case per high-value layout rule across all five modes and asserts the error message carries its numeric threshold and remediation hint (the LLM-facing DX contract).
- **Degraded-mode fuzz net.** `archify/test/degraded.test.mjs` asserts that type-wrong-but-JSON-legal input always fails friendly (non-zero exit, no `TypeError`, no `NaN`/`undefined` written) and that valid order-shuffles always render.

### Changed
- `npm test` now runs the golden suite plus `node --test test/*.test.mjs` (geometry, layout-rules, degraded). The `architecture` schema is registered in `validator.mjs` and covered by `render:examples`.
- `textUnits` now counts supplementary-plane CJK and emoji as double-width (added the `u` flag and astral ranges).

### Fixed
- **Degraded-mode robustness (no ajv).** A type-wrong top-level field (e.g. `nodes: "oops"`) or a missing coordinate field (e.g. a node with no `col`) previously threw a raw `TypeError` before the friendly checks ran, or exited 0 while writing `<rect x="NaN">` into the HTML. Renderers now coerce non-array fields via `asArray`, guard non-finite coordinates with `isFinitePoint`, and validate `cards`/`messages`/`segments`/`activations` are arrays — so malformed input always produces an actionable message instead of a crash or silent corruption.

## [2.5.0] — 2026-06-11

### Added
- **Workflow diagram mode.** Archify now includes a renderer-backed workflow diagram type for technical flows, approval chains, tool calls, CI/CD paths, runbooks, and process ownership diagrams. Workflow diagrams use a JSON IR with lanes, nodes, routed edges, and summary cards, then render into the same standalone HTML shell with theme toggle and export menu.
- **Workflow JSON Schema.** Added `archify/schemas/workflow.schema.json` to document and validate the workflow IR shape.
- **Workflow example.** Added a rendered agent tool-call workflow example at `examples/workflow-agent-tool-call-rendered.html`.
- **Sequence diagram mode.** Added a renderer-backed sequence diagram type for API call chains, request lifecycles, cache fallback paths, authentication checks, async trace emission, and service interactions over time.
- **Sequence JSON Schema.** Added `archify/schemas/sequence.schema.json` to document and validate the sequence IR shape.
- **Sequence example.** Added a rendered cache-miss request sequence example at `examples/sequence-cache-miss-request.html`.
- **Sequence README preview.** Added a rendered sequence screenshot to the README preview flow.
- **Data-flow diagram mode.** Added a renderer-backed data-flow diagram type for analytics pipelines, ETL/ELT, PII isolation, governance boundaries, data lineage, warehouse sync, and downstream consumers.
- **Data-flow JSON Schema.** Added `archify/schemas/dataflow.schema.json` to document and validate the data-flow IR shape.
- **Data-flow example.** Added a rendered product analytics data-flow example at `examples/dataflow-product-analytics.html`, plus a README preview screenshot.
- **Lifecycle diagram mode.** Added a renderer-backed lifecycle/state-machine diagram type for object lifecycles, wait states, retries, cancellation, timeout, terminal states, and recovery paths.
- **Lifecycle JSON Schema.** Added `archify/schemas/lifecycle.schema.json` to document and validate the lifecycle IR shape.
- **Lifecycle example.** Added a rendered agent-run lifecycle example at `examples/lifecycle-agent-run.html`, plus a README preview screenshot.
- **Runtime JSON Schema validation.** All four typed renderers validate their JSON IR against the published schemas via ajv (draft 2020-12); violations exit non-zero with path-prefixed error messages, and error paths carry element ids (e.g. `/nodes/3 (id/label: "router")`). When dependencies aren't installed, the renderer warns and skips schema validation gracefully — layout checks still run.
- **GitHub Pages landing page.** Added a product landing site under `docs/` plus a repository social preview image.
- **Mermaid as an input dialect.** New `SKILL.md` section maps `flowchart` → workflow, `sequenceDiagram` → sequence, and `stateDiagram` → lifecycle so Claude can accept pasted Mermaid and lay out from scratch (prompt engineering, no parser) — closing roadmap item P2.
- **Label collision detection.** New validation checks flag label-vs-node and label-vs-label collisions, plus node labels overflowing their boxes.
- **CJK-aware text width estimation.** Full-width characters count as 2 units, and the template plus exported-SVG font stacks gained PingFang SC / Microsoft YaHei / Noto Sans CJK SC fallbacks.
- **Golden test suite.** `archify/test/golden.mjs` byte-compares the four rendered examples, runs 6 negative validation cases (schema + layout), and checks `web-app.html` template freshness and version sync — wired to `npm test`.
- **Example re-render script.** `archify/test/render-examples.mjs` re-renders every example in one shot via `npm run render:examples`.
- **CI workflow.** `.github/workflows/ci.yml` runs the test suite on a Node 20/22 matrix and verifies `archify.zip` freshness by rebuilding and diffing.
- **Release workflow.** `.github/workflows/release.yml` builds the zip on `v*` tags, verifies the tag matches `package.json`, and attaches the artifact to the GitHub Release.
- **Zip build script.** `scripts/build-zip.sh` builds `archify.zip` from `archify/` (including `package.json`, the lockfile, and the newly bundled `archify/LICENSE`; excluding `node_modules`). `package.json` declares `engines.node >= 18`.
- **Workflow preview image.** Added `docs/assets/archify-workflow.png` (4× dark export) — workflow was the only diagram type without a preview screenshot.
- **Generator metadata & accessibility.** Generated HTML carries `<meta name="generator" content="archify 2.5.0">`; the SVG root gets `role="img"` + `aria-label`, toasts get `role="status"`, and the export menu fixes focus return to the trigger, ArrowDown-to-open, and separator ARIA.
- **Async Google Fonts loading.** The `media="print"` onload trick plus preconnect and a noscript fallback mean an offline or slow network no longer blocks first paint.
- **Theme FOUC guard.** An early script in `<head>` applies the stored theme before first paint, and pages without an explicit preference now follow live system theme changes.
- **`--text-faint` UI variable.** Menu hints and the footer now meet contrast standards; the SVG `t-dim` color is unchanged.

### Changed
- **Template responsive polish.** The shared HTML template now handles narrow viewports better: the toolbar no longer overlaps the title, diagrams can scale down to the available width, and cards stack cleanly on mobile.
- **Subtle swimlane styling.** Added `c-lane` for workflow/process swimlanes so workflow boundaries do not visually overpower the main path.
- **Lifecycle diagram reworked as a phase map.** The lifecycle visual model was redesigned across several composition passes: phase bands, decluttered middle lanes, and refined transition labels.
- **Shared renderer code.** The typed renderers share `utils.mjs` (with hardened template slot replacement), and this release extracts `renderers/shared/geometry.mjs` (geometry/class maps), `cli.mjs` (CLI head/tail), and `schemas/common.schema.json` (`$ref`-shared id/point/componentType/variant/cards definitions). ajv now runs in strict mode.
- **Validation error messages rewritten.** Every check now reports numeric thresholds, the valid range, and which field to change.
- **`SKILL.md` restructured (433 → ~205 lines).** New Setup section (npm install, graceful degradation, architecture-mode fallback when no shell is available), per-mode JSON examples upgraded from empty skeletons to renderable snippets (all verified to pass first try), per-mode layout budgets (columns/rows/coordinate ranges/spacing), documented lifecycle reserved-lane (`main`/`terminal`) semantics, a 6-item machine-checkable architecture-mode checklist, a pointer to the renderer README for depth, and corrected viewBox guidance. Frontmatter version is 2.5 and the description gained Mermaid/flowchart trigger words.
- **Lifecycle band titles.** Band titles now render from lane labels (the schema-required field is finally used), the main track length derives from actually occupied columns, and a missing `main` lane is a validation error.
- **Sequence timeline scaling.** The timeline scales with viewBox height (taller viewBox = more timeline room), and segments are validated (`to > from`, within the canvas).
- **Workflow sizing defaults.** Omitting the viewBox now auto-computes height from the lane count, and the default width dropped 1000 → 720, eliminating 320px of dead space.
- **Schema limits tightened.** Column caps added (workflow `col ≤ 5`, lifecycle `col ≤ 4`), sequence messages require `y ≥ 160`, and viewBox minimums are stricter.
- **Exported SVG embeds only SVG-relevant CSS.** ~9 KB of toolbar/cards/print rules are stripped from `.svg` downloads.
- **Download filename cleanup.** The redundant `-diagram` suffix is stripped from export filenames.
- **Docs images consolidated under `docs/assets/`.** `examples/images/` is removed, the orphaned `archify-print.png` deleted, and `archify-lifecycle.png` regenerated with the new band titles.
- **Docs accuracy.** README's "~3 KB embedded JS" corrected to ~19 KB; "4× export" is now documented as *up to* 4× (oversized diagrams automatically step down to 3×/2× via `pickSafeScale`); and "zero dependencies" is scoped to the generated HTML only — the renderers need `npm install` for ajv.

### Fixed
- **`applyTemplate` slot corruption.** Slot replacement now uses a function replacer, so `$&`, `$'`, `` $` ``, and `$$` in titles or labels no longer corrupt the output.
- **Lifecycle overlap detection across lanes.** Overlap checks now compare all state pairs across lanes — previously, identical coordinates in different lanes produced zero errors.
- **Sequence vertical-spacing false positives.** The spacing check now only fires for messages whose horizontal spans actually overlap, eliminating false reports on parallel messages.
- **Zero values swallowed.** `bias: 0` / `channelX: 0` / `channelY: 0` now use `??` instead of `||`, so schema-legal zero values are respected.
- **Workflow `fromSide`/`toSide: "auto"`.** Removed from the schema and normalized in code — an explicit `"auto"` used to anchor edges to the wrong side.
- **Route enums converged.** Workflow drops `drop-right`/`drop-left`/`same-lane` (byte-identical output to `drop`/`straight`); lifecycle drops `raise`, removes the dead `bias` field, and adds `cornerRadius` (the renderer read it but the schema rejected it).
- **Light-theme exports kept dark swimlanes.** The export pipeline now scans the stylesheet for CSS variables at runtime instead of using a hardcoded list — `--lane-fill`/`--lane-stroke` were slipping through, and newly added variables can no longer be missed.
- **Safari Copy PNG.** `ClipboardItem` is now constructed synchronously inside the user gesture (with a `Promise<Blob>` value), with a fallback path.
- **`localStorage` guarded.** All access is wrapped in try/catch, so disabled storage no longer takes down theme, export, and keyboard shortcuts together.
- **Print palette completed.** Print styles now carry a full light palette (no more neon strokes when printing from the dark theme), and the footer keyboard-shortcut hints are hidden in print.
- **Stale `archify.zip`.** Rebuilt — it had fallen 3 commits behind and was missing `renderers/shared/` and `package.json`; CI now enforces zip freshness.

## [2.4.0] — 2026-04-18

### Changed
- **Download SVG is now dual-theme self-contained.** The exported `.svg` ships with BOTH dark and light CSS variable sets plus a `@media (prefers-color-scheme: light)` rule. Embedding the file via `<img src="x.svg">` in a GitHub README (or any host that exposes a color scheme) makes it follow the reader's dark/light preference automatically — no more shipping two PNGs wrapped in `<picture>`. The root `<svg>` no longer carries a `data-theme` attribute, so the media query can actually take effect; downstream consumers can still force a theme via `svg[data-theme="light"]` / `svg[data-theme="dark"]`.
- **`serializeSvg(scale, opts)`** grew a second argument: `opts.autoTheme: true` switches on the new dual-theme path. The raster pipeline (PNG / JPEG / WebP / Copy to clipboard) explicitly does NOT set it, so those paths keep locking colors to the viewer's current theme — canvas rasterization needs deterministic output and a raster can't react to `prefers-color-scheme` after encoding.
- **Background rect in auto-theme mode** now carries `class="c-bg-rect"` + `rect.c-bg-rect { fill: var(--bg); }` instead of a baked-in color, so the backdrop swaps along with the variables.

### Why
The v2.0 SVG export was good, but single-theme — users who wanted README embedding still had to export one PNG per theme and wrap them in `<picture><source media="(prefers-color-scheme: dark)">`. A single SVG that already knows both themes cuts that down to `![](archify.svg)`.

## [2.3.1] — 2026-04-15

### Fixed
- **Stale docs referencing the removed scale selector.** `SKILL.md` frontmatter version bumped `2.0` → `2.3`; the two "2x retina" bullets (lines 18, 233) rewritten to describe the current 4× native pipeline + clipboard copy. `README.md` cleaned up in four places: intro paragraph, "What's new" table (now includes v2.2 column), "Export menu" description (no more "scale selector"), and technical-details section (accurate 4× native-rasterization description, not `Image + 2x canvas`).
- **Canvas-size clamp for large diagrams.** `rasterize()` now picks the largest integer scale in `{4,3,2,1}` whose `viewBox × scale × scale` fits under a 16 Mpx cap — enough to cover older iOS Safari's silent "blank canvas" ceiling. Default diagrams (viewBox ≈ 1000×680) stay at 4×; only unusually large viewBoxes (say, 1600×1200) step down to 3× automatically.
- **`?openExport=1` race with font loading.** Replaced the 60 ms `setTimeout(open)` with `document.fonts.ready.then(open)` (+ double `requestAnimationFrame` to let layout settle). Slow connections no longer get a flashed / mispositioned menu on first paint.

### Added
- **Export menu visual grouping.** Two `<hr role="separator">` dividers split the menu into three sections: *Copy to clipboard*, *Download raster (PNG / JPEG / WebP)*, *Download vector (SVG)*. Makes scanning faster and disambiguates "Copy PNG" vs "Download PNG" at a glance.
- **Renamed "Copy PNG" → "Copy to clipboard"** with `PNG` moved to the hint badge on the right. The destination ("clipboard") is now in the primary label instead of inferred from context.
- **Print stylesheet polish.** Added `@page { size: landscape; margin: 1.5cm; }`, expanded container width in print, switched the summary-card grid to two columns in print so the third card doesn't orphan onto a second page, and added `page-break-inside: avoid` for older browsers that don't understand `break-inside`.

## [2.3.0] — 2026-04-15

### Fixed
- **Raster exports are now genuinely sharp.** Previously the browser rasterized the serialized SVG at its natural `viewBox` dimensions (e.g., 1000×680), and then `ctx.drawImage(img, 0, 0, width*scale, height*scale)` bitmap-upsampled that raster onto the canvas — which just blew up the pixels and produced a soft image. The new flow sets the serialized SVG's `width`/`height` to `4 × viewBox` so the browser rasterizes the vectors at target resolution natively; the canvas then draws at the image's natural size with no scaling. Result: text edges, arrow heads, and stroke details that are actually crisp at 4×.

### Removed
- **Scale selector (1× / 2× / 4×).** The selector introduced in 2.1 encouraged picking a low scale to "save file size", which (combined with the upsampling bug above) always produced the softest output. Replaced with a single hardcoded 4× render on every raster export. PNG file sizes grow ~3–4× but the output is visibly sharper. A typical diagram exports to 4000×2720 (~300–700 KB PNG).
- `Left` / `Right` arrow key binding (used by the selector) removed from the menu keyboard nav. Up/Down/Home/End/Esc/Tab all preserved.
- `archify-export-scale` localStorage key is no longer read or written (old values are harmless leftovers).

### Changed
- Toast no longer includes the scale suffix — now just "Copied PNG to clipboard" since the scale is always 4×.
- JPEG/WebP quality bumped from 0.92 to 0.95 (file-size delta is tiny at 4× but the encoded edges look cleaner).

## [2.2.1] — 2026-04-15

### Fixed
- **Security group label crowding.** The `sg-name :port` label on the dashed rose boundary sat only ~1px above the Load Balancer box inside it (boundary `y=265 h=80`, inner box `y=280`, label baseline `y=279`). Bumped the boundary to `y=250 h=100` and moved the label to `y=268`, giving ~12px clear gap between the label baseline and the inner component. Same pattern documented in `SKILL.md` so Claude stops generating crowded boundaries.

### Changed
- `SKILL.md`: new **Security Group & Region Boundary Padding** section with the 30/50 offset rule (boundary `y = inner.y - 30`, `h = inner.h + 50`, label baseline 18px below boundary top) and a concrete code example.

## [2.2.0] — 2026-04-15

### Added
- **Print stylesheet.** <kbd>Cmd</kbd>+<kbd>P</kbd> (or browser print) now produces a clean, print-ready page: toolbar and toasts hidden, dark background replaced with white, grid removed, card/container borders switched to light gray, `break-inside: avoid` on diagram + cards so nothing splits mid-element. Works regardless of current theme.
- **Font fallback improvement for exported images.** The serialized SVG now includes a `local()`-only `@font-face` block for JetBrains Mono at weights 400/500/600/700 so that raster exports can pick up a locally-installed JetBrains Mono (common on developer machines) and fall through cleanly to `ui-monospace` / Menlo otherwise. Previously the sandboxed image-rendering context couldn't reach the Google Fonts URL in the `<link>`, resulting in plain monospace even when users had the font installed.
- `archify-print.png` screenshot wired into the README preview section.

## [2.1.0] — 2026-04-15

### Added
- **Copy PNG to clipboard.** New menu action writes the diagram straight to the system clipboard via `ClipboardItem` / `navigator.clipboard.write` so it can be pasted into Slack, Notion, GitHub, Figma, Keynote, etc. Item is dimmed on browsers that don't support clipboard image writes.
- **Export scale selector (1× / 2× / 4×)** at the top of the Export menu. Raster downloads and Copy use the selected scale. Selection persists in `localStorage`. Keyboard: <kbd>←</kbd> / <kbd>→</kbd> switch scale.
- **Toast feedback** — brief "Copied PNG to clipboard (2×)" confirmation after successful copy.
- **URL parameter `?openExport=1`** — auto-opens the Export menu on load. Primarily for deterministic screenshots and live demos.
- Screenshot showing the Export menu open (`examples/images/archify-menu.png`) wired into the README preview section.

### Changed
- Export menu items renamed from `PNG / JPEG / WebP / SVG` to `Download PNG / JPEG / WebP / SVG` to disambiguate from the new `Copy PNG` action above.
- `SCALE` constant replaced by `getScale()` reading from the radiogroup; scale flows through `rasterize()` and clipboard copy alike.

## [2.0.0] — 2026-04-15

First Archify release. Fork / rewrite of
[`Cocoon-AI/architecture-diagram-generator`](https://github.com/Cocoon-AI/architecture-diagram-generator)
v1.0 (MIT).

### Added
- **Dark / Light theme toggle** on every generated diagram. Persists in `localStorage`, respects `prefers-color-scheme` on first visit, overridable per-page via `?theme=dark|light` URL parameter.
- **Client-side export menu**: PNG, JPEG, WebP (all 2× retina) and SVG (vector, styles inlined).
- **Keyboard shortcuts**: <kbd>T</kbd> toggles theme, <kbd>E</kbd> opens the Export menu. Menu supports <kbd>Arrow</kbd> / <kbd>Home</kbd> / <kbd>End</kbd> / <kbd>Esc</kbd> / <kbd>Tab</kbd>.
- **WebP support detection** — menu item is disabled on browsers that can't encode WebP (older Safari) instead of silently saving a mislabeled PNG.
- **CSS-variable theme system**: every color lives in a `:root` / `[data-theme="light"]` pair, so both themes render from one SVG markup.
- **Semantic SVG classes** in the template: `.c-frontend` / `.c-backend` / `.c-database` / `.c-cloud` / `.c-security` / `.c-messagebus` / `.c-external` plus matching `t-*` text color helpers, `a-*` arrow variants, and `c-mask` / `c-security-group` / `c-region` boundary classes.
- **Accessibility**: ARIA roles on the toolbar (`role="toolbar"`, `role="menu"`, `role="menuitem"`), `aria-expanded` / `aria-haspopup` / `aria-pressed` wired up, `:focus-visible` outline, full keyboard navigation.
- `v2.0.0` zip package renamed to `archify.zip`; skill identifier is now `archify` so it doesn't collide with users who still have the v1 skill installed.
- `CHANGELOG.md` (this file).

### Changed
- `SKILL.md` rewritten to steer Claude toward the class-based, themeable system. Contains an explicit "Cardinal Rule: Use CSS Classes, Not Inline Colors" section and a full class reference.
- `README.md` rewritten around the new feature set; adds an Attribution section linking the original project.
- Example page (`examples/web-app.html`) regenerated using the v2 template so the live demo actually exhibits the theme toggle and export menu.

### Removed
- Hardcoded `fill` / `stroke` attributes on SVG components — they broke theme switching and are banned by the new `SKILL.md`.
- v1.0 example HTMLs (dark-only, no toolbar) to avoid showing stale output.

### Fixed
- **Light-mode exports rendered in dark mode.** The serialized SVG injected the resolved theme variables *before* the host stylesheet, which placed the `:root, [data-theme="dark"] { ... }` rule later in the cascade and overrode the chosen theme. The export pipeline now appends the resolved `:root, svg { ... }` variable block *after* the host CSS so it wins cascade order.
- Filename sanitizer now strips leading and trailing hyphens (previously left artifacts like `-project-name-.png` when the title still contained placeholder brackets).

### Known limitations
- Exported raster images render text in the system monospace fallback (`ui-monospace` / Menlo / Consolas), not JetBrains Mono. The browser's sandboxed image-rendering context can't fetch Google Fonts. Install JetBrains Mono locally for pixel-perfect exports.

---

Original v1.0 design (dark theme, palette, grid background, summary-card layout, JetBrains Mono typography) belongs to Cocoon AI and is preserved.
