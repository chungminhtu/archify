# Archify Fork — Project Handoff

Paste-ready context to continue in a new chat. Last updated after the
"single-vs-double click at pointerup" drag fix (commit `e5ddb82`).

---

## GOAL (the mission): make the in-browser EDITOR self-sufficient

Everything must be doable LIVE in the editor (open the HTML, edit, save) —
NOT by hand-editing `.arch` text and re-rendering. The editor already does:
drag boxes/groups/arrows, marquee multi-select, double-click dialog (text /
multiline / markdown / hide toggle), animation play-pause, exact Save-back.

RULE: nothing counts as done without a passing Playwright e2e test (headless,
drives the real UI, asserts SVG/IR, screenshot, loop-fix). Self-claims are not
accepted. As of 2026-06-13 every editor feature below is e2e-VERIFIED and the
magnet bug is FIXED — see the status table and the proof report.

What's MISSING to reach the goal (editor-only focus):

1. **Live size controls in the toolbar** — font size, line/arrow thickness,
   icon size, border thickness. Today these ONLY exist as `.arch` `set font /
   set stroke / set icon / set border` text → require re-render. The user wants
   interactive controls (sliders or +/- buttons) that update the SVG live and
   persist into Save .arch. THIS IS THE NEXT TASK.
2. **In-browser `.arch` import** — load a `.arch` file into an open editor and
   redraw (for editor-saved = fully-pinned files, no layout engine needed;
   client-side parse + redraw).
3. **Drag → true auto re-layout** in the browser (currently drag only re-routes
   edges; full re-layout needs ELK in-browser or an unpin+re-render path).

Out of scope for now: sequence-diagram mode, the vds-diagram dual output.
Focus = editor features above, in that priority order.

### Editor feature status — e2e-VERIFIED (2026-06-13)

Every row below is now proven by a headless Playwright harness that drives the
real editor UI and asserts the resulting SVG/IR, capturing a screenshot per
feature. Last run: **28/28 assertions across 15 features**, source
`vds-architecture.arch`. Re-run + regenerate the report:
```
cd /Volumes/DATA/AHT/archify/archify           # playwright symlinked into node_modules
ARCH=/Volumes/DATA/AHT/microservice/vds-architecture.arch node test/e2e/editor.e2e.mjs
node test/e2e/make-report.mjs                   # -> test/e2e/proof/report.html
```
Proof bundle: `archify/test/e2e/proof/` — `report.html` (open it),
`shots/*.png` (the captured frames), `results.json` (raw verdicts the report
renders; nothing in the report is hand-authored).

| Editor feature | Status | Proven by (test key) |
|---|---|---|
| Magnet — arrows never cross a non-endpoint box (static) | ✅ FIXED + proven | `magnet-static` |
| Magnet — arrows avoid boxes after a live drag (re-route) | ✅ FIXED + proven | `magnet-drag` |
| Drag reposition + exact save-back (byte-deterministic) | ✅ proven | `drag-save` |
| Drag whole group (not single item) | ✅ proven | `group-drag` |
| Drag arrows (segment slide), endpoints re-anchor | ✅ proven | `arrow-drag` |
| Drag-select multiple (marquee) + drag together | ✅ proven | `marquee` |
| Double-click element → edit dialog | ✅ proven | `dialog` |
| Edit text in dialog | ✅ proven | `edit-text` |
| Multiline text | ✅ proven | `multiline` |
| Markdown in text (**bold** → tspan) | ✅ proven | `markdown` |
| Turn element on/off (hide toggle) | ✅ proven | `hide-toggle` |
| Animation play/pause button | ✅ proven | `animation` |
| Title + legend embedded + in export | ✅ proven | `title-legend` |
| Click-then-drag drags (not dialog) — the v5 fix | ✅ proven | `click-then-drag` |
| No uncaught page errors during the session | ✅ proven | `no-errors` |

**THE MAGNET FIX** (was CONFIRMED BROKEN): the band-engine router used to emit a
direct line straight through boxes whenever its candidate ladder found no clean
route (5 such crossings on the VDS diagram). It is now backed by a shared
grid-based **orthogonal A\*** obstacle router — `orthogonalRoute()` in
`auto-layout.mjs` (draw.io / libavoid style: grid of every box's inflated edges,
A\* with a per-bend penalty). Wired as the fallback in BOTH `routeConnection`
(auto) and `routeConnections` (pinned), and ported into the browser editor as
`orthoRoute()` in `editor-script.mjs` so dragged edges re-route around every box
at any drop position. The IR/layout output for the example goldens is byte-
identical (verified) — only the embedded editor JS changed; goldens refreshed.
Side fix: edge dragging now works for EVERY edge (band-engine edges derive their
polyline from the rendered path, not just ELK / orthogonal-points edges).

STILL NOT BUILT (the original "self-sufficient editor" enhancements — net-new
features, NOT regressions; these are the next mission, see §"What's MISSING"):
| Live font/stroke/icon/border control IN the toolbar | ❌ not built (only `.arch set …` text) |
| Import `.arch` into an open editor | ❌ not built |
| Drag → true auto re-layout | ❌ not built (drag re-routes edges only) |

## 1. What this project is

Forked `github.com/tt-a1i/archify` (a zero-dependency HTML+SVG diagram
generator) locally and heavily extended its **architecture** mode into a full
system-diagram tool: ELK/band auto-layout, a Mermaid-weight text DSL with
permissions, brand logos, flow animation, and an in-browser drag/edit editor
that saves back to source exactly.

Driving goal: turn the VDS AI Factory microservice platform (~50 components,
6 planes) into ONE printable, editable, CTO-presentable diagram.

Hard constraint kept throughout: **every output HTML stays self-contained** —
no icon CDN, no runtime npm/network deps (air-gapped friendly). Logos and the
editor are inlined into the HTML.

## 2. Where everything lives

- **Fork repo (the code):** `/Volumes/DATA/AHT/archify/` — git, branch `main`,
  **local only, never pushed.**
- **Renderer source:** `/Volumes/DATA/AHT/archify/archify/renderers/architecture/`
  - `render-architecture.mjs` — entry; SVG draw, title band, size knobs, markdown→tspan, icons
  - `auto-layout.mjs` — heuristic band engine + manual-route helper + label sampler
  - `elk-adapter.mjs` — ELK backend + scored attempt matrix (RIGHT/DOWN/wrapped/partitioned + heuristic candidate)
  - `arch-dsl.mjs` — `.arch` DSL `parse()` / `serialize()` (lossless inverses)
  - `editor-script.mjs` — in-browser editor, embedded into every output HTML
  - `icon-resolver.mjs` — brand logos via `simple-icons` npm pkg
- **Schema:** `archify/schemas/architecture.schema.json`
- **Tests:** `archify/test/` — run `npm test` from `archify/` (76 passing). Golden
  HTML byte-compare; refresh with `node test/render-examples.mjs` after intended changes.
- **Skill (separate repo):** `/Volumes/DATA/AHT/microservice/.claude/skills/vds-diagram/`
  - `scripts/render.py` — renders `.seq`/`.overview` JSON; ALSO accepts `.arch`
    (delegates to the fork renderer via `ARCHIFY_DIR`, default
    `/Volumes/DATA/AHT/archify/archify`)
  - `scripts/spec2arch.py` — converts an overview JSON spec → `.arch`
- **VDS diagram artifacts:** `/Volumes/DATA/AHT/microservice/`
  - `vds-architecture.arch` — the canonical full-stack source (edit this)
  - `vds-architecture-elk.html` — current rendered output (open in browser, has editor)

## 3. How to render

```bash
cd /Volumes/DATA/AHT/archify/archify
node renderers/architecture/render-architecture.mjs <input> <output.html>
# input = .arch DSL file OR architecture JSON spec
# via the skill:
python3 /Volumes/DATA/AHT/microservice/.claude/skills/vds-diagram/scripts/render.py diagram.arch out.html
```

Screenshots for visual QA (playwright lives in the microservice repo):
`cd /Volumes/DATA/AHT/microservice/vds-tests-e2e/playwright-dify` then a small
`node` script using `import { chromium } from 'playwright'`. **Always verify in a
real browser screenshot before claiming done** — this was a standing correction.

## 4. The `.arch` DSL (current grammar)

```
arch "Title" "subtitle"

set theme light            # light|dark default theme (first paint)
set animate on             # SMIL flow dots along arrows
set aspect 1.6             # target width:height for layout
set spacing 1.3            # multiply all ELK node/edge gaps
set edgeStyle direct       # diagonal connectors (vs default orthogonal)
set font 1.2               # font-size multiplier (boxes auto-grow)
set stroke 2               # arrow line-thickness multiplier
set icon 1.4               # logo/glyph size multiplier
set border 1.5             # box border-stroke multiplier

group "EDGE PLANE" {          # region boundary (dashed amber)
secgroup "SAFETY" {           # security-group boundary (dashed rose)
  backend iam "iam-svc" (":50051") [bullet | bullet] {perm: admin} {icon: keycloak} @ 320,420
}

# component: <type> id "Label" ("sublabel")? [b1 | b2]? {perm: x}? {icon: slug}? {hide}? @ x,y?
#   types: external frontend backend database cloud security messagebus
#   @ x,y  = position pin (manual layout). All pinned => layout:"manual".
#   {hide} = display:none but kept in source
#   {icon} = simple-icons slug (else auto-guessed from label)

# connections (variants by arrow):
a --> b : label [perm: scope] {hide}? @ x1,y1 x2,y2 ...   # default gray; @ = pinned polyline
a ==> b : label     # emphasis (green hot path)
a -.-> b : label    # dashed (async/stream, violet)
a ~~> b : label     # security (dashed rose)

card rose "Title" [item | item]   # dot colors: rose emerald violet amber cyan slate orange
```

Markdown inside any label/bullet: `**bold**`, `*italic*`, `` `code` `` → styled `<tspan>`s.
`parse()`/`serialize()` are lossless by id; the editor's "Save .arch" uses serialize.

## 5. Layout engine (how arrows stay short + diagram prints)

- **ELK backend** (`elkjs`, layered + INCLUDE_CHILDREN compound + ORTHOGONAL routing)
  is preferred; the home-grown **band engine** (`auto-layout.mjs`) is both the
  zero-dep fallback AND a scored candidate.
- `elk-adapter.mjs` runs an **attempt matrix**: plain RIGHT with progressively
  narrower group grids, DOWN (top-down), MULTI_EDGE-wrapped, partitioned coarse
  bands, plus the heuristic band layout. Each scored on
  `aspectDistance + totalEdgeLength + canvasWaste`; shortest-edge clean layout wins.
  `ARCHIFY_DEBUG=1` prints per-attempt scores.
- Boundary groups with no internal edges get gridded via invisible ordering
  chains (else ELK stacks them into a tall tower).
- Band engine wraps flow columns into rows toward the print aspect.
- Result for VDS full stack: ~1.16:1 banded poster (edge → engine/platform →
  plugin/safety → data plane bottom, externals on rails).
- Known gotcha: ELK `EDGE_LENGTH` post-compaction CRASHES when combined with
  MULTI_EDGE wrapping — disabled for wrapped attempts only.

## 6. In-browser editor (embedded in every output HTML)

Toolbar gets **Edit**, **Save .arch**, and **Pause/Play flow** (if animated).
Pointer model ported from **Excalidraw** (not tldraw — tldraw's StateNode is a
whole-SDK framework, wrong scale; Excalidraw's is liftable constants):

- `DRAGGING_THRESHOLD = 10px` — click never becomes an accidental nudge.
- single click selects a component (blue) / clears on empty canvas
- **double-click** (two clicks, no drag, within 350ms, same hit) → inline edit
  dialog: title, sublabel, multiline bullet textarea, permission, Visible toggle.
  Decided at pointer**up** so click-then-drag drags (this was the last bug fixed).
- drag component (8px snap) → boundary frame restretches, edges re-route through
  the same collision-aware ladder as the CLI (arrows repelled by boxes).
- drag a **group frame** (grab dashed border within 14px, or its label) → whole group moves.
- drag an **arrow segment** → slides perpendicular, endpoints re-anchor on box border.
- **marquee** on empty canvas → directional (Excalidraw #692): drag-right =
  fully-enclosed, drag-left = touch/intersect. Selected components drag together.
- live **overlap guard**: boxes < 8px apart turn red; Save refuses until clear.
- **Save .arch** downloads DSL with every component position AND every edge
  polyline pinned → re-render is byte-deterministic (exact reproduction).

## 7. Version branches / tags (switch to any known-good state)

```
git switch stable/v1-autolayout   # auto-layout + feature bullets
git switch stable/v2-elk-editor   # ELK + .arch DSL + drag editor
git switch stable/v3-poster       # banded poster + font/stroke + marquee
git switch stable/v4-icons-anim   # brand logos, embedded title, dbl-click editor, hide, animation
git switch stable/v5-excalidraw   # Excalidraw pointer model (== main, latest)
git switch main                   # latest (v5 + drag fix)
```
Same points exist as tags `v1-autolayout` … `v5-excalidraw`.

## 8. Commit trail (newest first)

```
e5ddb82 fix: decide single-vs-double click at pointerup (drag bug)
ee5bb86 refactor: port editor pointer model from Excalidraw
d008233 feat: embedded title in export, dbl-click markdown editor, hide, icon/border knobs, flow animation
a4f3888 feat: banded poster layout, font/stroke knobs, marquee multi-select
2aa8761 feat: brand logos via simple-icons ({icon: name} + label auto-guess)
8f7774b feat: per-type icon chips, left-aligned card headers, default-theme knob
1d9ab63 feat: spacing + edgeStyle layout knobs, DSL set directive
ae1e829 feat: draggable arrows, edge route pins in .arch, collision-aware re-routing
281856e fix: reach print aspect without layer wrapping; edge-length compaction
384e5b6 feat: group drag, live overlap guard, print-aspect wrapping
eafe8dd feat: ELK layout backend, .arch DSL with permissions, drag editor with save-back
851cdd0 feat: auto-layout engine + component feature bullets  (first extension)
```
(`vds-diagram` skill `.arch` interop committed separately in the microservice repo.)

## 8b. FULL requested-features checklist (every ask, with status)

Legend: ✅ done + browser-verified · ⚠️ partial · ❌ not done · 🔎 verify in YOUR browser

| # | You asked for | Status | Where / how |
|---|---|---|---|
| 1 | Complete diagram of the microservices system | ✅ | `vds-architecture.arch` → `-elk.html` |
| 2 | Layout not a table; arrows not overlapping; readable | ✅ | ELK + band engine |
| 3 | Full tech stack (Kafka, Apicurio, observability, GitOps, …) | ✅ | expanded `.arch` (Prometheus/Grafana/Tempo/Loki, ArgoCD, Zot, Squid, embedding, …) |
| 4 | 2-way: drag to reposition + save back EXACTLY | ✅ | editor "Save .arch", byte-deterministic re-render |
| 5 | Arrows shortest / simplest possible | ✅ | scored attempt matrix, EDGE_LENGTH compaction |
| 6 | Drag auto re-arranges layout | ⚠️ | drag re-routes edges live; full re-layout = unpin + re-render (no in-browser ELK) |
| 7 | Drag the WHOLE group, not just one item | ✅ 🔎 | grab group dashed frame/label |
| 8 | Arrows auto-align after drag | ✅ | collision-aware re-route on drop |
| 9 | Aspect relative portrait/landscape for PRINTING | ✅ | `set aspect`, banded poster ~1.16:1 |
| 10 | Simplest text syntax (like Mermaid/C4) | ✅ | the `.arch` DSL |
| 11 | Permissions (which Mermaid/C4 lack) | ✅ | `[perm: …]` on edges, `{perm: …}` on comps |
| 12 | Drag the ARROWS too | ✅ 🔎 | grab interior segment, slides perpendicular |
| 13 | Magnet: borders repel, arrows can't cross boxes | ✅ | 6px-margin collision routing |
| 14 | Research graphviz/mermaid/ELK, don't hand-roll | ✅ | chose ELK (cited); dug DHTMLX, Excalidraw, tldraw |
| 15 | Change LINE THICKNESS | ✅ 🔎 | `set stroke <m>` |
| 16 | Change FONT SIZE | ✅ 🔎 | `set font <m>` |
| 17 | Change ICON size | ✅ 🔎 | `set icon <m>` |
| 18 | Change BORDER size | ✅ 🔎 | `set border <m>` |
| 19 | DRAG-SELECT multiple components, drag together | ✅ 🔎 | marquee (drag-right=enclose, drag-left=touch) |
| 20 | Enable ANIMATION | ✅ 🔎 | `set animate on` + Pause/Play button |
| 21 | Title embedded INTO the diagram | ✅ | negative-y title band |
| 22 | Legend embedded into the diagram | ✅ | in-SVG legend |
| 23 | Export includes title + legend (not just diagram) | ✅ | both in-SVG now |
| 24 | Double-click any element → edit dialog | ✅ 🔎 | comp/edge/group dialog |
| 25 | Multi-line text support, easy | ✅ | bullet textarea, one per line |
| 26 | Markdown in text | ✅ | `**bold** *italic* ` + backtick code → tspans |
| 27 | Turn any element ON/OFF (hide) | ✅ | `{hide}` + dialog Visible toggle |
| 28 | Per-PRODUCT logos (OpenBao etc), via reference name | ✅ 🔎 | `simple-icons`, `{icon: slug}` or auto-guess |
| 29 | Embed logo icon via reference name | ✅ | `{icon: keycloak}` etc |
| 30 | Incorporate the `vds-diagram` skill (both diagram types at once) | ⚠️ | `.arch` interop + `spec2arch` done; the skill's single-prompt DUAL output (overview + sequence cross-referenced) is NOT wired into archify — sequence mode still only in the skill's `render.py` |
| 31 | IMPORT a `.arch` (or html) back into the editor to render | ❌ | see §9 — only saved `.html` reopens; raw `.arch` browser import not built |
| 32 | Multiple version branches to switch to a working one | ✅ | `stable/v1…v5` (§7) |
| 33 | Handoff summary | ✅ | this file |

🔎 items: implemented and passed my playwright tests, but you reported some
(drag, then drag-select/font) felt off in your browser — re-confirm on YOUR
machine. The drag bug (click-then-drag opening the dialog) was the real cause
and is fixed in `e5ddb82`; the others may have been collateral of that.

## 9. OPEN / NEXT (not done yet)

1. **In-browser `.arch` import** — the recurring ask ("import?", "or html can?").
   Status:
   - Reopening a saved `.html` IS already a full edit round-trip (IR + editor embedded). ✅
   - Loading a raw `.arch` FILE in the browser is NOT built. It needs a
     client-side parse + redraw. For editor-saved `.arch` (fully pinned) no
     layout engine is needed — just port the DSL parser to the embedded script
     and rebuild the SVG client-side. For unpinned `.arch` it needs ELK (node),
     so the browser path should detect "not all pinned" and tell the user to run
     `render.py file.arch out.html`. This was interrupted by the drag bug; resume here.
2. Confirm v5 drag/editor feels right in a real browser before more features.
3. **Re-verify the 🔎 items in §8b on the user's machine** — drag-select
   (marquee), font/stroke/icon/border knobs, draggable arrows, animation,
   double-click dialog, logos. They were green in playwright but the user
   suspected some weren't actually working; the click-then-drag fix (`e5ddb82`)
   likely resolved the perceived breakage. If any still misbehave, that's the
   first thing to fix.
4. **Wire the skill's dual single-prompt output into archify (item 30)** — right
   now "explain flow X" producing BOTH an overview AND an endpoint-level sequence
   lives only in the `vds-diagram` skill; the archify fork does architecture/
   overview only, no sequence mode. Decide: port sequence mode into archify, or
   keep the skill as the sequence renderer and just cross-link.

## 10. Working agreements (the user's standing rules)

- **Don't reinvent the wheel — dig real GitHub source first**, port + cite, don't
  hallucinate. (Excalidraw pointer port came from this. Verify markdown/layout
  approaches against existing libs before hand-rolling.)
- **Actually test in a browser screenshot and iterate** until it looks right;
  don't hand over unverified.
- Keep output self-contained (no CDN / network).
- Commit working states; keep version branches so it's easy to roll back.
- Caveman comms mode is ON in chat (terse); code/commits/docs stay normal prose.
