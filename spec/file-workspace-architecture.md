---
title: "File Workspace Architecture"
description: "Architecture specification covering runtime layers, document store, shared music libraries, data contracts, and invariants"
category: "architecture"
date: 2026-08-05
updated: 2026-10-24
status: "implemented"
source_files:
  - src/types/document.ts
  - src/types/music.ts
  - src/data/defaultScore.ts
  - src/data/samples.ts
  - src/music/documentSchema.ts
  - src/music/rational.ts
  - src/music/scoreSnapshot.ts
  - src/music/annotationLayout.ts
  - src/music/annotationMutations.ts
  - src/utils/abcMetadata.ts
  - src/utils/fileHistory.ts
  - src/utils/storageAdapter.ts
  - server/store.mjs
  - server/api_server.mjs
  - src/utils/fileSession.ts
  - src/components/ScoreMetadataHeader.tsx
  - src/components/EditingHistoryModal.tsx
  - src/agent/conversationStore.ts
  - electron/ai/sheetAgentRuntime.ts
  - electron/ipcValidation.ts
test_files:
  - src/types/__tests__/document.test.ts
  - src/music/__tests__/documentSchema.test.ts
  - src/music/__tests__/scoreSnapshot.test.ts
  - src/music/__tests__/annotationMutations.test.ts
  - src/music/__tests__/rational.test.ts
  - src/utils/__tests__/abcMetadata.test.ts
  - src/utils/__tests__/fileHistory.test.ts
  - src/components/__tests__/ScoreMetadataHeader.test.tsx
  - src/components/__tests__/EditingHistoryModal.test.tsx
  - src/components/__tests__/FileSelector.test.tsx
  - src/utils/__tests__/storageAdapter.test.ts
  - test/http-mcp.node.mjs
  - src/utils/__tests__/fileSession.test.ts
  - src/agent/__tests__/conversationStore.test.ts
  - src/agent/__tests__/ipcValidation.test.ts
related_specs:
  - spec/design.md
  - spec/workspace-layout.md
  - spec/score-surface.md
  - spec/interaction-model.md
  - spec/agent-tools-and-profiles.md
  - spec/annotations-and-proposals.md
---

# File Workspace Architecture

Date: 2026-08-05
Updated: 2026-10-24
Source: Existing workspace architecture plus `spec/agent-analysis-and-annotations.md`

## 1. Goal

Define ownership, persistence, and process boundaries for the passage-aware Music Tutor without weakening Chorale's existing file, score, playback, or provider behavior.

## 2. Runtime layers

### Renderer UI

- Files rail, score/editor workspace, playback dock, chat panel, and editing history timeline modal (`EditingHistoryModal`).
- React-owned range state, proposal review and preview state, annotation overlays, and visual metadata header (`ScoreMetadataHeader`).
- No score parsing, provider credentials, or Pi tool execution.

### Document store

- Active file identity and canonical `FileDocument` values.
- Shared `ScoreAnchor` range using `startMeasure` and `endMeasure`.
- Annotation CRUD mutations and debounced autosave through the shared SQLite service.
- Score editing history timeline (`EditHistoryEntry[]`, max 100 entries) with categories (`origin`, `metadata`, `body`, `annotation`), undo/redo stack, and non-destructive revert.
- Newly created or imported scores are prepended to the file list by default (index 0) for immediate visibility at the top of the rail.
- ABC changes alone increment document revision and create `ScoreVersion` records.
- Bidirectional synchronization between ABC header tags (T, C, A, K, M, Q, O, R) and `FileDocument.scoreInfo`.

### Shared music libraries

- `src/music/rational.ts`: exact duration normalization and comparison.
- `src/music/scoreSnapshot.ts`: pure written-measure/event extraction and runtime indexes.
- `src/music/documentSchema.ts`: persisted document and annotation normalization.
- `src/music/annotationLayout.ts`: pure musical-position-to-overlay placement.
- `src/utils/abcMetadata.ts`: pure ABC header metadata parsing, validation (key, meter, tempo), and non-destructive header updates.
- `src/utils/fileHistory.ts`: pure edit history creation, action classification, categorization, and history restoration.

These modules are independent of React and Electron UI code.

### abcjs render and playback pipeline

- abcjs exclusively owns its score DOM.
- Existing audio preparation, repeat occurrences, cursor tracking, and playback timing remain.
- React owns a sibling overlay layer and derives its geometry from the current render.

### Renderer-to-main context

`MusicContextSnapshot` is a validated serialized DTO containing document ID, revision, raw ABC, selection, and canonical annotations. It remains distinct from the main-process runtime model.

### Electron agent runtime

- Validates `MusicContextSnapshot` at the IPC boundary.
- Constructs one immutable `ScoreSnapshot` per request.
- Runs one visible Music Tutor with internal profile modules.
- Exposes routing plus six score tools, including validated measure and whole-score replacement proposals.
- Projects Pi tool lifecycle into correlated renderer-safe events.
- Writes diagnostic logs to the local agent trace store.
- Never mutates `FileDocument` directly.

### Persistence

- Browser and Electron use the same HTTP workspace service, backed exclusively by
  `LocalDocumentStore` and `~/.chorale/chorale.db` (or the configured database path).
- Documents, accepted annotations, conversations, score proposals and pending chat
  queues have no IndexedDB, local-storage or in-memory persistence fallback.
- The renderer uses `/v1/workspace` for documents and `/v1/storage/:key` for JSON
  conversation data. The latter stores namespaced entries in SQLite's existing
  `meta` table without rewriting scores or changing their revisions.
- JSON writes include their last-read baseline; stale concurrent saves are rejected
  rather than overwriting another browser or Electron window.
- Every conversation hydrates from the service before editing or saving is enabled.
  Failed hydration must not overwrite existing backend data with an empty thread.
- Service failures surface an error, retain unsaved content in React state, and
  never report a successful save. Subsequent requests retry the service normally.
- Active-file selection and display preferences remain browser/tab-local. Provider
  credentials retain the encrypted Electron main-process storage boundary.
- No browser-profile import, legacy conversation recovery, or database migration is
  required. Existing browser databases are left untouched and unused.
- Browser development (`npm run dev`) requires the shared daemon (`chorale --serve`)
  through the Vite `/v1` proxy. Electron starts or reuses that daemon automatically.

## 3. Core data contracts

```ts
type ScoreAnchor = {
  startMeasure: number;
  endMeasure: number;
  beat?: number;
  voiceId?: string;
  abcOffset?: number;
  playbackSeconds?: number;
  playbackFraction?: number;
  label?: string;
};

type RationalDuration = {
  numerator: number;
  denominator: number;
};

type MusicalPosition = {
  measure: number;
  offset: RationalDuration;
};

type AnnotationKind =
  | 'chord'
  | 'modulation'
  | 'voice-leading'
  | 'explanation';

type AnnotationBase = {
  id: string;
  span: { startMeasure: number; endMeasure: number };
  label: string;
  body: string;
  source: 'user' | 'assistant';
  agentProfiles?: AgentProfileId[];
  createdAt: string;
  updatedAt: string;
};

type Annotation =
  | AnnotationBase & {
      kind: 'chord';
      position: MusicalPosition;
      chordSymbol: string;
      romanNumeral?: string;
    }
  | AnnotationBase & {
      kind: 'modulation' | 'voice-leading' | 'explanation';
    };
```

The same canonical `Annotation` type crosses document, context, IPC validation, runtime snapshot, tools, and overlay boundaries. Legacy annotation records are normalized at load time before React consumes them.

## 4. State invariants

- `startMeasure <= endMeasure`; a single selection uses equal values.
- Playback and chat-link navigation use `startMeasure` for a range.
- Prompt snapshots never change after send.
- One request creates one parsed `ScoreSnapshot`; tools do not reparse the score.
- Tools and tool events cannot mutate document state directly; the renderer may apply a validated proposal through the document store after an explicit user action.
- Apply All validates all eligible proposals and commits all or none in one renderer transaction.
- Pending proposals are actionable only when document ID and revision still match; otherwise they display Outdated.
- Annotation edits do not create ABC revisions.
- Deleting chat cannot delete accepted document annotations.
- abcjs and React never own the same DOM subtree.

## 5. Normalization, migration, and default score installation

- `storageAdapter.getDocuments()` invokes pure `normalizeFileDocument` for service responses.
- `useDocumentStore` owns UI state and mutations, not schema migration.
- Fresh workspace installations without existing documents initialize with **Aus meines Herzens Grunde, BWV 269** (J.S. Bach; Riemenschneider 1) as the default preset sample, pre-populated with 25 structured annotations: pickup, 21 measure summaries, and three passage explanations (`src/data/defaultScore.ts`). The legacy ID `bwv-371-abc` and asset URL `public/samples/bwv_371.abc` remain stable for compatibility; 371 refers to the collection size, not this work's BWV number.
- The example's independent note-level analysis is cross-checked against [Andrew Jones's analysis, proofread by Dmitri Tymoczko and Hamish Robb](https://github.com/cuthbertLab/music21/blob/master/music21/corpus/bach/choraleAnalyses/riemenschneider001.rntxt). Differences in harmonic reduction are explicit, particularly m. 1; brief passing sonorities are distinguished from structural chords. Annotation changes do not change the written musical notes or migrate user-edited documents.
- Standalone CLI/MCP daemon startups (`LocalDocumentStore`) automatically seed the same default score and annotations (`server/default-score.mjs`) when the database is empty (`seedDefault: true`).
- Legacy annotation kinds normalize to the canonical four-kind model.
- Conversation v4 data is normalized when loaded from SQLite, including stopped
  status for interrupted streams and restored pending queues. No legacy browser
  stores are read or imported.

## 6. Failure boundaries

- Invalid ABC or invalid normalized score data prevents passage tools from running.
- IPC validation rejects malformed ranges, rational values, annotations, and oversized fields.
- Provider and tool errors are summarized without exposing credentials or full score payloads.
- Request and tool events are correlated by `requestId` and `toolCallId`.
- Abort, file switch, chat close, reload, or window destruction causes late events to be ignored.
- Loading or refreshing a clean workspace does not trigger a write. Local changes are saved in order. A failed save retains the in-memory workspace and exposes the error, a retry, and a downloadable workspace draft in the header.

## 7. Deferred architecture

The current data model deliberately omits analysis fingerprints, stale annotation state, dependency tracking, regeneration metadata, agent-initiated insertion/deletion, and metadata mutation. Those require a separate next-sprint design rather than dormant fields in the MVP schema.
