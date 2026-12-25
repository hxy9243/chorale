---
title: "Score Video Export Spec"
description: "Sheet music and piano waterfall video export with synchronized audio, landscape/portrait layouts, and intro/outro cards"
category: "core-workspace"
date: 2026-09-12
updated: 2026-10-12
status: "implemented"
source_files:
  - packages/score/src/engraving/systems.ts
  - packages/score/src/video/timeline.ts
  - packages/score/src/video/renderer.ts
  - src/music/scoreVideoRecorder.ts
  - packages/score/src/waterfall/canvas.ts
  - packages/score/src/waterfall/visuals.ts
  - packages/score/src/playback/synth.ts
  - packages/score/src/engraving/abcjs.ts
  - src/chorale-theme.css
  - src/components/ScoreVideoExportModal.tsx
  - src/components/FileRail.tsx
  - src/components/workspace/WorkspaceModals.tsx
test_files:
  - src/music/__tests__/scoreSystemScanner.test.ts
  - src/music/__tests__/scoreVideoTimeline.test.ts
  - src/music/__tests__/scoreVideoRenderer.test.ts
  - src/music/__tests__/scoreVideoRecorder.test.ts
  - src/components/__tests__/ScoreVideoExportModal.test.tsx
  - src/music/__tests__/waterfallCanvasRenderer.test.ts
  - src/music/__tests__/waterfallVideoExtraction.test.ts
  - src/components/__tests__/FileRail.test.tsx
related_specs:
  - spec/shared-score-library.md
  - spec/score-export.md
  - spec/score-surface.md
  - spec/playback-dock.md
  - spec/piano-waterfall.md
---

# Score Video Export Spec

Date: 2026-09-12  
Source: `spec/score-video-export.md`

## 1. Goal

The existing Video export dialog offers **Sheet music** (default) and **Piano waterfall**. Both support **16:9 Landscape / Desktop** and **9:16 Portrait / Mobile**, MP4 and WebM, the existing quality presets, preview playback/seeking, and intro/outro cards. Selecting waterfall starts with the approved Warm Paper appearance; Modern Dark remains available. Downloads distinguish waterfall and orientation in their filenames.

### Piano waterfall contract

- Extract pitches, voices, onsets and durations from the exact resolved abcjs synth note map used to generate the exported audio, including repeats, ties, chords, rests and tempo. The audio buffer duration, including its release tail, determines waterfall score duration. No approximation from SVG note positions is allowed.
- The pane and canvas renderer share pitch geometry, note-tail opacity stops and deterministic contact-spark calculations. Preview and both encoding paths use the same canvas renderer at score time (video time minus intro duration).
- The whole score pitch range fits in both export orientations, including extreme pitches, with no horizontal scrolling or cropped keys. Portrait uses a taller falling-note field; landscape uses the available width. Header and progress areas stay outside the keyboard/note field.
- Notes retain transparent gradient tails, flat merge occlusion, exact note-width contact light, and small concentrated sparks. No waterfall notes or contact sparks appear in intro/outro cards.
- Waterfall export requires ABC source and successfully synthesized audio/note timing. Loading, missing data, and failures are visible; preview/export cannot use stale data after source, theme or video-style changes. An all-rest score may export an empty keyboard with its synthesized silent audio.
- During one open export dialog, style and theme changes reuse the same source/context audio preparation, including an in-flight result. Closing the dialog releases that cache; changed source/context or failed preparation must not reuse stale audio. Abandoned sheet preparation stops before doing further rasterization work.
- Waterfall size estimates use the configured video/audio bitrate budget rather than the empirical static-sheet compression estimate.

Allow musicians to export the active score as an MP4/WebM video suitable for sharing on YouTube, Instagram Reels, TikTok, or educational presentations:
- **Two-Line Lookahead Layout**: Viewport displays the active system (top or active row) and the next upcoming system (lookahead row) with smooth transitions.
- **Synchronized Visual Progress**: Cursor line gliding across notes in the active system, accompanied by an active measure highlight.
- **Intro & Outro Sequences**:
  - *Intro*: Elegant title slide displaying piece title, composer, key, meter, tempo, and animated 4-beat visual count-in dots.
  - *Outro*: Reverb tail decay and graceful fade-out credits screen.
- **Synchronized Audio**: Synthesized audio track generated via `abcjs.synth.CreateSynth` buffer or Web Audio oscillator fallback.
- **Interactive Modal**: Preview video playback with scrub controls, format toggles (16:9 Landscape vs 9:16 Portrait, Dark vs Warm Paper themes), and 1-click recording with download.

## 2. System Architecture

```
                                  [ABC Source]
                                       │
                    ┌──────────────────┴──────────────────┐
                    ▼                                     ▼
        [Score Engraving & Systems]           [Offline Audio Synthesis]
          abcjs SVG + Bounding Boxes             AudioBuffer (PCM)
                    │                                     │
                    └──────────────────┬──────────────────┘
                                       ▼
                       [ScoreVideoTimeline Engine]
                 Time t ──> { phase, activeLine, nextLine,
                              cursorX, cursorY, measure, beat }
                                       │
                                       ▼
                       [ScoreVideoRenderer (Canvas)]
                       Draws 16:9 / 9:16 high-res frames
                                       │
                   ┌───────────────────┴───────────────────┐
                   ▼                                       ▼
         [Interactive Preview]                   [MediaRecorder Stream]
         60fps live canvas preview               Muxes canvas + audio stream
                                                 ──> Downloadable .webm / .mp4
```

## 3. Timeline Engine (`packages/score/src/video/timeline.ts`)

Pure TypeScript module with zero React or Electron dependencies.

### 3.1 Timeline Phases
- **`intro`** (`0 <= t < introDuration`): Title card, piece metadata, beat count-in.
- **`score`** (`introDuration <= t < introDuration + scoreDuration`): Music playback across systems.
- **`outro`** (`introDuration + scoreDuration <= t <= totalDuration`): Decay tail, credits.

### 3.2 Two-Line System Pagination
Given $M$ systems extracted from the score:
- When playing system $k$:
  - Primary Line: System $k$ (receives cursor line and measure highlight).
  - Preview Line: System $k+1$ (if $k+1 < M$, else blank or end of piece indicator).
- Smooth transition: At the end of system $k$, when transitioning to $k+1$, system $k+1$ becomes Primary and $k+2$ becomes Preview.

### 3.3 Cursor Interpolation
- Given timing events $\{ (t_i, x_i, y_i) \}$, for current score time $t_{\text{score}}$:
  - If $t_{\text{score}}$ falls between event $i$ and $i+1$, linear interpolation computes exact $x(t)$.
  - Bounding box of the active measure is highlighted with a soft translucent pill.

### 3.4 Audio Synthesis & High-Fidelity Recording Pipeline (`src/music/scoreVideoRecorder.ts`)
- **Multi-Voice Summation & Peak Normalization**:
  - Synthesized polyphonic buffers from `abcjs.synth.CreateSynth` are mixed across voices in `mixAudioBuffers`.
  - When raw audio summation exceeds peak amplitude $0.92$, samples are smoothly normalized down to $0.92$ to prevent harsh digital clipping.
- **Gain Staging & Headroom**:
  - `musicSource` routes through a master `GainNode` ($0.95$ gain) into the `MediaStreamAudioDestinationNode` to ensure clean headroom.
- **Audio & Video Bitrate Configuration Across Quality Presets**:
  - Three specialized presets tailored for static sheet music:
    - **`compact`**: 720p resolution ($1280 \times 720$ Landscape / $720 \times 1280$ Portrait), $750\text{ kbps}$ video bitrate, $112\text{ kbps}$ audio bitrate. Enforces strict total budget ($862\text{ kbps}$ aggregate), keeping file sizes under 5–8 MB for a full 2-minute piece to effortlessly clear Discord free (10 MB), email attachment, and mobile chat limits.
    - **`compressed` (Balanced)**: 1080p resolution ($1920 \times 1080$ / $1080 \times 1920$), $1.8\text{ Mbps}$ video bitrate, $192\text{ kbps}$ audio bitrate. Crisp 1080p balanced for general sharing and YouTube.
    - **`high` (Archival)**: 1080p resolution, $6.0\text{ Mbps}$ video bitrate, $320\text{ kbps}$ audio bitrate for pristine studio archiving.
  - Passes `bitsPerSecond: videoBitrate + audioBitrate` directly to `MediaRecorder` alongside `videoBitsPerSecond` and `audioBitsPerSecond` to enforce total bitrate ceilings across Chromium and Gecko muxers.
- **WebCodecs & Mediabunny Architecture with AAC-LC Support**:
  - The primary export pipeline uses the modern **WebCodecs API** (`VideoEncoder`, `AudioEncoder`) via `mediabunny` and `@mediabunny/aac-encoder`:
    1. **Video Track**: Hardware-accelerated H.264 (`avc`) encoded via `CanvasSource` at 30 fps using the selected quality preset bitrate.
    2. **Audio Track**: Encoded as genuine **AAC-LC (`mp4a.40.2`)** via `AudioBufferSource`. Native browser AAC support is probed with `canEncodeAudio('aac')`. On platforms with native AAC encoding (macOS Safari, Windows Chrome), native hardware encoding is used; on platforms lacking native AAC encoding (Linux Chromium), `@mediabunny/aac-encoder` (an optimized WebAssembly build of FFmpeg's AAC-LC encoder) is automatically registered.
    3. **Container Muxing**: Packaged into an MP4 container with `fastStart: 'in-memory'`, placing the `moov` atom at the beginning of the file. This guarantees instant streaming and 100% compliance with social media platforms (Twitter/X, Instagram, TikTok, YouTube Shorts) which reject Opus-in-MP4 with "Incompatible audio codecs".
    4. **Offline Frame Rendering**: Replaces 1x real-time wall-clock recording with non-real-time frame pump, allowing an entire score video to export in seconds rather than the full audio playback duration.
- **MediaRecorder Fallback**:
  - If WebCodecs is unsupported in the execution environment (e.g. legacy browsers or headless environments without `VideoEncoder`), the system gracefully falls back to the `MediaRecorder` pipeline:
    - MP4 recording checks available MIME types (`video/mp4;codecs=avc1,mp4a.40.2`, `video/mp4;codecs=avc1,aac`, `video/mp4;codecs=avc1`, `video/mp4`).
    - Post-recording container repair (`repairMp4BoxDurations`) rescales `mdhd` durations, normalizes `mfhd` fragment sequence numbers, and aligns `trun` Opus packet sample counts to guarantee glitch-free playback across VLC and local players.
- **Dynamic File Size Estimation Model**:
  - Predicts anticipated file size before export using empirical total bitrates (video + audio + container muxing overhead) based on duration, format, and compression tier:
    - `compact` (720p): WebM $\sim 550\text{ kbps}$, MP4 $\sim 450\text{ kbps}$.
    - `compressed` (1080p): WebM $\sim 1{,}000\text{ kbps}$, MP4 $\sim 650\text{ kbps}$.
    - `high` (1080p): WebM $\sim 1{,}850\text{ kbps}$, MP4 $\sim 1{,}450\text{ kbps}$.
  - Includes $30\text{ KB}$ baseline container initialization overhead:
    $$\text{estimatedBytes} = \left\lfloor \frac{\text{bitrate}_{\text{bps}} \times \text{duration}_{\text{sec}}}{8} \right\rfloor + 30{,}000$$


### 3.5 SVG System Slice Isolation & Ledger Line Preservation
- **Accurate Line Class Filtering**:
  - When isolating score systems in `extractScoreSystems`, line elements are filtered strictly by `/^abcjs-l\d+$/` patterns rather than broad substring matches (`[class*="abcjs-l"]`).
  - Musical notation elements whose class names happen to contain the `abcjs-l` prefix—specifically `.abcjs-ledger` (horizontal ledger lines for high and low register notes) and `.abcjs-legato` (slurs and ties)—are strictly protected from accidental deletion.
- **Explicit Theme & Stroke Styling**:
  - The isolated system SVG slices inject CSS rules for `.abcjs-ledger`:
    ```css
    .abcjs-ledger { fill: ${staffColor} !important; stroke: ${staffColor} !important; stroke-width: 0.8px !important; }
    .abcjs-beam-elem { fill: ${strokeColor} !important; stroke: ${strokeColor} !important; }
    ```
    This ensures that thin $0.70\text{ px}$ ledger lines never vanish under canvas image-scaling or anti-aliasing.
- **Generous Staff & Tempo Text Headroom**:
  - Bounding box spans calculate symmetric headroom from the staff center based on the maximum reach above and below staff center (`Math.max(maxReachAbove, maxReachBelow) + extraPadding`), producing `uniformHeight = Math.max(140, halfHeight * 2)`. This provides generous vertical clearance for tempo text (such as "Allegro moderato"), annotations, and extreme high/low notes without clipping at the slice boundary.


## 4. Canvas Video Renderer (`packages/score/src/video/renderer.ts`)

Pure rendering module for HTML5 Canvas (`OffscreenCanvas` or `HTMLCanvasElement`):
- **Resolutions**:
  - `16:9 Landscape`: $1920 \times 1080$ (default for YouTube and desktop).
  - `9:16 Portrait`: $1080 \times 1920$ (default for Shorts, TikTok, mobile).
- **Themes**:
  - `Dark`: Dark slate background (`#161618`), white/silver staves, vibrant cyan/gold playhead.
  - `Warm Paper`: Cream/urtext parchment (`#f8f6f0`), dark charcoal staves (`#2a2825`), amber playhead.
- **Frame Composition & Responsive Layouts**:
  1. Background fill & ambient gradient.
  2. Header & Measure Indicator:
     - *Landscape (16:9)*: Single top row with Title (left), Measure indicator (center), and Composer (right).
     - *Portrait (9:16)*: Two-row collision-free hierarchy: Row 1 hosts Title (left) and Composer (right); Row 2 hosts a centered, dedicated `Measure X` pill badge with subtle card backing and accent text.
  3. Two-line staff rendering:
     - Slices SVG elements of System $k$ and System $k+1$.
     - Both staves share uniform scale, identical width, and identical horizontal offset.
     - **Global Invariant Scale & Clef Alignment**: All systems across the score are scaled uniformly using global dimensions (`globalMaxBboxHeight` and `globalSystemWidth`). The sheet clefs, staff lines, and bounding slots remain at the exact same height, width, and $(x, y)$ coordinates across every screen transition, guaranteeing seamless visual continuity.
     - *Landscape (16:9)*: Staves occupy proportional upper and lower halves of the wide score sheet.
     - *Portrait (9:16)*: Staves are spaced with a tight, natural musical gap (`staffGap` ~ 38% staff height), and the sheet card frames the staves with proportional vertical margins centered in the viewport, avoiding large empty voids.
  4. Playhead cursor: vertical glow line at $x(t)$ bounded between the top and bottom of the active staff.
  5. Measure highlight: rounded rectangle over active measure.

## 5. UI Integration

- Context menu entry in `FileRail.tsx` under `Export ▸`:
  - `MusicXML (.musicxml)`
  - `PDF (.pdf)`
  - `Video` (opens the shared sheet music / piano waterfall export modal)
- Modal `ScoreVideoExportModal.tsx`:
  - Live preview canvas with Play / Pause / Seek / Time display.
  - Controls:
    - Video style: Sheet music vs Piano waterfall.
    - Format: `MP4 (.mp4)` (default, universal playback) vs `WebM (.webm)` (open web standard).
    - Quality & Compression:
      - `Compact`: 720p resolution, ~750 kbps video / 112 kbps audio (Fast Share under 10MB for Discord, Email, and Chat).
      - `Balanced`: 1080p resolution, ~1.8 Mbps video / 192 kbps audio (Standard social sharing & YouTube).
      - `High Quality`: 1080p resolution, ~6.0 Mbps video / 320 kbps audio (Studio & archival master).
    - Dynamic Estimated File Size badge & button hints showing anticipated output file size (e.g. `~2.8 MB`) calculated from score duration, format, and quality tier.
    - Aspect Ratio: 16:9 Landscape vs 9:16 Portrait.
    - Theme: Modern Dark vs Warm Paper.
    - Intro duration (0–4s) and Outro duration (0–3s).
  - The export action is labeled "Export Sheet Video" or "Export Piano Waterfall" for the selected style. It runs through the timeline, captures frames at the chosen resolution, bitrate, and MIME format, and downloads the file.

## 6. Testing Strategy

- `scoreVideoTimeline.test.ts`: Phase transitions, beat calculation, time-to-system mapping, cursor interpolation.
- `scoreVideoRenderer.test.ts`: Canvas dimensions, frame drawing without errors, theme palette tokens.
- `ScoreVideoExportModal.test.tsx`: Modal rendering, control changes, preview transport controls, both waterfall orientations and filenames, stale preparation results, and visible preparation failures.
- `waterfallCanvasRenderer.test.ts`: Complete pitch-range framing in both resolutions/orientations, exact contact widths and release boundaries, transparent tails, deterministic seeking, and intro/outro time routing.
- `waterfallVideoExtraction.test.ts`: Resolved synth note-map conversion, audio release-tail duration, source/audio requirements, and motion-specific size estimates.
- `scoreVideoRecorder.test.ts`: Both recording backends retain waterfall note data, draw active keys at score time, and offset audio by the intro duration.
