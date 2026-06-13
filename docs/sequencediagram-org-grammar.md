# sequencediagram.org grammar — reverse-engineered reference

Source studied: `https://sequencediagram.org/all.min.js?v=9.17.0`
(`//Copyright SequenceDiagram.org`). This file documents the **text grammar**
(the public syntax a user types) and the message-arrow **decode rules** observed
in that bundle, so the archify `.seq` clone matches the real tool's syntax.

**Boundary:** the bundle is proprietary, copyrighted code. We reimplement the
grammar and layout **clean-room** in our own modules (`renderers/sequence/
seq-core.mjs`) and only port the *syntax* (an interface) and documented decode
rules — we do **not** copy their minified engine, `SEQ.painter`, or the
`SEQ.metrics.data.*` pixel constants.

## Module map (from the bundle's `(SEQ=SEQ||{}).<name>` declarations)

`parser`, `painter`, `metrics`, `textUtil`, `interactor`, `messageCreator`,
`participantTypes`, and one entity module per construct:
`entityParticipant, entityMessage, entityActivation, entityAutoActivation,
entityActiveColor, entityAutoNumber, entityFragment, entityParallel,
entityNoteBoxOver, entityNoteBoxLeftRight, entityDivider, entityCreateDestroy,
entityParticipantGroup, entityFrame, entitySpace, entityLinear,
entityBottomParticipants, entityLifeLineStyle, entityTitle, entityStyle,
entityFontFamily, entityEntrySpacing, entityParticipantSpacing`.

## Participants  (`entityParticipant`, `participantTypes`)

```
participant  <id> [as <label>]      # plain box
rparticipant <id>                   # right-aligned participant
actor    <id>                       # stick figure
boundary <id>   control <id>   entity <id>   database <id>    # UML stereotypes
```
Icons: `fontawesome <name>`, `materialdesignicons <name>`, `image`/`svg`.
`bottomparticipants` mirrors participant boxes to the bottom.

## Messages  (`entityMessage`)

Arrow type table (string → meaning), copied as the *interface* from the bundle:

| token  | name                 | line   | head   | direction |
|--------|----------------------|--------|--------|-----------|
| `->`   | REQ_FORWARD_SYNC     | solid  | filled | →         |
| `-->`  | RESP_FORWARD_SYNC    | dashed | filled | →         |
| `->>`  | REQ_FORWARD_ASYNC    | solid  | open   | →         |
| `-->>` | RESP_FORWARD_ASYNC   | dashed | open   | →         |
| `<-`   | REQ_BACKWARD_SYNC    | solid  | filled | ←         |
| `<--`  | RESP_BACKWARD_SYNC   | dashed | filled | ←         |
| `<<-`  | REQ_BACKWARD_ASYNC   | solid  | open   | ←         |
| `<<--` | RESP_BACKWARD_ASYNC  | dashed | open   | ←         |
| `--`   | (no head)            | dashed | none   | —         |

Decode rules (verbatim logic from the bundle, reimplemented):
- **dashed** ⟺ token contains `--`
- **open/async head** ⟺ token contains `>>` or `<<`
- **lost message** ⟺ token contains `x` (e.g. `->x`) → ends in a failure X
- **backward** ⟺ token starts with `<` → sender is the right-hand participant

Activation shorthand on the arrow: `A->+B` activates B, `A-->-B` deactivates the
source. Message label after `:`. Self message when source === target.

## Activations  (`entityActivation`)

`activate <id>` / `deactivate <id>` / `deactivateafter <id>`; auto-activation via
`->+ / -` shorthand; `activecolor`.

## Fragments  (`entityFragment`, `entityParallel`, `entityFrame`)

```
alt <guard> / else <guard> / end
opt / loop / par / break / critical / seq / strict / neg / ignore / consider /
  assert / thread / group        # all UML interaction operators
parallel on … parallel off       # overlap messages in time
frame <label> … (sd <label>)     # outer diagram frame
ref over <ids> : <label>         # reference to another diagram
```

## Notes & boxes  (`entityNoteBoxOver`, `entityNoteBoxLeftRight`)

```
note over <id>[,<id2>] : <text>
note left of <id> : <text>   ·   note right of <id> : <text>
box / rbox / abox / aboxleft / aboxright    # rectangular / rounded / angled note variants
```

## Misc directives

```
title <text>            autonumber on|off       linear on|off
divider <text>          space [n]               participantspacing [n]
create <id> / destroy <id> / destroyafter <id> / destroysilent
participantgroup <label> … end          lifelinestyle <…>      style / fontfamily
```

## Layout / render notes

- `SEQ.painter` draws to a `<canvas>`; SVG export goes through `canvas2svg`.
- `rbush` (R-tree) is used for spatial indexing during layout/hit-testing.
- `codemirror` powers the live text editor; `lz-string` compresses the source
  into the URL hash for sharing.

Our clone keeps the same text grammar and the message decode rules above; layout
and SVG are our own (no canvas, direct SVG strings).
