import type abcjs from 'abcjs';
import { buildScoreTiming, compareRational, addRational, createRational } from '../structure/score-timing.mjs';
import { getPaddedBarDurationMismatches } from './abcjs-compatibility.js';
import { findStaffBarlineMismatches } from './staff-alignment.js';

export type ScoreIssueSeverity = 'error' | 'warning';

export type ScoreIssueCode =
  | 'NO_TUNES'
  | 'MEASURE_COUNT_MISMATCH'
  | 'VOICE_BAR_COUNT_MISMATCH'
  | 'VOLTA_MISMATCH'
  | 'REPEAT_MISMATCH'
  | 'BARLINE_TYPE_MISMATCH'
  | 'REPEAT_EXPANSION_DRIFT'
  | 'BAR_DURATION_MISMATCH'
  | 'STAFF_BAR_COUNT_MISMATCH'
  | 'BARLINE_DISPLACED'
  | 'ENGRAVED_BARLINE_TYPE_MISMATCH'
  | 'PLAYBACK_INVALID_TIMING'
  | 'PLAYBACK_OVERRUN'
  | 'PARSER_ERROR_WARNING'
  | 'UNSUPPORTED_TIMING';

export interface ScoreIssue {
  code: ScoreIssueCode;
  severity: ScoreIssueSeverity;
  message: string;
  measure?: number;
  bar?: number;
  playbackBar?: number;
  voice?: string;
  staff?: number;
  system?: number;
  expected?: string | number;
  actual?: string | number;
}

export interface ScoreValidationOptions {
  /** Expected number of written measures from the source (e.g. MusicXML). */
  sourceMeasures?: number;
  /** Tolerance in SVG px for engraved barline x-position alignment (default 2). */
  barlineTolerance?: number;
  /** Check repeat-expanded playback via setUpAudio() when available (default true). */
  checkPlayback?: boolean;
  /** Check engraved layout via tune.engraver when present (default true). */
  checkEngraving?: boolean;
}

export interface ScoreValidationSummary {
  errors: number;
  warnings: number;
  sourceMeasures?: number;
  parsedMeasures: number;
  voiceCount: number;
  systems: number;
  expandedBars?: number;
  benignParserWarnings: number;
  errorParserWarnings: number;
}

export interface ScoreValidationResult {
  ok: boolean;
  issues: ScoreIssue[];
  summary: ScoreValidationSummary;
}

interface BarDescriptor {
  /** Source bar index (0-based within the voice). */
  index: number;
  leftRepeat: boolean;
  rightRepeat: boolean;
  startEnding: string;
  endEnding: boolean;
  barType: string;
}

interface ParsedBarElement {
  el_type?: string;
  type?: string;
  startEnding?: string;
  endEnding?: boolean;
  rest?: { type?: string };
}

interface EngravedBarElement {
  type: string;
  x?: number;
  abcelem?: { type?: string; startEnding?: string; endEnding?: boolean };
  children?: { type: string; x?: number }[];
}

interface EngravedStaffGroup {
  voices: { duplicate?: boolean; children: EngravedBarElement[] }[];
}

function normalizeEnding(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, '').replace(/\.$/, '');
}

function isLeftRepeat(type: string): boolean {
  return type === 'bar_left_repeat' || type === 'bar_dbl_repeat';
}

function isRightRepeat(type: string): boolean {
  return type === 'bar_right_repeat' || type === 'bar_dbl_repeat';
}

function normalizeBarType(type = ''): string {
  if (type === 'bar_dbl_repeat') return 'bar_dbl_repeat';
  if (type === 'bar_right_repeat') return 'bar_right_repeat';
  if (type === 'bar_left_repeat') return 'bar_left_repeat';
  if (type === 'bar_thin_thin') return 'bar_thin_thin';
  if (type === 'bar_thin_thick') return 'bar_thin_thick';
  if (type === 'bar_thick_thin') return 'bar_thick_thin';
  return 'bar_thin';
}

function parseEndingPasses(spec: string): Set<number> {
  const passes = new Set<number>();
  if (!spec) return passes;
  for (const part of spec.split(',')) {
    const range = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (Number.isInteger(start) && Number.isInteger(end) && start <= end && end - start < 32) {
        for (let n = start; n <= end; n++) passes.add(n);
      }
    } else if (/^\d+$/.test(part)) {
      passes.add(Number(part));
    }
  }
  return passes;
}

/**
 * Extracts per-voice bar boundaries from parsed abcjs lines (layout-independent).
 * Handles multiple voices sharing a single staff as well as multi-staff scores.
 */
function collectVoiceBars(tune: abcjs.TuneObject): Array<{ voiceId: string; bars: BarDescriptor[] }> {
  const voiceMap = new Map<string, {
    bars: BarDescriptor[];
    pendingLeftRepeat: boolean;
    pendingStartEnding: string;
    hasContent: boolean;
  }>();

  const lines = (tune as { lines?: Array<{ staff?: Array<{ voices?: ParsedBarElement[][] }> }> }).lines ?? [];
  for (const line of lines) {
    let slot = 0;
    for (const staff of line.staff ?? []) {
      for (const voice of staff.voices ?? []) {
        const voiceId = `voice-${++slot}`;
        let state = voiceMap.get(voiceId);
        if (!state) {
          state = { bars: [], pendingLeftRepeat: false, pendingStartEnding: '', hasContent: false };
          voiceMap.set(voiceId, state);
        }
        for (const el of voice ?? []) {
          if (el.el_type === 'note' && el.rest?.type !== 'spacer') {
            state.hasContent = true;
            continue;
          }
          if (el.el_type !== 'bar') continue;
          const type = el.type || '';
          if (type === 'bar_invisible') continue;
          const leftRep = isLeftRepeat(type);
          const rightRep = isRightRepeat(type);
          const startEnding = normalizeEnding(el.startEnding);
          const endEnding = Boolean(el.endEnding);

          if (!state.hasContent) {
            if (leftRep) state.pendingLeftRepeat = true;
            if (startEnding) state.pendingStartEnding = startEnding;
            if (rightRep || endEnding) {
              const prev = state.bars.at(-1);
              if (prev) {
                if (rightRep) prev.rightRepeat = true;
                if (endEnding) prev.endEnding = true;
                if (rightRep) prev.barType = normalizeBarType(type);
              }
            }
            continue;
          }

          state.bars.push({
            index: state.bars.length,
            leftRepeat: state.pendingLeftRepeat,
            rightRepeat: rightRep,
            startEnding: state.pendingStartEnding,
            endEnding,
            barType: normalizeBarType(type),
          });
          state.pendingLeftRepeat = leftRep;
          state.pendingStartEnding = startEnding;
          state.hasContent = false;
        }
      }
    }
  }

  for (const state of voiceMap.values()) {
    if (state.hasContent) {
      state.bars.push({
        index: state.bars.length,
        leftRepeat: state.pendingLeftRepeat,
        rightRepeat: false,
        startEnding: state.pendingStartEnding,
        endEnding: false,
        barType: 'bar_thin',
      });
    }
  }

  return [...voiceMap.entries()].map(([voiceId, state]) => ({ voiceId, bars: state.bars }));
}

/**
 * Simulates standard repeat/volta expansion for a single voice's bar sequence.
 * Returns the ordered list of source bar indices played.
 */
export function expandVoiceRepeatBars(bars: readonly BarDescriptor[]): number[] {
  if (!bars.length) return [];
  const maxPassesByRepeat = new Map<number, number>();
  // Precompute max pass count for each repeat section based on ending brackets inside it.
  {
    let sectionStart = 0;
    let maxEnding = 1;
    let sawEnding = false;
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i];
      if (bar.leftRepeat && i > sectionStart) {
        sectionStart = i;
        maxEnding = 1;
        sawEnding = false;
      }
      if (bar.startEnding) {
        sawEnding = true;
        for (const p of parseEndingPasses(bar.startEnding)) {
          if (p > maxEnding) maxEnding = p;
        }
      }
      if (bar.rightRepeat) {
        maxPassesByRepeat.set(i, sawEnding ? Math.max(2, maxEnding) : 2);
        sectionStart = i + 1;
        maxEnding = 1;
        sawEnding = false;
      }
    }
  }

  const expanded: number[] = [];
  const maxExpanded = Math.max(bars.length * 6, 128);
  let i = 0;
  let repeatStart = 0;
  let pass = 1;
  let activeEnding: Set<number> | null = null;
  const completedRepeats = new Map<number, number>();

  while (i < bars.length && expanded.length < maxExpanded) {
    const bar = bars[i];
    if (bar.leftRepeat && !activeEnding) {
      repeatStart = i;
    }
    if (bar.startEnding) {
      activeEnding = parseEndingPasses(bar.startEnding);
    }

    const shouldSkip = activeEnding !== null && activeEnding.size > 0 && !activeEnding.has(pass);
    if (!shouldSkip) {
      expanded.push(i);
    }

    if (bar.rightRepeat) {
      if (shouldSkip) {
        // Skipping a prior volta (e.g. passing ending 1 on pass 2): advance into the next ending
        // without triggering the repeat barline or resetting the pass counter.
        if (bar.endEnding) activeEnding = null;
        i += 1;
        continue;
      }
      const targetPasses = maxPassesByRepeat.get(i) ?? 2;
      const seenCount = (completedRepeats.get(i) ?? 0) + 1;
      completedRepeats.set(i, seenCount);
      if (pass < targetPasses && seenCount < targetPasses) {
        pass += 1;
        activeEnding = null;
        i = repeatStart;
        continue;
      }
      // Done repeating this section.
      pass = 1;
      activeEnding = null;
      repeatStart = i + 1;
      i += 1;
      continue;
    }

    if (bar.endEnding) {
      activeEnding = null;
      if (!shouldSkip && pass > 1) {
        pass = 1;
        repeatStart = i + 1;
      }
    }
    i += 1;
  }

  return expanded;
}

function stripHtml(text: string): string {
  return text.replace(/<[^>]+>/g, '');
}

function classifyParserWarnings(warnings: readonly string[] | undefined): {
  benign: number;
  errors: string[];
} {
  let benign = 0;
  const errors: string[] = [];
  for (const raw of warnings ?? []) {
    if (typeof raw !== 'string') continue;
    const isLinebreakNoise = /Unknown character ignored:/.test(raw)
      && /<span[^>]*>\$<\/span>/.test(raw);
    const isPedalDecorationNoise = /Unknown decoration:\s*ped(?:-up)?\b/.test(raw);
    if (isLinebreakNoise || isPedalDecorationNoise) {
      benign += 1;
      continue;
    }
    errors.push(stripHtml(raw).trim());
  }
  return { benign, errors };
}

function visibleEngravedBars(items: EngravedBarElement[]) {
  return items.filter((item) => item.type === 'bar' && item.abcelem?.type !== 'bar_invisible');
}

function checkEngravedAlignment(
  tune: abcjs.TuneObject,
  tolerance: number,
  issues: ScoreIssue[],
): number {
  const staffGroups = (tune as { engraver?: { staffgroups?: EngravedStaffGroup[] } }).engraver?.staffgroups ?? [];
  if (!staffGroups.length) return 0;

  for (const mismatch of findStaffBarlineMismatches(tune, tolerance)) {
    if (mismatch.bars !== mismatch.expectedBars) {
      issues.push({
        code: 'STAFF_BAR_COUNT_MISMATCH',
        severity: 'error',
        system: mismatch.system,
        staff: mismatch.staff,
        expected: mismatch.expectedBars,
        actual: mismatch.bars,
        message: `System ${mismatch.system}, staff ${mismatch.staff} has ${mismatch.bars} bars (expected ${mismatch.expectedBars}).`,
      });
    }
    for (const moved of mismatch.moved) {
      issues.push({
        code: 'BARLINE_DISPLACED',
        severity: 'error',
        system: mismatch.system,
        staff: mismatch.staff,
        bar: moved.bar,
        expected: Number(moved.expected.toFixed(2)),
        actual: Number(moved.x.toFixed(2)),
        message: `System ${mismatch.system}, staff ${mismatch.staff}, bar ${moved.bar} displaced (${moved.x.toFixed(1)} vs ${moved.expected.toFixed(1)}).`,
      });
    }
  }

  for (let s = 0; s < staffGroups.length; s++) {
    const staves = staffGroups[s].voices.filter((voice) => !voice.duplicate);
    if (staves.length < 2) continue;
    const perStaffBars = staves.map((staff) => visibleEngravedBars(staff.children));
    const refBars = perStaffBars[0];
    for (let st = 1; st < perStaffBars.length; st++) {
      const otherBars = perStaffBars[st];
      const len = Math.min(refBars.length, otherBars.length);
      for (let b = 0; b < len; b++) {
        const refType = normalizeBarType(refBars[b].abcelem?.type);
        const otherType = normalizeBarType(otherBars[b].abcelem?.type);
        const refEnding = normalizeEnding(refBars[b].abcelem?.startEnding);
        const otherEnding = normalizeEnding(otherBars[b].abcelem?.startEnding);
        const refEndEnding = Boolean(refBars[b].abcelem?.endEnding);
        const otherEndEnding = Boolean(otherBars[b].abcelem?.endEnding);
        if (refType !== otherType && refEnding === otherEnding && refEndEnding === otherEndEnding) {
          issues.push({
            code: 'ENGRAVED_BARLINE_TYPE_MISMATCH',
            severity: 'warning',
            system: s + 1,
            staff: st + 1,
            expected: refType,
            actual: otherType,
            message: `System ${s + 1}, staff ${st + 1}, bar ${b + 1} has barline type ${otherType} (expected ${refType}).`,
          });
        }
      }
    }
  }

  return staffGroups.length;
}

/**
 * Runs deterministic structural, volta/repeat, duration, playback, and optional
 * engraving validation against a parsed or engraved abcjs TuneObject.
 */
export function validateScoreAlignment(
  tune: abcjs.TuneObject | undefined,
  options: ScoreValidationOptions = {},
): ScoreValidationResult {
  const {
    sourceMeasures,
    barlineTolerance = 2,
    checkPlayback = true,
    checkEngraving = true,
  } = options;

  const issues: ScoreIssue[] = [];
  if (!tune) {
    issues.push({
      code: 'NO_TUNES',
      severity: 'error',
      message: 'No ABC tune to validate.',
    });
    return {
      ok: false,
      issues,
      summary: {
        errors: 1,
        warnings: 0,
        sourceMeasures,
        parsedMeasures: 0,
        voiceCount: 0,
        systems: 0,
        benignParserWarnings: 0,
        errorParserWarnings: 0,
      },
    };
  }

  const voiceBars = collectVoiceBars(tune);
  let parsedMeasures = 0;
  let timingResult: ReturnType<typeof buildScoreTiming> | null = null;
  try {
    timingResult = buildScoreTiming(tune);
    parsedMeasures = timingResult.measures.length;
  } catch (error) {
    const err = error as { message?: string; code?: string };
    issues.push({
      code: 'UNSUPPORTED_TIMING',
      severity: 'warning',
      message: `Score timing check skipped: ${err?.message ?? String(error)}`,
    });
    parsedMeasures = voiceBars[0]?.bars.length ?? 0;
  }

  if (sourceMeasures !== undefined && parsedMeasures !== sourceMeasures) {
    issues.push({
      code: 'MEASURE_COUNT_MISMATCH',
      severity: 'error',
      expected: sourceMeasures,
      actual: parsedMeasures,
      message: `Parsed measure count (${parsedMeasures}) does not match source (${sourceMeasures}).`,
    });
  }

  let expandedBars: number | undefined;
  if (voiceBars.length >= 2) {
    const ref = voiceBars[0];
    const refExpanded = expandVoiceRepeatBars(ref.bars);
    expandedBars = refExpanded.length;

    for (let v = 1; v < voiceBars.length; v++) {
      const other = voiceBars[v];
      if (other.bars.length !== ref.bars.length) {
        issues.push({
          code: 'VOICE_BAR_COUNT_MISMATCH',
          severity: 'error',
          voice: other.voiceId,
          expected: ref.bars.length,
          actual: other.bars.length,
          message: `${other.voiceId} has ${other.bars.length} bars (expected ${ref.bars.length} matching ${ref.voiceId}).`,
        });
      }

      const len = Math.min(ref.bars.length, other.bars.length);
      for (let i = 0; i < len; i++) {
        const a = ref.bars[i];
        const b = other.bars[i];
        const measure = i + 1;

        if (a.startEnding !== b.startEnding || a.endEnding !== b.endEnding) {
          issues.push({
            code: 'VOLTA_MISMATCH',
            severity: 'error',
            measure,
            voice: other.voiceId,
            expected: `start=${a.startEnding || 'none'},end=${a.endEnding}`,
            actual: `start=${b.startEnding || 'none'},end=${b.endEnding}`,
            message: `Measure ${measure}: ${other.voiceId} volta markers (start="${b.startEnding}", end=${b.endEnding}) differ from ${ref.voiceId} (start="${a.startEnding}", end=${a.endEnding}).`,
          });
        }

        if (a.leftRepeat !== b.leftRepeat || a.rightRepeat !== b.rightRepeat) {
          issues.push({
            code: 'REPEAT_MISMATCH',
            severity: 'error',
            measure,
            voice: other.voiceId,
            expected: `left=${a.leftRepeat},right=${a.rightRepeat}`,
            actual: `left=${b.leftRepeat},right=${b.rightRepeat}`,
            message: `Measure ${measure}: ${other.voiceId} repeat barline (left=${b.leftRepeat}, right=${b.rightRepeat}) differs from ${ref.voiceId} (left=${a.leftRepeat}, right=${a.rightRepeat}).`,
          });
        } else if (a.barType !== b.barType) {
          issues.push({
            code: 'BARLINE_TYPE_MISMATCH',
            severity: 'warning',
            measure,
            voice: other.voiceId,
            expected: a.barType,
            actual: b.barType,
            message: `Measure ${measure}: ${other.voiceId} barline type ${b.barType} differs from ${ref.voiceId} (${a.barType}).`,
          });
        }
      }

      const otherExpanded = expandVoiceRepeatBars(other.bars);
      let firstDrift = -1;
      const compareLen = Math.min(refExpanded.length, otherExpanded.length);
      for (let p = 0; p < compareLen; p++) {
        if (refExpanded[p] !== otherExpanded[p]) {
          firstDrift = p;
          break;
        }
      }
      if (firstDrift >= 0 || refExpanded.length !== otherExpanded.length) {
        const playbackBar = (firstDrift >= 0 ? firstDrift : compareLen) + 1;
        issues.push({
          code: 'REPEAT_EXPANSION_DRIFT',
          severity: 'error',
          playbackBar,
          voice: other.voiceId,
          measure: firstDrift >= 0 ? refExpanded[firstDrift] + 1 : undefined,
          expected: firstDrift >= 0 ? refExpanded[firstDrift] + 1 : refExpanded.length,
          actual: firstDrift >= 0 ? otherExpanded[firstDrift] + 1 : otherExpanded.length,
          message: firstDrift >= 0
            ? `Playback bar ${playbackBar}: ${other.voiceId} plays source measure ${otherExpanded[firstDrift] + 1} while ${ref.voiceId} plays ${refExpanded[firstDrift] + 1}.`
            : `Expanded playback length differs: ${other.voiceId} has ${otherExpanded.length} bars vs ${ref.voiceId}'s ${refExpanded.length}.`,
        });
      }
    }
  } else if (voiceBars.length === 1) {
    expandedBars = expandVoiceRepeatBars(voiceBars[0].bars).length;
  }

  // Exact rational duration alignment across voices per written measure (from buildScoreTiming),
  // plus any real source duration mismatches that padVoicesAtBarlines() repaired during engraving.
  const paddedMismatches = getPaddedBarDurationMismatches(tune);
  const reportedDurationKeys = new Set<string>();
  for (const padded of paddedMismatches) {
    const key = `${padded.measure}:${padded.voiceId}`;
    reportedDurationKeys.add(key);
    issues.push({
      code: 'BAR_DURATION_MISMATCH',
      severity: 'error',
      measure: padded.measure,
      voice: padded.voiceId,
      expected: padded.expected,
      actual: padded.actual,
      message: `Measure ${padded.measure}: ${padded.voiceId} duration ${padded.actual} padded to ${padded.expected} at barline.`,
    });
  }
  if (timingResult && timingResult.voices.length >= 2) {
    const zero = createRational(0);
    const perVoiceMeasureDurs = timingResult.voices.map((voice) => {
      const durs = new Map<number, ReturnType<typeof createRational>>();
      for (const entry of voice.entries) {
        const el = entry.element as { el_type?: string; rest?: { type?: string } };
        if (el?.el_type !== 'note' || el?.rest?.type === 'spacer') continue;
        const end = addRational(entry.offset, entry.duration);
        const prev = durs.get(entry.measure);
        if (!prev || compareRational(end, prev) > 0) durs.set(entry.measure, end);
      }
      return { voiceId: voice.voiceId, durs };
    });

    for (const m of timingResult.measures) {
      const refDur = perVoiceMeasureDurs[0].durs.get(m.measure);
      if (!refDur || compareRational(refDur, zero) <= 0) continue;
      for (let v = 1; v < perVoiceMeasureDurs.length; v++) {
        const otherDur = perVoiceMeasureDurs[v].durs.get(m.measure);
        if (!otherDur || compareRational(otherDur, zero) <= 0) continue;
        if (compareRational(otherDur, refDur) !== 0) {
          const key = `${m.measure}:${perVoiceMeasureDurs[v].voiceId}`;
          if (reportedDurationKeys.has(key)) continue;
          issues.push({
            code: 'BAR_DURATION_MISMATCH',
            severity: 'error',
            measure: m.measure,
            voice: perVoiceMeasureDurs[v].voiceId,
            expected: `${refDur.num}/${refDur.den}`,
            actual: `${otherDur.num}/${otherDur.den}`,
            message: `Measure ${m.measure}: ${perVoiceMeasureDurs[v].voiceId} duration ${otherDur.num}/${otherDur.den} differs from ${perVoiceMeasureDurs[0].voiceId} (${refDur.num}/${refDur.den}).`,
          });
        }
      }
    }
  }

  // Optional playback timeline sanity check via setUpAudio().
  if (checkPlayback && typeof tune.setUpAudio === 'function') {
    try {
      const audio = tune.setUpAudio({ chordsOff: true });
      const tracks = (audio?.tracks ?? []) as Array<Array<{ cmd?: string; start?: number; duration?: number }>>;
      const barLen = typeof tune.getBarLength === 'function' ? tune.getBarLength() : 0;
      const reportedTotal = typeof audio?.totalDuration === 'number' && Number.isFinite(audio.totalDuration) && audio.totalDuration > 0
        ? audio.totalDuration
        : undefined;
      // Anchor PLAYBACK_OVERRUN to abcjs's own totalDuration when available so
      // strophic multi-pass repeats, D.S./D.C., and overlong-bar playback don't
      // produce false positives (cross-voice repeat/volta drift is already checked
      // deterministically by VOLTA_MISMATCH / REPEAT_MISMATCH / REPEAT_EXPANSION_DRIFT).
      const expectedEnd = reportedTotal ?? (() => {
        const refExpandedForEnd = voiceBars.length ? expandVoiceRepeatBars(voiceBars[0].bars) : [];
        if (timingResult && refExpandedForEnd.length && timingResult.measures.length === voiceBars[0].bars.length) {
          let totalQuarters = 0;
          for (const idx of refExpandedForEnd) {
            const d = timingResult.measures[idx]?.duration;
            if (d) totalQuarters += d.num / d.den;
          }
          return totalQuarters / 4;
        }
        return expandedBars !== undefined && barLen > 0 ? expandedBars * barLen : undefined;
      })();

      for (let t = 0; t < tracks.length; t++) {
        let maxEnd = 0;
        let badTiming = false;
        for (const event of tracks[t] ?? []) {
          if (event.cmd !== 'note') continue;
          if (
            typeof event.start !== 'number' || !Number.isFinite(event.start) || event.start < 0
            || typeof event.duration !== 'number' || !Number.isFinite(event.duration) || event.duration <= 0
          ) {
            badTiming = true;
            break;
          }
          const end = event.start + event.duration;
          if (end > maxEnd) maxEnd = end;
        }
        if (badTiming) {
          issues.push({
            code: 'PLAYBACK_INVALID_TIMING',
            severity: 'error',
            voice: `track-${t + 1}`,
            message: `Audio track ${t + 1} contains invalid (negative/NaN/zero-duration) note timing.`,
          });
        } else if (expectedEnd !== undefined && maxEnd > expectedEnd + barLen * 0.5 + 1e-4) {
          issues.push({
            code: 'PLAYBACK_OVERRUN',
            severity: 'error',
            voice: `track-${t + 1}`,
            expected: Number(expectedEnd.toFixed(3)),
            actual: Number(maxEnd.toFixed(3)),
            message: `Audio track ${t + 1} extends to ${maxEnd.toFixed(2)} units, beyond expected expanded end ${expectedEnd.toFixed(2)}.`,
          });
        }
      }
    } catch (error) {
      issues.push({
        code: 'PLAYBACK_INVALID_TIMING',
        severity: 'warning',
        message: `setUpAudio() threw: ${(error as Error)?.message ?? String(error)}`,
      });
    }
  }

  let systems = 0;
  if (checkEngraving) {
    systems = checkEngravedAlignment(tune, barlineTolerance, issues);
  }

  const { benign, errors: parserErrors } = classifyParserWarnings(tune.warnings);
  for (const warning of parserErrors.slice(0, 20)) {
    issues.push({
      code: 'PARSER_ERROR_WARNING',
      severity: 'warning',
      message: warning,
    });
  }

  const errors = issues.filter((issue) => issue.severity === 'error').length;
  const warnings = issues.filter((issue) => issue.severity === 'warning').length;

  return {
    ok: errors === 0,
    issues,
    summary: {
      errors,
      warnings,
      sourceMeasures,
      parsedMeasures,
      voiceCount: voiceBars.length,
      systems,
      expandedBars,
      benignParserWarnings: benign,
      errorParserWarnings: parserErrors.length,
    },
  };
}
