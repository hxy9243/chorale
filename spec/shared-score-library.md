---
title: Shared Score Library
description: Package boundaries and browser distribution for Chorale and Chorale Online.
status: implemented
source_files:
  - package.json
  - packages/score/package.json
  - packages/score/build.mjs
  - packages/score/src/structure.ts
  - packages/score/src/editing.ts
  - packages/score/src/engraving.ts
  - packages/score/src/engraving/abcjs.ts
  - packages/score/src/engraving/abcjs-compatibility.ts
  - packages/score/src/engraving/staff-alignment.ts
  - packages/score/scripts/check-alignment.mjs
  - packages/score/src/playback.ts
  - packages/score/src/waterfall.ts
  - packages/score/src/musicxml.ts
  - packages/score/src/print.ts
  - packages/score/src/video.ts
  - packages/score/src/browser.ts
test_files:
  - packages/score/test/public-api.node.mjs
related_specs:
  - spec/abc-editor.md
  - spec/piano-waterfall.md
  - spec/playback-dock.md
  - spec/score-export.md
  - spec/score-video-export.md
---

# Shared Score Library

Chorale owns the source for one versioned npm workspace package, `@chorale/score`. Chorale Online consumes a built package artifact. Both applications keep their own UI, document persistence, file dialogs, and distribution.

## Package entry points

| Import | Contract |
| --- | --- |
| `@chorale/score/structure` | ABC offsets, voice resolution, exact measure timing, and written measure mapping. |
| `@chorale/score/editing` | ABC metadata, completion, and source-level editing primitives. |
| `@chorale/score/engraving` | Prepare ABC, render it with abcjs, and locate systems and measures in the rendered SVG. |
| `@chorale/score/playback` | Normalize abcjs note events in score-time seconds so audio, cursor, and waterfall share a clock. Each application chooses its audio backend and transport UI. |
| `@chorale/score/waterfall` | Piano geometry and canvas rendering driven by the same timed notes used for audio. |
| `@chorale/score/musicxml` | Convert ABC to normalized MusicXML, recover ABC and warnings from MusicXML, and extract XML from MXL bytes. |
| `@chorale/score/print` | Render ABC and optional annotations as self-contained printable HTML. |
| `@chorale/score/video` | Render frames for sheet and waterfall video. Applications own the encoding and save flow. |

The structure and editing entries work without a DOM. Written range operations reject compressed multi-measure rests until the caller expands them. Engraving, MusicXML conversion, and print use browser DOM APIs. For MusicXML import, the headless bridge provides its DOM and strict XML validation. Playback and rendering use explicit time and rendering contexts. React, Electron, the document store, and the MCP runtime belong to the application layer.

## Staff alignment

Use `renderEngravedScore` for sheet output. abcjs needs an anchor for each event within a tuplet. An invisible rest can leave the bracket open and carry the tuplet multiplier into ordinary notes or another voice. The shared renderer gives these rests layout anchors and hides their glyphs after engraving. Their durations and the editable ABC stay intact.

MusicXML conversion can emit multi-digit tuplet fields, silent rests inside chord brackets, and clef changes adjacent to pedal marks or just before a barline. The shared abcjs compatibility layer preserves the actual tuplet ratio and event count in the parsed score, removes silent placeholders from pitched chords, and places clef changes on the next note's side of the boundary. Rendering and timing use the same preparation. The stored ABC and original MusicXML remain available for editing and reimport.

abcjs applies its system-end alignment as a forward pass across voices. The renderer also joins closing thin bar strokes within one staff space when the staves have equal bar counts and close at the same layout time.

Use `findStaffBarlineMismatches` on the returned tune to find systems where staves have different numbers of barlines or disagree on a barline's horizontal position. From the Chorale repository root, build the score workspace and run `npm run check:alignment --workspace @chorale/score -- /path/to/score.musicxml /path/to/cached.abc`. The command accepts multiple files and reports parsed measure counts, source MusicXML measure counts where available, and displaced barlines as JSON. It exits with an error for a count mismatch or displaced barline. Compare the original file and cached ABC to locate conversion errors separately from layout errors.

## File formats

ABC remains the canonical editable source. The MusicXML entry uses the existing `abc-utils` ABC-to-XML converter and Chorale's normalization for pickup measures, split repeats, and multistaff duration. The reverse direction continues to use `@educandu/abc-tools` and returns conversion warnings. The caller handles disk paths and can set decoded XML and manifest size limits for MXL imports. Online can attach score edition provenance to the exported document.

The print entry consumes ABC, score metadata, and optional measure-anchored annotations. It shares the SVG system scanner with sheet video and uses paginated HTML with inline SVG. Electron produces PDF bytes. The browser opens the print dialog with the same HTML.

## Distribution and verification

Build ESM entries and pack the workspace to produce a versioned npm tarball. The Chorale renderer imports the package entries by name. Vite resolves those imports to workspace sources during desktop development and the application build. Online generates its browser ESM from the tarball at build time and checks in the generated asset for its static server and standalone HTML preview. Use the same abcjs engine instance for library and reader rendering. Preserve license notices for bundled dependencies.

Run `npm run test:libraries` to build the package and test all eight public entries through their compiled imports. Use existing conversion, pagination, score timing, playback, and canvas tests to verify migrations through desktop callers. Verify the built package through Online's browser entry, offline preview build, and conversion tests.

See the [library overview](../packages/score/README.md) and [API reference](../packages/score/API.md).
