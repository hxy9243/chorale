import type abcjs from 'abcjs';
import { computeScoreMeasureMapping } from '../structure/score-timing.mjs';
import { parseCompatibleAbc } from './abcjs-compatibility.js';
import {
  prepareAbcForAudio,
  renderEngravedScore,
  resolveAudioTuplets,
  type EngravingPreparationOptions,
} from './abcjs.js';
import { restoreSourcePrograms } from './programs.js';

const CLEF_KEYWORD = /^(?:treble|bass|alto|tenor|baritone|mezzo|soprano|perc|tab|none)(?:[+-](?:8|15))?(?:\s|$)/i;
const INLINE_FIELD_RE = /\[([KMLQ]):([^\]]+)\]/g;
const LINE_END_BAR_RE = /%(\d+)\s*$/;
const VOICE_BODY_START_RE = /^V:\s*(\S+)\s*$/;
const DEFAULT_SYSTEMS_PER_CHUNK = 4;
const DEFAULT_INITIAL_CHUNKS = 2;
const DEFAULT_MIN_SYSTEMS = 16;
const DEFAULT_MIN_CHARS = 20_000;
const DEFAULT_SYSTEM_HEIGHT_PX = 220;
const DEFAULT_ROOT_MARGIN = '900px 0px';

export interface SplitAbcOptions {
  systemsPerChunk?: number;
  minSystemsForProgressive?: number;
  minChars?: number;
}

export interface SystemChunk {
  index: number;
  startLine: number;
  endLine: number;
  lineCount: number;
  barOffset: number;
  barEnd: number;
  barCount: number;
  suppressInitialMeter: boolean;
  abc: string;
}

export interface SplitAbcResult {
  chunks: SystemChunk[];
  totalSystems: number;
  totalMeasures: number;
  firstMeasureNumber: number;
  barMarks: number[];
}

export interface ProgressiveAudioNote {
  id: string;
  onsetSeconds: number;
  durationSeconds: number;
  midiPitch: number;
  volume?: number;
  voice: number;
}

export interface ProgressiveTimingEvent {
  type: 'event';
  time: number;
  milliseconds: number;
  measureNumber: number;
  measureStart?: boolean;
  startChar?: number;
  startCharArray?: number[];
  elements?: unknown[];
  left?: number | null;
  top?: number | null;
  height?: number | null;
  __placeholder?: boolean;
  __chunkIndex?: number;
  [key: string]: unknown;
}

export interface ProgressiveAudioTimeline {
  notes: ProgressiveAudioNote[];
  duration: number;
  audio: ReturnType<abcjs.TuneObject['setUpAudio']>;
}

export interface ProgressiveScoreTimeline extends ProgressiveAudioTimeline {
  events: ProgressiveTimingEvent[];
  measures: ProgressiveTimingEvent[];
  lastMeasure: number;
  measureMapping: ReturnType<typeof computeScoreMeasureMapping> | undefined;
  __progressive: true;
}

export interface ProgressiveChunkState extends SystemChunk {
  el: HTMLDivElement;
  rendered: boolean;
  tune: abcjs.TuneObject | null;
  events: ProgressiveTimingEvent[];
  startTime: number;
  endTime: number;
}

export interface MountProgressiveScoreOptions extends SplitAbcOptions {
  viewport?: Element | Document | null;
  renderOptions?: abcjs.AbcVisualParams;
  engravingOptions?: EngravingPreparationOptions;
  chordsOff?: boolean;
  initialChunks?: number;
  rootMargin?: string;
  onChunkRendered?: ((chunk: ProgressiveChunkState, events: ProgressiveTimingEvent[]) => void) | null;
}

export interface ProgressiveScoreController {
  timeline: ProgressiveScoreTimeline;
  chunks: ProgressiveChunkState[];
  totalSystems: number;
  totalMeasures: number;
  rebuildTimeline(options?: { chordsOff?: boolean }): ProgressiveScoreTimeline;
  readonly renderedCount: number;
  ensureChunkRendered(index: number): boolean;
  ensureBarRendered(barIndex: number): boolean;
  ensureMeasureRendered(measure: number): boolean;
  ensureTimeRendered(time: number): boolean;
  disconnect(): void;
}

type RawAudioEvent = {
  cmd?: string;
  pitch?: number;
  start?: number;
  duration?: number;
  volume?: number;
};

type ParsedElement = {
  el_type?: string;
  type?: string;
  duration?: number;
  startChar?: number;
  rest?: { type?: string };
  startTriplet?: number;
  tripletMultiplier?: number;
  tripletR?: number;
};

type ParsedTune = abcjs.TuneObject & {
  totalTime?: number;
  metaText?: { tempo?: { bpm?: number; duration?: number[] } };
  lines?: Array<{ staff?: Array<{ voices?: ParsedElement[][] }> }>;
};

/**
 * Extracts playback notes and duration from an undrawn parsed abcjs TuneObject
 * without calling setTiming() (which requires an attached SVG engraver).
 */
function buildAudioTimeline(tune: abcjs.TuneObject, { chordsOff = true } = {}): ProgressiveAudioTimeline {
  const audio = tune.setUpAudio({ chordsOff });
  const msPerMeasure = tune.millisecondsPerMeasure(audio.tempo);
  const meterSize = tune.getBarLength();
  const secondsPerUnit = meterSize > 0 && msPerMeasure > 0 ? (msPerMeasure / 1000) / meterSize : 0;
  const tracks = (audio.tracks ?? []) as RawAudioEvent[][];
  const notes: ProgressiveAudioNote[] = secondsPerUnit > 0
    ? tracks.flatMap((track, voice) => track.flatMap((event, index) => {
      const { pitch, start, duration, volume } = event;
      if (
        event.cmd !== 'note'
        || pitch === undefined || !Number.isInteger(pitch) || pitch < 0 || pitch > 127
        || start === undefined || !Number.isFinite(start) || start < 0
        || duration === undefined || !Number.isFinite(duration) || duration <= 0
      ) return [];
      return [{
        id: `${voice}:${index}`,
        onsetSeconds: start * secondsPerUnit,
        durationSeconds: duration * secondsPerUnit,
        midiPitch: pitch,
        volume,
        voice,
      }];
    })).sort((a, b) => a.onsetSeconds - b.onsetSeconds)
    : [];
  const lastNoteEnd = notes.reduce((max, n) => Math.max(max, n.onsetSeconds + n.durationSeconds), 0);
  const totalTime = (tune as ParsedTune).totalTime || 0;
  const duration = Math.max(totalTime, (audio.totalDuration || 0) * secondsPerUnit, lastNoteEnd);
  return { notes, duration, audio };
}

/**
 * Splits a multi-voice xml2abc-style ABC score into independently renderable
 * system chunks while preserving voice state (key, clef, meter, unit length)
 * and canonical bar offsets. Returns null when the source cannot be safely
 * chunked (e.g., short score, lyrics/text blocks, or mismatched voice lines).
 */
export function splitAbcIntoSystemChunks(
  source: string,
  {
    systemsPerChunk = DEFAULT_SYSTEMS_PER_CHUNK,
    minSystemsForProgressive = DEFAULT_MIN_SYSTEMS,
    minChars = DEFAULT_MIN_CHARS,
  }: SplitAbcOptions = {},
): SplitAbcResult | null {
  if (!source || source.length < minChars) return null;
  if (/^%%begintext\b|^w:/m.test(source)) return null;

  const lines = source.split(/\r?\n/);
  const headerLines: string[] = [];
  const voiceBlocks: Array<{ id: string; header: string; lines: string[] }> = [];
  let current: { id: string; header: string; lines: string[] } | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!current) {
      const startMatch = line.match(VOICE_BODY_START_RE);
      if (startMatch && !/^K:/m.test(headerLines.join('\n'))) {
        headerLines.push(line);
        continue;
      }
      if (startMatch) {
        current = { id: startMatch[1], header: line, lines: [] };
        continue;
      }
      headerLines.push(line);
      continue;
    }
    const nextMatch = line.match(VOICE_BODY_START_RE);
    if (nextMatch) {
      voiceBlocks.push(current);
      current = { id: nextMatch[1], header: line, lines: [] };
      continue;
    }
    if (trimmed) current.lines.push(line);
  }
  if (current) voiceBlocks.push(current);

  if (!voiceBlocks.length) return null;
  const totalSystems = voiceBlocks[0].lines.length;
  if (totalSystems < minSystemsForProgressive) return null;

  // Verify every voice block has the same number of lines and matching %<bar> markers.
  const barMarks = voiceBlocks[0].lines.map((line) => {
    const match = line.match(LINE_END_BAR_RE);
    return match ? Number(match[1]) : null;
  });
  if (barMarks.some((value): value is null => value === null || !Number.isInteger(value) || value <= 0)) {
    return null;
  }
  const validBarMarks = barMarks as number[];
  for (let v = 1; v < voiceBlocks.length; v += 1) {
    const block = voiceBlocks[v];
    if (block.lines.length !== totalSystems) return null;
    for (let i = 0; i < totalSystems; i += 1) {
      const match = block.lines[i].match(LINE_END_BAR_RE);
      if (!match || Number(match[1]) !== validBarMarks[i]) return null;
    }
  }

  // Extract initial header metadata for state tracking.
  let headerKey: string | null = null;
  let headerMeter: string | null = null;
  let headerLength: string | null = null;
  let firstMeasureNumber = 1;
  const voiceHeaderClefs = new Map<string, string>();
  const baseHeaderNoMeasureNb: string[] = [];
  const laterHeaderLines: string[] = [];

  for (const line of headerLines) {
    const mKey = line.match(/^K:\s*(.+)$/);
    if (mKey) headerKey = mKey[1].trim();
    const mMeter = line.match(/^M:\s*(.+)$/);
    if (mMeter) headerMeter = mMeter[1].trim();
    const mLength = line.match(/^L:\s*(.+)$/);
    if (mLength) headerLength = mLength[1].trim();
    const mNb = line.match(/^%%measurenb\s+(-?\d+)/i);
    if (mNb) {
      firstMeasureNumber = Math.max(0, Number(mNb[1]));
      continue;
    }
    const mVoice = line.match(/^V:\s*(\S+)\s+(.+)$/);
    if (mVoice) {
      const clefMatch = mVoice[2].match(/\b(?:clef=)?((?:treble|bass|alto|tenor|baritone|mezzo|soprano|perc|tab|none)(?:[+-](?:8|15))?)/i);
      if (clefMatch) voiceHeaderClefs.set(mVoice[1], clefMatch[1]);
    }
    baseHeaderNoMeasureNb.push(line);
    if (!/^Q:/i.test(line)) {
      // Avoid repeating full instrument names on every lazy chunk's first system.
      const laterLine = /^V:/i.test(line)
        ? line.replace(/\s+(?:s?nm)="(?:\\.|[^"\\])*"/gi, '')
        : line;
      laterHeaderLines.push(laterLine);
    }
  }

  // Walk each voice line-by-line to snapshot incoming state at every system boundary.
  const voiceStates = voiceBlocks.map((block) => ({
    key: headerKey,
    clef: voiceHeaderClefs.get(block.id) ?? null,
    meter: headerMeter,
    length: headerLength,
  }));

  const stateSnapshots: Array<Array<{ key: string | null; clef: string | null; meter: string | null; length: string | null }>> = [];
  for (let i = 0; i < totalSystems; i += 1) {
    stateSnapshots.push(voiceStates.map((s) => ({ ...s })));
    for (let v = 0; v < voiceBlocks.length; v += 1) {
      const st = voiceStates[v];
      const text = voiceBlocks[v].lines[i];
      for (const match of text.matchAll(INLINE_FIELD_RE)) {
        const field = match[1];
        const value = match[2].trim();
        if (field === 'K') {
          if (CLEF_KEYWORD.test(value)) {
            st.clef = value;
          } else {
            st.key = value;
          }
        } else if (field === 'M') {
          st.meter = value;
        } else if (field === 'L') {
          st.length = value;
        }
      }
    }
  }

  const totalMeasures = validBarMarks[totalSystems - 1];
  const chunks: SystemChunk[] = [];
  for (let startLine = 0; startLine < totalSystems; startLine += systemsPerChunk) {
    const endLine = Math.min(totalSystems, startLine + systemsPerChunk);
    const barOffset = startLine === 0 ? 0 : validBarMarks[startLine - 1];
    const barEnd = validBarMarks[endLine - 1];
    const isFirst = startLine === 0;
    const header = isFirst ? baseHeaderNoMeasureNb : laterHeaderLines;
    const measureNbLine = `%%measurenb ${firstMeasureNumber + barOffset}`;
    // Insert %%measurenb right after X: (or at top of header).
    const chunkHeader = [...header];
    const xIdx = chunkHeader.findIndex((l) => /^X:/i.test(l));
    chunkHeader.splice(xIdx >= 0 ? xIdx + 1 : 0, 0, measureNbLine);

    const parts = [chunkHeader.join('\n')];
    for (let v = 0; v < voiceBlocks.length; v += 1) {
      const block = voiceBlocks[v];
      const snap = stateSnapshots[startLine][v];
      const prefix: string[] = [];
      if (!isFirst) {
        if (snap.key && snap.key !== headerKey) prefix.push(`[K:${snap.key}]`);
        const origClef = voiceHeaderClefs.get(block.id) ?? null;
        if (snap.clef && snap.clef !== origClef) prefix.push(`[K:${snap.clef}]`);
        if (snap.meter && snap.meter !== headerMeter) prefix.push(`[M:${snap.meter}]`);
        if (snap.length && snap.length !== headerLength) prefix.push(`[L:${snap.length}]`);
      }
      const bodyLines = block.lines.slice(startLine, endLine);
      if (prefix.length) {
        bodyLines[0] = `${prefix.join('')}${bodyLines[0]}`;
      }
      parts.push(`${block.header}\n${bodyLines.join('\n')}`);
    }

    chunks.push({
      index: chunks.length,
      startLine,
      endLine,
      lineCount: endLine - startLine,
      barOffset,
      barEnd,
      barCount: barEnd - barOffset,
      suppressInitialMeter: !isFirst && stateSnapshots[startLine].every((s) => s.meter === headerMeter),
      abc: parts.join('\n'),
    });
  }

  return {
    chunks,
    totalSystems,
    totalMeasures,
    firstMeasureNumber,
    barMarks: validBarMarks,
  };
}

/**
 * Computes measure start times in seconds directly from a parsed abcjs TuneObject
 * without requiring SVG engraving. Matches `configureAudioPlayback` +
 * `disableInlineTempoTiming` (header tempo across all voices, tuplets applied,
 * spacer rests and invisible bars ignored).
 */
export function buildMeasureTimingEvents(
  tune: abcjs.TuneObject,
  totalDuration: number,
  fallbackBpm = 120,
  secondsPerUnitOverride = 0,
): ProgressiveTimingEvent[] {
  const parsed = tune as ParsedTune;
  const events: ProgressiveTimingEvent[] = [];
  const barLength = typeof parsed.getBarLength === 'function' ? parsed.getBarLength() : 1;
  const currentBpm = Number(parsed.metaText?.tempo?.bpm ?? fallbackBpm) || 120;
  let beatDen = 4;
  if (Array.isArray(parsed.metaText?.tempo?.duration) && parsed.metaText.tempo.duration.length) {
    const unit = parsed.metaText.tempo.duration[0];
    if (Number.isFinite(unit) && unit > 0) beatDen = 1 / unit;
  }

  const secondsPerWhole = secondsPerUnitOverride > 0
    ? () => secondsPerUnitOverride
    : () => (60 / currentBpm) * beatDen;
  let time = 0;
  let measureNumber = 0;
  let measureHasStarted = false;
  let tupletMult = 1;
  let tupletRemaining = 0;

  for (const line of parsed.lines ?? []) {
    const voice = line.staff?.[0]?.voices?.[0];
    if (!voice) continue;
    for (const element of voice) {
      if (element.el_type === 'bar') {
        if (element.type === 'bar_invisible') continue;
        if (measureHasStarted) {
          measureNumber += 1;
          measureHasStarted = false;
        }
        continue;
      }
      if (element.el_type === 'note' && element.rest?.type !== 'spacer' && element.duration !== undefined && Number.isFinite(element.duration) && element.duration > 0) {
        if (element.startTriplet && element.tripletMultiplier !== undefined) {
          tupletMult = element.tripletMultiplier;
          tupletRemaining = element.tripletR ?? element.startTriplet;
        }
        const effectiveDuration = element.duration * (tupletRemaining > 0 ? tupletMult : 1);
        if (tupletRemaining > 0) tupletRemaining -= 1;
        if (!measureHasStarted) {
          events.push({
            type: 'event',
            time,
            milliseconds: time * 1000,
            measureNumber,
            measureStart: true,
            startChar: element.startChar,
            startCharArray: element.startChar !== undefined ? [element.startChar] : undefined,
            elements: [],
            left: null,
            top: null,
            height: null,
            __placeholder: true,
          });
          measureHasStarted = true;
        }
        time += effectiveDuration * secondsPerWhole();
      }
    }
  }

  if (!events.length && barLength > 0 && totalDuration > 0) {
    events.push({
      type: 'event',
      time: 0,
      milliseconds: 0,
      measureNumber: 0,
      measureStart: true,
      elements: [],
      left: null,
      top: null,
      height: null,
      __placeholder: true,
    });
  }

  return events;
}

/**
 * Remaps local abcjs-mm<n> and abcjs-l<n> classes inside a freshly rendered
 * chunk container to canonical score-wide bar and system line indices.
 */
function remapChunkClasses(root: ParentNode, barOffset: number, lineOffset: number): void {
  if (barOffset === 0 && lineOffset === 0) return;
  const targets = root.querySelectorAll('[class*="abcjs-mm"], [class*="abcjs-l"]');
  for (const el of targets) {
    const classes = [...el.classList];
    let changed = false;
    const next = classes.map((cls) => {
      if (barOffset > 0) {
        const mm = cls.match(/^abcjs-mm(\d+)$/);
        if (mm) {
          changed = true;
          return `abcjs-mm${Number(mm[1]) + barOffset}`;
        }
      }
      if (lineOffset > 0) {
        const ln = cls.match(/^abcjs-l(\d+)$/);
        if (ln) {
          changed = true;
          return `abcjs-l${Number(ln[1]) + lineOffset}`;
        }
      }
      return cls;
    });
    if (changed) el.setAttribute('class', next.join(' '));
  }
}

/**
 * Mounts a progressive per-system-chunk engraved score inside `container`.
 * Parses the full score once so playback timeline, MIDI programs, tuplets,
 * and measureMapping stay intact, renders the first few chunks synchronously
 * for fast first paint, and lazily engraves remaining chunks via
 * IntersectionObserver (or on demand when seeking / clicking measures).
 */
export function mountProgressiveScore(
  container: HTMLElement,
  source: string,
  {
    viewport = null,
    renderOptions = {},
    engravingOptions = {},
    chordsOff = true,
    systemsPerChunk = DEFAULT_SYSTEMS_PER_CHUNK,
    initialChunks = DEFAULT_INITIAL_CHUNKS,
    minSystemsForProgressive = DEFAULT_MIN_SYSTEMS,
    minChars = DEFAULT_MIN_CHARS,
    rootMargin = DEFAULT_ROOT_MARGIN,
    onChunkRendered = null,
  }: MountProgressiveScoreOptions = {},
): ProgressiveScoreController | null {
  const split = splitAbcIntoSystemChunks(source, {
    systemsPerChunk,
    minSystemsForProgressive,
    minChars,
  });
  if (!split) return null;

  // Parse audio/timing with Z<n> expanded, inline [Q:...] and hairpins stripped,
  // source %%MIDI programs restored, and tuplets pre-resolved so synthesis and
  // measure boundaries match configureAudioPlayback + disableInlineTempoTiming.
  const preparedFull = prepareAbcForAudio(source, { engraving: true });
  const [fullTune] = parseCompatibleAbc(preparedFull);
  if (!fullTune) return null;
  restoreSourcePrograms([fullTune], preparedFull);
  resolveAudioTuplets([fullTune]);

  const rawTimeline = buildAudioTimeline(fullTune, { chordsOff });
  if (!rawTimeline.notes.length || !Number.isFinite(rawTimeline.duration) || rawTimeline.duration <= 0) {
    return null;
  }

  let measureMapping: ReturnType<typeof computeScoreMeasureMapping> | undefined;
  try {
    measureMapping = computeScoreMeasureMapping(fullTune);
  } catch {
    measureMapping = undefined;
  }

  const barLength = typeof fullTune.getBarLength === 'function' ? fullTune.getBarLength() : 1;
  const msPerMeasure = typeof fullTune.millisecondsPerMeasure === 'function'
    ? fullTune.millisecondsPerMeasure(rawTimeline.audio?.tempo)
    : 0;
  const secondsPerUnit = barLength > 0 && msPerMeasure > 0 ? (msPerMeasure / 1000) / barLength : 0;
  const measureEvents = buildMeasureTimingEvents(fullTune, rawTimeline.duration, 120, secondsPerUnit);
  const measureStartTime = new Map<number, number>();
  for (const ev of measureEvents) {
    if (!measureStartTime.has(ev.measureNumber)) {
      measureStartTime.set(ev.measureNumber, ev.time);
    }
  }

  const timeline: ProgressiveScoreTimeline = {
    ...rawTimeline,
    events: measureEvents,
    measures: measureEvents,
    lastMeasure: Math.max(
      split.totalMeasures,
      measureEvents.reduce((last, ev) => Math.max(last, (ev.measureNumber ?? 0) + 1), 1),
    ),
    measureMapping,
    __progressive: true,
  };

  container.replaceChildren();
  const fragment = document.createDocumentFragment();
  const chunkStates: ProgressiveChunkState[] = split.chunks.map((chunk) => {
    const el = document.createElement('div');
    el.className = 'score-system-chunk score-system-placeholder';
    el.dataset.chunk = String(chunk.index);
    el.dataset.barOffset = String(chunk.barOffset);
    el.dataset.barEnd = String(chunk.barEnd);
    const estHeight = chunk.lineCount * DEFAULT_SYSTEM_HEIGHT_PX;
    el.style.minHeight = `${estHeight}px`;
    el.style.containIntrinsicSize = `auto ${estHeight}px`;
    fragment.appendChild(el);
    return {
      ...chunk,
      el,
      rendered: false,
      tune: null,
      events: [],
      startTime: measureStartTime.get(chunk.barOffset) ?? 0,
      endTime: measureStartTime.get(chunk.barEnd) ?? rawTimeline.duration,
    };
  });
  container.appendChild(fragment);

  let renderedCount = 0;
  let measuredSystemHeight: number | null = null;
  let observer: IntersectionObserver | null = null;
  let destroyed = false;

  function updateEstimatedHeights(): void {
    if (measuredSystemHeight === null || !Number.isFinite(measuredSystemHeight) || measuredSystemHeight <= 0) return;
    for (const st of chunkStates) {
      if (st.rendered) continue;
      const est = Math.round(st.lineCount * measuredSystemHeight);
      st.el.style.minHeight = `${est}px`;
      st.el.style.containIntrinsicSize = `auto ${est}px`;
    }
  }

  function mergeChunkEvents(st: ProgressiveChunkState, chunkTune: abcjs.TuneObject): ProgressiveTimingEvent[] {
    let rawChunkEvents: abcjs.NoteTimingEvent[] = [];
    try {
      const result = chunkTune.setTiming?.() as abcjs.NoteTimingEvent[] | undefined;
      rawChunkEvents = (result ?? []).filter((ev) => ev.type === 'event');
    } catch {
      rawChunkEvents = [];
    }
    if (!rawChunkEvents.length) return [];

    // Align chunk-relative event times to the full score's header tempo and
    // measure start times without stretching the chunk to rawLastMs.
    const chunkBarLength = typeof chunkTune.getBarLength === 'function' ? chunkTune.getBarLength() : 0;
    const chunkMsPerMeasure = typeof chunkTune.millisecondsPerMeasure === 'function'
      ? chunkTune.millisecondsPerMeasure()
      : 0;
    const chunkSecondsPerUnit = chunkBarLength > 0 && chunkMsPerMeasure > 0
      ? (chunkMsPerMeasure / 1000) / chunkBarLength
      : 0;
    const tempoRatio = secondsPerUnit > 0 && chunkSecondsPerUnit > 0
      ? secondsPerUnit / chunkSecondsPerUnit
      : 1;
    const measureRawStartMs = new Map<number, number>();
    for (const ev of rawChunkEvents) {
      const shiftedMeasure = (ev.measureNumber ?? 0) + st.barOffset;
      if (ev.measureStart && !measureRawStartMs.has(shiftedMeasure)) {
        measureRawStartMs.set(shiftedMeasure, ev.milliseconds ?? 0);
      }
    }

    const mapped: ProgressiveTimingEvent[] = rawChunkEvents.map((ev) => {
      const shiftedMeasure = (ev.measureNumber ?? 0) + st.barOffset;
      const exactMeasureTime = measureStartTime.get(shiftedMeasure);
      const rawStartMs = measureRawStartMs.get(shiftedMeasure);
      const time = exactMeasureTime !== undefined && rawStartMs !== undefined
        ? exactMeasureTime + (Math.max(0, (ev.milliseconds ?? 0) - rawStartMs) * tempoRatio) / 1000
        : st.startTime + ((ev.milliseconds ?? 0) * tempoRatio) / 1000;
      return {
        ...ev,
        type: 'event',
        measureNumber: shiftedMeasure,
        time,
        milliseconds: time * 1000,
        __chunkIndex: st.index,
      };
    });

    st.events = mapped;
    // Replace placeholder events for this chunk's measure range with real SVG-backed events.
    const kept = timeline.events.filter(
      (ev) => ev.measureNumber < st.barOffset || ev.measureNumber >= st.barEnd,
    );
    const merged = kept.concat(mapped);
    merged.sort((a, b) => a.time - b.time || (a.measureNumber ?? 0) - (b.measureNumber ?? 0));
    timeline.events = merged;
    timeline.measures = merged.filter((ev, i) => ev.measureStart || i === 0);
    return mapped;
  }

  function renderChunk(index: number): boolean {
    if (destroyed) return false;
    const st = chunkStates[index];
    if (!st || st.rendered) return Boolean(st?.rendered);
    st.rendered = true;
    observer?.unobserve(st.el);

    const mount = document.createElement('div');
    st.el.replaceChildren(mount);
    st.el.classList.remove('score-system-placeholder');
    st.el.style.minHeight = '';

    let tunes: abcjs.TuneObject[];
    try {
      tunes = renderEngravedScore(mount, st.abc, renderOptions, engravingOptions);
    } catch {
      st.el.classList.add('score-system-error');
      return false;
    }
    const [chunkTune] = tunes;
    if (!chunkTune) return false;

    remapChunkClasses(mount, st.barOffset, st.startLine);
    if (st.suppressInitialMeter) {
      const firstSvg = mount.querySelector('svg');
      firstSvg?.querySelectorAll('.abcjs-time-signature').forEach((el) => {
        el.setAttribute('visibility', 'hidden');
        el.setAttribute('aria-hidden', 'true');
      });
    }
    st.tune = chunkTune;
    renderedCount += 1;

    if (measuredSystemHeight === null) {
      const rectHeight = st.el.getBoundingClientRect?.().height ?? 0;
      if (rectHeight > 40 && st.lineCount > 0) {
        measuredSystemHeight = rectHeight / st.lineCount;
        st.el.style.containIntrinsicSize = `auto ${Math.round(rectHeight)}px`;
        updateEstimatedHeights();
      }
    } else {
      const rectHeight = st.el.getBoundingClientRect?.().height ?? 0;
      if (rectHeight > 40) {
        st.el.style.containIntrinsicSize = `auto ${Math.round(rectHeight)}px`;
      }
    }

    const events = mergeChunkEvents(st, chunkTune);
    onChunkRendered?.(st, events);
    return true;
  }

  function findChunkForBar(barIndex: number): number {
    if (!Number.isInteger(barIndex) || barIndex < 0) return -1;
    let low = 0;
    let high = chunkStates.length - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      const st = chunkStates[mid];
      if (barIndex < st.barOffset) high = mid - 1;
      else if (barIndex >= st.barEnd) low = mid + 1;
      else return mid;
    }
    return -1;
  }

  function findChunkForTime(time: number): number {
    const t = Math.max(0, Number(time) || 0);
    let low = 0;
    let high = chunkStates.length - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      const st = chunkStates[mid];
      if (t < st.startTime) high = mid - 1;
      else if (t >= st.endTime && mid < chunkStates.length - 1) low = mid + 1;
      else return mid;
    }
    return chunkStates.length - 1;
  }

  // Synchronously render the initial visible chunks for fast first paint.
  const eagerCount = Math.min(chunkStates.length, Math.max(1, initialChunks));
  for (let i = 0; i < eagerCount; i += 1) {
    renderChunk(i);
  }

  // Lazily render remaining chunks as the user scrolls near them.
  if (typeof IntersectionObserver === 'function' && eagerCount < chunkStates.length) {
    observer = new IntersectionObserver(
      (entries) => {
        if (destroyed) return;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const idx = Number((entry.target as HTMLElement).dataset.chunk);
          if (Number.isInteger(idx)) renderChunk(idx);
        }
      },
      { root: viewport ?? null, rootMargin },
    );
    for (let i = eagerCount; i < chunkStates.length; i += 1) {
      observer.observe(chunkStates[i].el);
    }
  }

  return {
    timeline,
    chunks: chunkStates,
    totalSystems: split.totalSystems,
    totalMeasures: split.totalMeasures,
    rebuildTimeline({ chordsOff: nextChordsOff = true } = {}) {
      const rebuilt = buildAudioTimeline(fullTune, { chordsOff: nextChordsOff });
      return {
        ...rebuilt,
        events: measureEvents,
        measures: measureEvents,
        lastMeasure: timeline.lastMeasure,
        measureMapping: timeline.measureMapping,
        __progressive: true,
      };
    },
    get renderedCount() {
      return renderedCount;
    },
    ensureChunkRendered(index: number) {
      return renderChunk(index);
    },
    ensureBarRendered(barIndex: number) {
      const idx = findChunkForBar(barIndex);
      return idx >= 0 ? renderChunk(idx) : false;
    },
    ensureMeasureRendered(measure: number) {
      const mapping = timeline.measureMapping;
      const bars = mapping?.measureToBars?.get(measure);
      if (bars?.length) {
        let any = false;
        for (const bar of bars) any = this.ensureBarRendered(bar) || any;
        return any;
      }
      const offset = mapping?.firstMeasureNumber ?? split.firstMeasureNumber ?? 1;
      return this.ensureBarRendered(measure - offset);
    },
    ensureTimeRendered(time: number) {
      const idx = findChunkForTime(time);
      if (idx < 0) return false;
      const ok = renderChunk(idx);
      // Pre-warm the next chunk for seamless playback auto-scroll.
      if (idx + 1 < chunkStates.length && !chunkStates[idx + 1].rendered) {
        renderChunk(idx + 1);
      }
      return ok;
    },
    disconnect() {
      destroyed = true;
      observer?.disconnect();
      observer = null;
    },
  };
}
