export { DEFAULT_SCORE_ENGRAVING_OPTIONS, hideSyntheticTupletRests, prepareAbcForEngraving, renderEngravedScore, renderPlaybackScore } from './engraving/abcjs.js';
export { findStaffBarlineMismatches } from './engraving/staff-alignment.js';
export { expandVoiceRepeatBars, validateScoreAlignment } from './engraving/validation.js';
export type {
  ScoreIssue,
  ScoreIssueCode,
  ScoreIssueSeverity,
  ScoreValidationOptions,
  ScoreValidationResult,
  ScoreValidationSummary,
} from './engraving/validation.js';
export { parseCompatibleAbc } from './engraving/abcjs-compatibility.js';
export * from './engraving/annotations.js';
export * from './engraving/systems.js';
export { measureHighlightBounds } from './engraving/measure-bounds.js';
export { buildMeasureTimingEvents, mountProgressiveScore, splitAbcIntoSystemChunks } from './engraving/progressive.js';
export type { EngravingPreparationOptions } from './engraving/abcjs.js';
export type {
  MountProgressiveScoreOptions,
  ProgressiveAudioNote,
  ProgressiveAudioTimeline,
  ProgressiveChunkState,
  ProgressiveScoreController,
  ProgressiveScoreTimeline,
  ProgressiveTimingEvent,
  SplitAbcOptions,
  SplitAbcResult,
  SystemChunk,
} from './engraving/progressive.js';
