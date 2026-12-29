---
title: "Score Surface Spec"
description: "Specification for score rendering, continuous range selection, chord overlays, range annotation rail, line measure numbers, and auto-centering playback"
category: "core-workspace"
date: 2026-08-05
updated: 2026-10-27
status: "implemented"
source_files:
  - src/App.tsx
  - src/components/ErrorBoundary.tsx
  - src/components/SheetMusicView.tsx
  - src/components/ScoreContextMenu.tsx
  - src/components/AbcEditor.tsx
  - src/components/AudioPlayer.tsx
  - src/components/AgentChatPanel.tsx
  - src/components/ScoreMetadataHeader.tsx
  - src/components/ScoreCardHeader.tsx
  - src/components/AnnotationOverlay.tsx
  - src/components/AnnotationRail.tsx
  - src/components/AnnotationEditor.tsx
  - src/music/abcPresentation.ts
  - src/music/scoreSnapshot.ts
  - packages/score/src/print/html.ts
  - packages/score/src/editing/metadata.ts
  - src/utils/scoreSceneSizing.ts
  - src/music/annotationLayout.ts
  - packages/score/src/engraving/abcjs.ts
  - src/utils/repeatPlayback.ts
  - src/utils/autoScroll.ts
  - src/hooks/useInterfaceZoom.ts
  - tokens.css
  - src/index.css
  - src/styles/recital.css
  - src/chorale-theme.css
test_files:
  - scripts/score-context-menu-smoke.mjs
  - src/App.test.tsx
  - src/components/__tests__/ErrorBoundary.test.tsx
  - src/components/__tests__/SheetMusicView.test.tsx
  - src/components/__tests__/AbcEditor.test.tsx
  - src/components/__tests__/AudioPlayer.test.tsx
  - src/components/__tests__/AgentChatPanel.test.tsx
  - src/components/__tests__/ScoreMetadataHeader.test.tsx
  - src/utils/__tests__/abcAudio.test.ts
  - src/music/__tests__/scoreSnapshot.multimeasure.test.ts
  - src/utils/__tests__/abcMetadata.test.ts
  - src/utils/__tests__/scoreSceneSizing.test.ts
  - src/components/__tests__/AnnotationRail.test.tsx
  - src/components/__tests__/AnnotationOverlay.test.tsx
  - src/components/__tests__/AnnotationEditor.test.tsx
  - src/music/__tests__/annotationLayout.test.ts
related_specs:
  - spec/shared-score-library.md
  - spec/design.md
  - spec/score-drafting.md
  - spec/playback-dock.md
---

# Score Surface Spec

## Selection context menu

Right-clicking notation opens a compact menu headed by its measure range. A click
inside the existing range preserves the complete anchor. A click outside it selects
the clicked measure. Empty sheet space does not silently target a previous selection.
The keyboard context-menu key and Shift+F10 open the same menu for the focused
measure (or current selection). Escape returns focus to the sheet; outside interaction,
score scrolling, resize, document changes, and source changes dismiss the menu.

Actions: Play selection, Loop selection, Add chord symbol…, Add annotation…,
Edit in ABC, Ask about selection…, and Ask about selection in new chat….

- Playback uses the shared transport and all currently audible voices. It starts
  immediately, even when another passage is playing. It follows the current repeat
  pass, stopping at the first exit from the written selection; Loop restarts those
  same boundaries until paused/stopped or another transport action replaces it.
- Chord and annotation actions use the existing editor and document history. Chord
  creation starts with the chord kind selected, at beat 1 of the selected start
  measure, with editable measure/beat controls. No chord is inferred automatically.
- Edit in ABC opens Measure Source, highlights the selected range, and focuses its
  first source cell (the selected voice when available). Existing drafts are retained.
- Ask opens the chat rail and focuses the composer with an explicit passage anchor.
  It preserves the current draft and does not submit a prompt. New chat creates a
  separate conversation. During the current document session, the attached passage
  stays with that conversation until cleared/replaced, even if sheet selection changes.
  Chat actions are unavailable
  when the desktop chat capability is unavailable.
- Menu actions capture their target when the menu opens. The popup is outside the
  scaled notation DOM, stays inside the viewport at interface zoom, and supports
  arrow keys, Home/End, Enter, Escape, and Tab dismissal.

## 1. Scope and purpose

This document specifies rendering, layout, interaction, and accessibility behaviors for the score surface, including score presentation, continuous range selection, chord overlays, line-start measure numbers, and auto-centering playback tracking.

## 2. Layout, sizing, and typography

- Score container is fluid and responsive; abcjs renders to SVG with `responsive: 'resize'`.
- ABC text is sanitized and normalized prior to engraving so that inline directives (`[Q:...]`, `[I:staff ...]`, synthetic rests) do not distort SVG and audio synchronization.
- Transpose controls are located in the floating score header and update the visual score and audio playback simultaneously.
- Header alignment: title and subtitle are horizontally centered within the notation column above the score paper.
- Secondary score metadata (composer, author/lyricist, subtitle, origin, rhythm) is right-aligned to match the right edge of the rendered sheet music.
- Musical attributes (Key, Meter, Tempo) are presented as centered interactive metadata chips beneath the title block.
- Engraving paint: filled staff and ledger paths retain abcjs's native no-stroke geometry; genuine SVG line strokes use paper ink rather than panel-border colors. This applies equally to ledger lines above and below the staff and to the Firefox line fallback.
- Clean score engraving in view mode: ABC tag badges (`T:`, `C:`, etc.) are hidden during normal reading and only displayed when an input is actively being edited.
- Save and build status pills (`Auto-saved`, `SVG ready`, `Music ready`) are hosted in the global application header so they remain permanently visible regardless of score scroll position.
- Floating score display options (`ScoreCardHeader`) overlay the bottom-center of the score viewport with scroll-reactive translucency (`is-scrolling`), providing synchronized zoom controls (−, %, +, Fit) without covering the title or reserving layout space.
- Score zoom remains independently persisted and centered without clipping.
- Line-start measure numbers (`.chorale-line-measure-number`) are rendered above the start of each staff system except the opening system, including scores with an opening pickup (measure 0). Later systems display the canonical measure number at their start. A split-measure continuation retains the number of the measure begun on the previous system; it must not advance to the next complete measure. This display rule does not change measure identity, selection, or playback numbering.
- The sheet has one backdrop gutter: 24px above the paper, 20px at its sides, and 64px below
  the scene to keep the floating zoom control clear of the last staff. The notation column
  alone owns the paper surface and shadow, with 64px of inner padding around the metadata
  and notation. This padding stays within the existing notation track and scales with score
  zoom. The zoom wrapper and annotation tracks are transparent; workspace wrappers do not
  add further sheet padding.
- Playback auto-centering and its manual-scroll pause behavior remain intact.
- Existing transpose, playback cursor, repeat selection, and first-click hit-area behavior must not regress.

## 3. Continuous range selection

- Single click selects one written measure.
- Pickup measure selection: Measure 0 (anacrusis) is a first-class selectable written measure index (`0`). Selecting measure 0 generates `.abcjs-measure-highlight[data-measure="0"]` and renders `.abcjs-measure-hit-area[data-measure="0"]`. Hit-area geometry computes bounds from the staff start/clef/key signature boundary to the opening barline.
- With notation focused, Enter starts continuous playback at the selected range's first measure (or the focused measure if no selection exists), through the remainder of the score. Enter again stops the shared transport. Held-key repeats do not toggle playback repeatedly. Clicking notation puts keyboard focus in the sheet; the shortcut does not capture Enter from ABC or annotation inputs.
- Space and Shift+Space select or extend a range from a focused measure; Shift+Enter also retains range selection.
- Shift-click and the keyboard equivalent extend one inclusive continuous range, supporting ranges that begin at measure 0 (e.g. `[0, 4]`).
- Reverse selection normalizes to `startMeasure <= endMeasure`.
- Mid-measure repeats (split measures): when a repeat barline occurs mid-measure such that the bar before the repeat and the pickup bar after the repeat sum to the nominal meter duration, both fragments share the same measure number. The subsequent complete bar advances to the next measure number.
- Selecting a split measure creates a highlight rectangle (`.abcjs-measure-highlight`) over all constituent bar fragments of that measure, including fragments residing on different system lines across line breaks.
- The desktop and browser consumers use the shared engraving geometry to bound measure highlights.
- Each selected measure receives a highlight rectangle (`.abcjs-measure-highlight`), including across system wraps.
- Highlight geometry accurately computes measure bounding boxes strictly from measure wall boundaries (opening barline right edge / staff start to closing barline left edge / staff end; system staff top to bottom).
- Interfering decorative and annotation elements (hairpins, dynamics, ABC text annotations, slurs, ties, chords, voltas) are excluded when calculating measure bounding boxes and system line identity so they never distort selection boundaries.
- Hit areas (`.abcjs-measure-hit-area`) tile seamlessly along measure walls without overlapping adjacent measures or distorting when hairpins or annotations extend outside the measure.
- Hit areas continue to work on notation and staff whitespace.
- Selection seeks or starts playback from `startMeasure` using the current repeat-aware occurrence.
- File switch clears the active range; disconnected ranges are unsupported.

## 4. Overlay ownership

```text
score paper wrapper
├── abcjs container             owned by abcjs
└── annotation overlay layer   owned by React
```

React must not render children into the abcjs-owned container. The sibling overlay creates transparent SVG layers aligned to the rendered abcjs SVGs and copies their view boxes. Geometry is recomputed after render, wrap, zoom, transpose, and resize.

The overlay background ignores pointer events. Annotation elements are pointer-interactive, keyboard focusable, and expose meaningful accessible names.

## 5. Annotation score badges and rail

- **Chord:** a collision-free 20px badge above the staff at its persisted `measure + rational offset`.
  The badge may include a Roman numeral. The whole badge is an accessible edit control and has no
  separate pen glyph.
- **Modulation, voice leading, and explanation:** cards in the annotation rail; they do not render in
  the score SVG. Note-to-note voice-leading arrows remain deferred.

`annotationLayout` is a pure projection from canonical annotations and rendered indexes to SVG-local placement. ABC source offsets and SVG coordinates are ephemeral lookup data and are never persisted as annotation identity.

Actual chord text bounds determine badge widths. A deterministic interval packer spreads overlapping
badges horizontally with a fixed gap while keeping one baseline per rendered system. Static abcjs
`musicspace` and `staffsep` values always reserve the chord band, so annotation measurement never
feeds back into score geometry or makes systems jump.

The score surface uses one three-track scene — empty balancing space, centered notation, and the
annotation rail — whose side-track widths are computed elastically from the visible sheet viewport
instead of being fixed. The rail sits beside the paper on the backdrop. When there are no range
annotations or manual range editor, both side tracks and their gaps collapse to zero and the empty
rail is hidden, including for scores with chord badges only. Adding or removing range annotations
updates that space without re-engraving notation, changing score zoom, or clearing selection.
Track order never changes and the scene never stacks.

Track sizing is a pure projection (`fitScoreSceneTracks` in `src/utils/scoreSceneSizing.ts`). It
receives the viewport's visible width converted into unscaled wrapper coordinates (visible width
divided by the active zoom-wrapper scale) plus preferred track widths, and returns the balance and
rail widths to apply as grid custom properties.

The TypeScript scene constants are also the runtime source of truth for the notation width,
preferred rail width, minimum rail width, and inter-track gap. `SheetMusicView` applies them as grid
custom properties, so the projection inputs cannot drift from duplicate dimension literals in CSS.

The projection follows a strict priority order:

1. When the full symmetric scene fits, both side tracks keep their preferred widths (symmetric
   `24rem / 48rem / 24rem` with one small spacing-token gap between notation and rail).
2. The balance spacer absorbs all missing width first and collapses to `0` before anything else
   shrinks. This is what keeps the rail fully visible when panels such as the chat panel squeeze
   the central workspace: the notation track shifts left instead of the rail being pushed under
   or clipped by the neighboring panel.
3. Only after the balance spacer reaches `0` does the rail narrow proportionally toward its
   minimum floor of `16rem`.
4. When even balance `0` + rail at its floor cannot fit, the previous overflow behavior applies:
   horizontal scroll exposes the side content while the viewport continues to center the notation
   track.

The rail therefore always remains between `16rem` and `24rem` wide while any balance slack exists.
Scene rebalancing is derived state only: it is recomputed from viewport measurements (ResizeObserver)
and zoom changes on every render, is never persisted, and does not alter overlay geometry, rail card
layout, or vertical alignment because those all operate inside the same wrapper coordinate space.

Range cards are score-sorted, show two lines when collapsed, and allow one expanded card at a time.
Activating a card selects and reveals its passage without moving focus into the score. Type-specific
Nordic Ledger surfaces distinguish modulation, voice leading, and explanations. Stronger selected
fills are paired with text and an icon. All annotation surfaces are square, borderless, and
shadowless. The rail container and empty state have no gray panel fill, and there is no count/Add
header. A single zoom wrapper
contains both notation and rail, giving them one zoom center and one scale change. Card centers target
the vertical center of their rendered measure spans; measured card heights are packed with a fixed gap
when targets are close together. The notation viewport recenters its horizontal scroll on the notation
track after zoom or rendered-size changes.

Range editors replace their cards in place and expose the complete accepted-annotation form. Chord
badges open a compact editor over the notation for chord symbol, optional Roman numeral, and Delete;
the remaining chord fields stay unchanged. The score surface has no manual Add control. Its empty rail
instructs the user to select measures and ask the AI Agent for new range annotations. Focusing a badge
or card exposes focus styling only; click, Enter, or Space activates it.

## 6. Chat-reference navigation

A valid `#measure-N` or `#measure-N-M` chat reference:

1. activates the referenced range;
2. scrolls `startMeasure` into view;
3. moves keyboard focus to the score surface;
4. seeks paused playback to `startMeasure` using repeat-aware behavior;
5. does not start playback.

## 7. Toolbar and display options

Existing transpose and zoom controls remain. The floating display options pill provides synchronized zoom controls (`onZoomIn`, `onZoomOut`, `onResetZoom`). The active-range badge retains its clear action. The annotation rail is the accepted range-annotation navigation and editing surface. Chords edit inline over the notation, and proposal review cards remain in chat.

## 8. Score metadata header and inline ABC editing

The `ScoreMetadataHeader` component provides visual display and inline editing for tune headers:

- **Editable fields:** Title (`T:`), Subtitle (2nd `T:`), Composer (`C:`), Lyricist/Author (`A:`), Origin (`O:`), Rhythm (`R:`), Key (`K:`), Meter (`M:`), Tempo (`Q:`).
- **Validation:**
  - Key signatures validate against standard roots, accidentals, and modes (`validateKeySignature`).
  - Meters validate standard time signatures and common/cut time symbols (`validateMeter`).
  - Tempos validate BPM values within bounds (20–500 BPM) and note-value prefixes (`validateTempo`).
- **Add field menu:** A subtle `+` button in the attribution row opens a dropdown to add optional header fields (Subtitle, Composer, Lyricist/Author, Origin, Rhythm).
- **Non-destructive synchronization:** `updateAbcHeaderMetadata` in `packages/score/src/editing/metadata.ts` modifies header fields in the first tune's header section without touching musical notes, voice blocks, lyrics, or comments.
- **Bi-directional updates:** Changes to ABC code (via file import, ABC editor, or agent) immediately update `ScoreMetadataHeader` fields; editing headers in `ScoreMetadataHeader` immediately updates ABC code, increments document revisions, triggers autosave, and re-renders the score.

## 9. Multimeasure rest and engraving pre-processing

- **Multimeasure rest accounting (`Z<N>`):**
  - Compressed multimeasure rests (`Z<count>` or `X<count>`) span `count` measures.
  - In `scoreSnapshot` and `abcPresentation`, multimeasure rest tokens allocate rest events and cells across all measures in the span `[m, m + count - 1]`.
  - Voices remain strictly measure-synchronized: silent voices do not collapse, and subsequent notes land in their correct measure index.
- **Engraving pre-processing (`prepareAbcForEngraving`):**
  - In multi-voice scores where staves wrap across lines, `Z<count>` tokens are expanded into `Z|Z|...` exclusively for visual engraving so that `abcjs` maintains vertical measure-by-measure staff alignment across system wraps.
  - Non-standard odd note durations (such as `A10` in `L:1/16` representing a 5/16 note) are rewritten as tied glyphs (`A8-A2`) for clean visual engraving without altering the underlying audio timeline.
  - Audio synthesis remains bound to the canonical unexpanded tune to ensure automatic chord accompaniment is not distorted by visual layout barlines.

## 10. Score failure containment

- A notation/layout exception must clear partial SVG, tune, playback and derived
  overlays and show an accessible error inside the score pane. The document's
  original ABC remains available for editing, saving and export as source.
- Unexpected React errors in the score surface are contained by a local error
  boundary. Files, the ABC editor and workspace controls remain available.
  Changing document or source resets that boundary automatically; a retry is
  also available. Failure must never play a previously rendered score.
- Scan review and the workspace use the same prepared engraving path. Invisible
  tuplet rests keep their silent duration and original stored source; temporary
  anchor glyphs are hidden in every preview.
- Engraving rejects multimeasure-rest expansion beyond 10,000 bars before
  allocating glyph source. Report a score-specific limit instead of exhausting
  renderer memory. This boundary contains thrown errors; it does not promise
  recovery from arbitrary dependency hangs or operating-system termination.
