---
title: "ABC Editor Spec"
description: "Specification for the ABC code editor pane, split view, draggable divider, and score/playback synchronization"
category: "core-workspace"
date: 2026-07-28
updated: 2026-10-31
status: "implemented"
source_files:
  - src/components/AbcEditor.tsx
  - src/components/AbcEditingHelp.tsx
  - src/chorale-theme.css
  - src/music/abcPresentation.ts
  - src/music/abcEditorShortcuts.ts
  - packages/score/src/editing/completions.ts
  - src/components/SheetMusicView.tsx
  - src/components/AudioPlayer.tsx
  - src/components/ScoreMetadataHeader.tsx
  - packages/score/src/editing/metadata.ts
  - src/hooks/useWorkspaceLayout.ts
  - packages/score/src/engraving/abcjs.ts
  - src/components/FileRail.tsx
  - src/App.tsx
test_files:
  - src/components/__tests__/AbcEditor.test.tsx
  - src/hooks/__tests__/useWorkspaceLayout.test.tsx
  - src/music/__tests__/abcPresentation.test.ts
  - src/music/__tests__/abcCompletions.test.ts
  - src/components/__tests__/SheetMusicView.test.tsx
  - src/components/__tests__/AudioPlayer.test.tsx
  - src/components/__tests__/ScoreMetadataHeader.test.tsx
  - src/utils/__tests__/abcMetadata.test.ts
  - src/App.test.tsx
related_specs:
  - spec/shared-score-library.md
  - spec/design.md
  - spec/workspace-layout.md
  - spec/score-surface.md
  - spec/playback-dock.md
---

# ABC Editor Spec

Date: 2026-07-28
Updated: 2026-08-29
Source: Figma file `Chorale — Chat with Music Sheet · V1`

## 1. Goal

Define the ABC editor as a first-class workspace pane rather than a loose debug surface.

## 2. Pane behavior

The editor appears as an optional pane within the central workspace, defaulting to a horizontal **Lower ABC Strip** (`layout-vertical`, default height 480px) docked beneath the Sheet pane so the score and its right-hand Margin Annotation Rail retain 100% horizontal width, while also supporting side-by-side (`layout-horizontal`) and split-stack arrangements.

Required behavior:

- split view with the score remaining primary
- draggable divider between score and editor (height bounded between 180px and available workspace height minus 200px Sheet minimum and the divider, default 480px in vertical mode; width bounded between 320px and 720px, default 420px in horizontal mode)
- persistent editor visibility, height, and width state stored in local storage (`chorale.workspace.editorVisible`, `chorale.workspace.editorHeight`, `chorale.workspace.editorWidth`)
- existing saved heights increase by 50% once, tracked by `chorale.workspace.editorHeightVersion=2`; subsequent resizing and reloads retain the chosen height and normal viewport bounds
- editor dimensions that can be adjusted without collapsing the score
- opening from the global header `ABC code` toggle or the `+` pane launcher

## 3. Editor chrome

Expected UI elements:

- a dedicated top tab (`| ABC code ✕ |`) attached directly above the pane; clicking `✕` closes the ABC source pane
- streamlined toolbar header containing:
  - view switcher (`Measure Source` / `Raw Source`)
  - visible validity status pill (`Valid ABC`, `Checking…`, `Invalid ABC`)
  - copy ABC action button
- collapsible `Tool belt` drawer (collapsed by default so the horizontal measure timeline is immediately visible without vertical obstruction; expands to 328px by default when opened and supports pointer/keyboard resizing between 80px and 640px)
- line numbers (in Raw Source)
- live refresh or rebuild status indicator

These communicate whether the current text can safely drive score and playback output.

The pane tab, view controls, status pill, and copy action remain fixed while the
editor content scrolls. ABC metadata is part of the source content and scrolls normally.


## 4. Formatted and raw views

The pane provides three views over one canonical ABC string:

- **Measure View** is the default experimental workspace. It lays every written measure on
  one top-aligned horizontally scrollable timeline (with zero empty vertical void above the measure cards), stacks all voices inside each measure, and positions
  note events by cumulative duration so simultaneous beats align vertically. Sheet info header
  fields (`X:1`, `T:Title`, `M:Meter`, `K:Key`, `C:Composer`, etc.) are directly editable inline
  with underscore indicators. In display mode, measure events render separated by beat columns
  to maintain cross-voice alignment. When editing, each measure is edited as a unified measure source
  string with an underscore editing indicator instead of a system default edit box. Measure headers
  or source rows navigate, scroll, and focus the corresponding sheet range; sheet selection scrolls
  the matching source measure into view. Playback automatically scrolls the active playing measure
  into view along the horizontal timeline. Vertical wheel movement traverses the horizontal source,
  and a persistent bottom navigator scrubs the same timeline.

  All voices in a measure share source columns derived from their parsed event onsets,
  including subdivisions and tuplets. Sustained notes leave the later onset columns
  empty; columns grow together to fit the longest source fragment in any voice.
  Alignment uses actual timing rather than dividing each voice's duration by the
  header meter, so pickups, short voices, and meter changes retain their positions.
  Closing barlines occupy a separate shared column at the right edge of each
  measure, including repeat, double, final, and numbered-ending boundaries.
  Opening repeats stay before the notes; no closing barline is invented for an
  unterminated measure. Display fragments omit surrounding source whitespace so
  incidental spaces do not shift simultaneous events or the barline alignment.
  This spacing is a display projection: source bytes and editing inputs retain the
  original ABC. Opening an input keeps the aligned display's width reserved.

- **Formatted** is a text-focused, voice-colored projection. It preserves literal header
  fields, adds dim human-readable field labels, and lays each voice's measures out using
  the same system groups as the rendered sheet. One shared horizontal canvas scrolls all
  systems together rather than giving every system an independent scrollbar.
- **Raw Source** retains the complete editable textarea and current every-keystroke
  revision, autosave, validation, score, and playback behavior as normal source code with original
  source returns and natural line wrapping. Layered on top of normal source presentation, it provides
  per-line-row source code line numbering aligned with actual line entries without counting wrapped visual lines,
  background coloring for voice lines matching the palette of the measure score, range selection and
  playback highlights, and darkened, comfortably-spaced sheet header explanations decoupled from line text flow.

Formatted view is available only for a valid single tune whose source ownership can be
proved. Each voice has a deterministic accessible color used by its selector and source
background. Source fragments that cannot be represented safely remain available in Raw
Source and produce a visible warning rather than being silently omitted.

### 4.1 Safe formatted editing

A formatted measure is editable only when abcjs maps it to one contiguous, single-line,
measure-local source range. Bar and repeat boundaries, volta markers, comments, newlines,
overlapping ranges, compressed multimeasure rest spans spanning multiple measures (`multimeasureCount > 1`),
and structural or ambiguous fragments are read-only or Raw Source-only. Single-measure rests
and empty notes (such as `z4 |`, `z2 |`, `Z |`, or measures consisting entirely of rests) remain
fully editable in Measure View.

When editing a measure in Measure View that contains existing rests or empty notes (`Z`, `z`, `X`, `x`),
filling notes into the measure automatically takes place in the time left from the empty space:
- If newly entered notes completely fill the measure duration, trailing rests are removed entirely.
- If newly entered notes partially fill the measure duration and total duration would exceed the active meter,
  the existing rests/empty notes are automatically scaled down to match the remaining duration
  (`z<remaining>` or `x<remaining>`) instead of complaining that the measure exceeds the active meter.
- If non-rest notes alone exceed the measure's active meter, the overflow is preserved and rejected with an explicit error.

An edit is committed only when the candidate:

- parses as exactly one tune without fatal warnings;
- retains voice identifiers and order, measure count, header bytes, and boundary bytes;
- changes only the target cell's source range; and
- produces the same presentation ownership for all non-target fragments.

Invalid drafts remain local to the editor with an error state; they do not update the
canonical ABC, score, revision history, autosave, or playback. A draft is cancelled if its
document identity or base revision becomes stale.

### 4.2 Measure display width stability and editing expansion

When entering editing mode in Measure View:
- The measure cell must retain its natural display width upon entering edit mode, preventing the measure card from collapsing, jumping scroll position, or hiding measure content.
- An editing input is housed in an auto-sizing container (`.abc-measure-edit-wrapper`) with a hidden text-measuring sizer (`.abc-measure-edit-ghost`) matching the monospace typography of the measure notes.
- The sizer dynamically scales with the draft value (maintaining at least the original measure text width plus caret buffer), ensuring long measures remain fully visible without horizontal clipping or scroll jumps, and expanding smoothly if additional notes are entered.

## 5. Selection, navigation, and playback

### 5.0 Measure Source keyboard shortcuts

Shortcuts apply to focused measure cells and their editing inputs. Up/Down moves
to the adjacent available voice in the same written measure, preserving the caret
column when editing. Shift+Left/Right moves to the previous/next available measure
in the same voice. Ctrl+Shift+Left/Right (also Cmd+Shift on macOS) extends or shrinks
the shared measure selection from its original measure while moving focus.
Navigation stops at the available voice/measure boundaries. Ordinary Left/Right
and other text-selection shortcuts retain their normal input behavior.

Navigation commits a valid draft before moving and opens the destination for
editing; invalid drafts keep their text, focus, and validation error. Enter commits
a valid draft and previews all voices of that written measure once, automatically
stopping at its playback boundary. Enter during playback stops it. Preview waits
for the committed source's shared transport to be ready and respects repeat
occurrences, pickups, meter, and tempo. Repeated keydown and IME composition do
not trigger playback. Space opens a focused display cell for editing; Escape
cancels a draft. Header and Raw Source editing keep their normal key behavior.
Measure cells expose the shortcuts through their tooltip, with one shortcut per
line. Measure-number headers remain clickable selection controls but are excluded
from Tab/Shift+Tab traversal; keyboard focus visits the actionable voice cells.

Tab or Shift+Tab focus on a measure source cell also opens editing help beside its
measure card. The popup lists editing, voice/measure navigation, selection, completion,
preview, and cancellation shortcuts without taking focus from the cell. It follows
the focused measure during scrolling and stays inside the viewport. Pointer-only and
programmatic focus do not open it. Escape, moving focus away from the measure cells,
switching view/document, hiding the editor, or **Got it** dismisses the popup.
**Don't display next time** dismisses it and remembers the choice across reloads in
`chorale.workspace.hideAbcEditingHelp`. F1 focuses the help controls without
interrupting Tab traversal between source cells; Escape from help returns to the cell.

While editing, measure jumps and Tab/Shift+Tab move a shared editing-position cue
in both the ABC timeline and the sheet. Both panes scroll the destination measure
into view, while the typing cursor stays in the destination ABC voice cell.
Ctrl/Cmd+Shift range extension follows the moving end rather than the range's
first measure, without collapsing the selection. Leaving the ABC pane, switching
documents or source view, or hiding the editor clears the editing-position cue.

### Completion and delayed visual preview

Measure inputs offer local, deterministic ABC completions for decoration syntax
(`!fe` → `!fermata!`), names (`fermata`, `piano`, `sharp`, `triplet`), and inline
key/voice/meter directives. Ordinary note letters do not open a popup. Matching
items appear immediately in a small accessible listbox; Ctrl+Space opens it
explicitly. Up/Down changes its active suggestion, Tab accepts, Escape dismisses,
and pointer selection retains the input focus. Enter dismisses the popup and
continues to commit/preview the measure. Closed syntax, chord-name strings,
comments, selected text, and IME composition do not trigger automatic completion.
Dismissing a popup restores the existing voice-navigation shortcuts.

The popup is aligned with the active measure card's left edge, immediately above
its top border. Its actual rendered height determines its upper edge, so changing
the number of suggestions never leaves a gap above the measure. When the viewport
has insufficient room above, it opens below the measure instead. The list stays
within the viewport and scrolls when needed.

After 400 ms without typing, a valid measure draft updates only the visible sheet.
The input and caret remain unchanged, and canonical ABC, revisions, autosave,
exports, agent state, and audio remain untouched until the normal commit action.
The last valid preview stays visible while syntax is incomplete. Escape, leaving
Measure Source, hiding the editor, document/revision changes, or ending a draft
clears it. While playback is active, visual draft preview is deferred so the
playing score and audio keep their existing timing targets.

### 5.1 Measure Source tool belt and duration safety

Measure Source has a collapsible tool belt above its viewport. The belt and its
**Basics**, **Sheet info**, **Transpose**, and **Measure structure** sections
are independently collapsible. Sheet information lives in its collapsed Tool
Belt section rather than above the source viewport. Basic notation commands use
recognizable note glyphs and insert their literal, context-aware ABC at the
active measure-input cursor; their tooltip exposes that same source. The key
command inserts an inline `[K:<key>]` directive after validation.

Each Sheet info field receives a content-aware width based on its ABC source or
human-readable value, wraps inside its own field when needed, and never crowds
adjacent metadata together.

Tool Belt sections use one shared row/action style, including Measure structure.
The belt reserves its own internally scrolling vertical slot with expanded vertical
headroom (20.5rem), so expanding a section, opening sheet info, editing a measure, or
changing selection never crowds tool controls or shifts the lower layout, avoiding
vertical scrolling in the default layout. When collapsed, the tool belt folds to its
toggle header height.

The measure timeline is positioned lower in the remaining tab viewport, raised with
comfortable breathing space above the horizontal navigator. Native browser scrollbars
are hidden there; the custom dotted navigator floats directly below the measure display
as a compact rounded rectangle capsule control, elevated cleanly above the bottom of the pane
with a circular round button thumb.

The source viewport and its horizontal progress control are cleanly decoupled. Rather than
reserving an opaque error well row beneath the navigator, validation and syntax errors are
surfaced directly on the active measure inputs, header fields, and header status pill, keeping
the bottom of the editor pane uncluttered.

Every Measure Source commit and source-mutating tool action validates written
duration with the parsed active meter. A short editable voice is completed by a
trailing lowercase rest before its existing barline; an overfilled voice is
rejected without changing canonical ABC. Unsupported meter/source ownership is
surfaced via validation indicators and remains editable in Raw Source.

Transpose applies `±1` or `±12` semitones to a complete text selection in the
active measure input, or otherwise to all editable voices in the selected
written-measure range. It is one atomic source revision and preserves headers,
barlines, untargeted measures, measure structure, and the selected measure
range without first clearing and then restoring the application selection.

- Clicking or keyboard-activating an ABC measure selects that measure through the shared
  `ScoreAnchor`; Shift extends from the existing selection origin.
- Every voice's cells in the selected written-measure range receive the selection cue.
- When an active measure selection exists in Measure Source view, a compact toolbar belt appears below
  the editor tabs showing the selected span (e.g. `Measure 1` or `Measures 3–4`) and actions for
  **Add before**, **Add after**, and **Delete**.
- Structural mutations route through the shared mutation engine with 1-click instant measure insertion and delete-confirmation dialogs,
  triggering revision updates and annotation rebasing.
- Playback source ranges resolve to one written measure, automatically scroll that measure
  into view along the timeline, and apply a distinct transient measure tint across voices.
  Unresolved or conflicting events clear the tint.
- Playback tint clears on pause, stop, finish, source change, and unmount.

Rendered system snapshots are accepted only when document ID, revision, and measure domain
match the current presentation. While a matching snapshot is unavailable, Formatted renders
the complete measure domain immediately in readable four-measure fallback systems, then
progressively adopts the exact rendered system groups when the matching snapshot arrives.

## 6. Synchronization rules

The editor stays synchronized with:

- rendered score output (debounced rebuild pipeline)
- visual score metadata header (`ScoreMetadataHeader`): edits in `ScoreMetadataHeader` update the underlying ABC code in the editor, and text edits in `AbcEditor` modifying header tags (`T:`, `C:`, `A:`, `K:`, `M:`, `Q:`, `O:`, `R:`) immediately reflect in the visual score header chips
- playback preparation (`prepareAbcForPlayback`)
- active file revision number

Source edits travel through the same rebuild pipeline as imported or applied file changes.

## 7. Failure behavior

Invalid ABC is treated explicitly:

- invalid state is visible in the editor with a clear status banner and error message
- stale score output is prevented from overwriting newer edits
- stale audio output is cleared or disabled (`hasPlayback: false`)
- newer valid revisions must not be overwritten by older invalid async results
- the fixed editor chrome remains visible even when pasted source is long or invalid

## 8. Relationship to current implementation

The current implementation provides:

- editable ABC text in a dedicated pane
- live score re-rendering with debounced validation (140ms debounce)
- split-pane workspace integration with a draggable resize divider
- bidirectional metadata synchronization with `ScoreMetadataHeader`
- revision-aware status chrome (`Valid · r{revision}`, `Rebuilding`, `Invalid ABC`)
- persistent pane visibility and width in `localStorage`
- copy to clipboard functionality
