import abcjs from 'abcjs';
import { normalizeTrailingGraceSpacers, normalizeWholeRestDurations, parseCompatibleAbc, prepareCompatibleAbc, restoreExtendedTuplets, type ParsedTuneLines } from './abcjs-compatibility.js';
import { installOrnamentPlayback } from './ornaments.js';
import { restoreSourcePrograms } from './programs.js';
import { alignBarlines } from './staff-alignment.js';

const ABC_MUSIC_TOKEN = /"(?:\\.|[^"\\])*"?|%.*|![^!]*!|\+[^+]*\+|\[([A-Za-z]:[^\]]*)\]|(\(\d(?::\d*){0,2}[ \t]*)x|\b([ZX])(\d+)\b|([_^=]*[A-Ga-g][,']*)10(?=[^0-9]|$)|x(\d+)\/(\d+)\b/g;
const HAIRPIN_DECORATION_PATTERN = /![<>][()]!/g;

function isRepresentableAbcMultiplier(numerator: number): boolean {
  if (!Number.isSafeInteger(numerator) || numerator <= 0) return true;
  // abcjs accepts powers of 2 and dotted powers of 2 (e.g. 1, 2, 3, 4, 6, 7, 8, 12, 14, 15).
  let n = numerator;
  while ((n & 1) === 0) n >>= 1;
  return (n & (n + 1)) === 0;
}

function decomposeSpacerFraction(numerator: number, denominator: number): string | undefined {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || numerator <= 0 || denominator <= 0) return undefined;
  if ((denominator & (denominator - 1)) !== 0 || isRepresentableAbcMultiplier(numerator)) return undefined;
  // Exact binary sum of power-of-2 spacer rests from largest to smallest.
  const parts: string[] = [];
  let rem = numerator;
  for (let bit = 1 << Math.floor(Math.log2(rem)); bit >= 1; bit >>= 1) {
    if ((rem & bit) === 0) continue;
    rem -= bit;
    const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
    const g = gcd(bit, denominator);
    const n = bit / g;
    const d = denominator / g;
    if (d === 1) parts.push(n === 1 ? 'x' : `x${n}`);
    else if (n === 1) parts.push(d === 2 ? 'x/' : `x/${d}`);
    else parts.push(`x${n}/${d}`);
  }
  return parts.join('');
}

export interface PreparedAbcWithMap {
  prepared: string;
  toOriginalOffset: (offset: number) => number;
}

export const DEFAULT_SCORE_ENGRAVING_OPTIONS: Readonly<Pick<abcjs.AbcVisualParams, 'scale' | 'staffwidth' | 'wrap'>> = Object.freeze({
  scale: 1,
  staffwidth: 740,
  wrap: Object.freeze({
    minSpacing: 1.5,
    maxSpacing: 3,
    preferredMeasuresPerLine: 4,
  }),
});

export interface EngravingPreparationOptions {
  /** Preserve the authored tempo changes when the host plays the engraved tune. */
  preserveInlineTempo?: boolean;
}

function prepareAbc(abc: string, { engraving = false, preserveInlineTempo = false } = {}) {
  const parts = abc.split(/(\r\n?|\n)/);
  const insertedIndices: number[] = [];
  const syntheticRests = new Set<number>();
  let currentOffset = 0;
  let parsedOffset = 0;
  let expandedBars = 0;
  let inText = false;

  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i];
    const blank = /^\s*$/.test(line) && !(i === parts.length - 1 && line === '');
    if (/^[ \t]*%%begintext\b/i.test(line)) inText = true;
    if (!inText && blank) {
      if (line.length === 0) insertedIndices.push(currentOffset);
      parts[i] = '%' + line.slice(1);
    } else if (!inText && !/^[ \t]*[A-Za-z]:/.test(line)) {
      let shift = 0;
      parts[i] = line.replace(ABC_MUSIC_TOKEN, (token, field, tuplet, rest, count, longNote, spacerNum, spacerDen, index: number) => {
        let replacement = token;
        if (field && (/^I:staff\s+[+-]?\d+$/i.test(field) || (!preserveInlineTempo && /^Q:/i.test(field)))) {
          replacement = ' '.repeat(token.length);
        } else if (tuplet) {
          syntheticRests.add(parsedOffset + index + shift + tuplet.length);
          replacement = tuplet + 'z';
        } else if (engraving && rest) {
          const length = Number(count);
          expandedBars += length;
          if (!Number.isSafeInteger(length) || expandedBars > 10_000) {
            throw new Error('This score expands to too many measures to display (limit: 10,000 rest bars). The original source is unchanged.');
          }
          if (length > 1) replacement = Array(length).fill(rest).join('|');
        } else if (engraving && longNote) {
          replacement = `${longNote}8-${longNote}2`;
        } else if (engraving && spacerNum && spacerDen) {
          replacement = decomposeSpacerFraction(Number(spacerNum), Number(spacerDen)) ?? token;
        }
        shift += replacement.length - token.length;
        return replacement;
      });
    }
    if (/^[ \t]*%%endtext\b/i.test(line)) inText = false;
    currentOffset += parts[i].length + (parts[i + 1]?.length ?? 0);
    // abcjs counts CRLF and CR as one character in its parsed source ranges.
    parsedOffset += parts[i].length + (i + 1 < parts.length ? 1 : 0);
  }

  return { prepared: parts.join(''), insertedIndices, syntheticRests };
}

/** Rewrites unsupported playback tokens while preserving offsets into the original source. */
export function prepareAbcWithMap(abc: string): PreparedAbcWithMap {
  const { prepared, insertedIndices } = prepareAbc(abc);
  return {
    prepared,
    toOriginalOffset(offset: number) {
      if (insertedIndices.length === 0) return offset;
      let shift = 0;
      for (const index of insertedIndices) {
        if (index >= offset) break;
        shift++;
      }
      return Math.max(0, offset - shift);
    },
  };
}

export function prepareAbcForPlayback(abc: string): string {
  return prepareAbc(abc).prepared;
}

/**
 * Removes hairpins only from synthesis.
 *
 * abcjs applies a fixed crescendo/diminuendo delta to each beat-accent volume.
 * A short diminuendo can therefore make weaker notes negative; the flattener
 * clamps those notes to volume zero and leaves later notes silent. Explicit
 * dynamics such as `!pp!` remain intact, and replacing only the hairpin tokens
 * with whitespace leaves notes, durations, and source offsets unchanged.
 */
export function prepareAbcForAudio(abc: string): string {
  return prepareAbcForPlayback(abc)
    .replace(HAIRPIN_DECORATION_PATTERN, (decoration) => ' '.repeat(decoration.length));
}

/**
 * Produces ABC specifically prepared for visual SVG score engraving.
 *
 * 1. Expands multi-measure rests (Z<count> / X<count>) into individual bar-delimited
 *    rests (Z|Z|...) so that abcjs's layout engine maintains strict vertical alignment
 *    across polyphonic staves when systems wrap, and so that generated DOM classes
 *    (.abcjs-mm<index>) match canonical measure numbers.
 *
 * 2. Rewrites unrepresentable odd note durations (e.g. 10 sixteenths / 5 eighths)
 *    into tied glyphs (A8-A2) for clean rendering without warning artifacts.
 */
export function prepareAbcForEngraving(abc: string, options?: EngravingPreparationOptions): string {
  return prepareAbc(abc, { ...options, engraving: true }).prepared;
}

type ParsedTupletElement = {
  el_type?: string;
  duration?: number;
  startChar?: number;
  endChar?: number;
  rest?: { type: string };
  startTriplet?: number;
  endTriplet?: boolean;
  tripletMultiplier?: number;
  tripletR?: number;
};

type ParsedAudioTune = abcjs.TuneObject & { lines?: { staff?: { voices?: ParsedTupletElement[][] }[] }[] };

/**
 * Pre-applies tuplet multipliers onto the exact note elements in each voice
 * (skipping non-note items such as inline clefs, keys, tempos, and bars) and
 * clears abcjs's tuplet markers.
 *
 * Works around three abcjs MIDI-sequencer bugs:
 * 1. Self-contained tuplets like `(3:2:1C,3/2)` never clear tripletMultiplier.
 * 2. When `startTriplet !== tripletR`, abcjs sums `voice[v + w].duration` over
 *    raw elements and produces `NaN` whenever `[K:...]`, `[Q:...]`, or similar
 *    non-note tokens sit inside the tuplet.
 * 3. Tuplets starting on an invisible rest (`(3x/ ...`) can collapse the final
 *    note's duration to `0`.
 */
function resolveAudioTuplets(tunes: abcjs.TuneObject[]): void {
  for (const tune of tunes as ParsedAudioTune[]) {
    for (const line of tune.lines ?? []) {
      for (const staff of line.staff ?? []) {
        for (const voice of staff.voices ?? []) {
          let remaining = 0;
          let multiplier = 1;
          for (const element of voice) {
            if (element.el_type !== 'note' || element.rest?.type === 'spacer') continue;
            if (element.startTriplet && element.tripletMultiplier !== undefined) {
              multiplier = element.tripletMultiplier;
              remaining = element.tripletR ?? element.startTriplet;
              delete element.startTriplet;
              delete element.tripletMultiplier;
              delete element.tripletR;
            }
            if (remaining > 0) {
              if (element.duration !== undefined) {
                element.duration = Math.round(element.duration * multiplier * 1_000_000) / 1_000_000;
              }
              delete element.endTriplet;
              remaining--;
            }
          }
        }
      }
    }
  }
}

const MAX_AUDIO_CACHE_SIZE = 50;
const audioTuneCache = new Map<string, abcjs.TuneObject[]>();

/**
 * Clears the in-memory ABC audio tune cache.
 */
export function clearAudioTuneCache(): void {
  audioTuneCache.clear();
}

export function bindAudioSynthesis(
  targetTune: abcjs.TuneObject,
  audioSourceTune: abcjs.TuneObject,
): boolean {
  if (typeof audioSourceTune?.setUpAudio !== 'function') return false;
  try {
    targetTune.setUpAudio = audioSourceTune.setUpAudio.bind(audioSourceTune);
    return true;
  } catch {
    return false;
  }
}

export function hideSvgNode(svgElement: SVGElement | null | undefined): void {
  if (!svgElement || typeof svgElement.setAttribute !== 'function') return;
  try {
    svgElement.setAttribute('visibility', 'hidden');
    svgElement.setAttribute('aria-hidden', 'true');
    svgElement.setAttribute('pointer-events', 'none');
  } catch {
    // Ignore DOM detachment errors
  }
}

function disableInlineTempoTiming(tune: abcjs.TuneObject): void {
  const target = tune as unknown as {
    setTiming?: (bpm?: number, measuresOfDelay?: number) => abcjs.NoteTimingEvent[];
    engraver?: { staffgroups?: Array<{ voices?: Array<{ children?: Array<{ type?: string }> }> }> };
  };
  if (typeof target.setTiming !== 'function') return;
  const originalSetTiming = target.setTiming.bind(tune);
  target.setTiming = (bpm?: number, measuresOfDelay?: number) => {
    const saved: Array<{ children: Array<{ type?: string }>; index: number; type?: string }> = [];
    for (const group of target.engraver?.staffgroups ?? []) {
      for (const voice of group.voices ?? []) {
        const children = voice.children ?? [];
        for (let i = 0; i < children.length; i++) {
          if (children[i]?.type === 'tempo') {
            saved.push({ children, index: i, type: children[i].type });
            children[i].type = 'tempo-engraved';
          }
        }
      }
    }
    try {
      return originalSetTiming(bpm, measuresOfDelay);
    } finally {
      for (const item of saved) item.children[item.index].type = item.type;
    }
  };
}

/**
 * Keeps the engraved tune as the source of cursor and timing events while
 * supplying it with an equivalent, hairpin-safe synthesis event stream.
 */
export function configureAudioPlayback(
  originalAbc: string,
  tunes: abcjs.TuneObject[] | null | undefined,
): void {
  if (!originalAbc || !tunes?.length) return;
  if (typeof abcjs.parseOnly !== 'function') return;

  let audioTunes = audioTuneCache.get(originalAbc);
  if (!audioTunes) {
    audioTunes = parseCompatibleAbc(prepareAbcForAudio(originalAbc));
    restoreSourcePrograms(audioTunes, originalAbc);
    resolveAudioTuplets(audioTunes);

    if (audioTuneCache.size >= MAX_AUDIO_CACHE_SIZE) {
      const firstKey = audioTuneCache.keys().next().value;
      if (firstKey !== undefined) {
        audioTuneCache.delete(firstKey);
      }
    }
    audioTuneCache.set(originalAbc, audioTunes);
  }

  for (const [index, tune] of tunes.entries()) {
    const audioTune = audioTunes[index];
    if (audioTune) {
      bindAudioSynthesis(tune, audioTune);
    }
  }
}

/** Prepare a visual tune for the shared transport, whether its score is
 * visible or rendered into a detached element. Presentation-only render
 * options stay with the caller; timing and audio preparation cannot diverge. */
export function renderPlaybackScore(
  target: HTMLElement,
  source: string,
  options?: abcjs.AbcVisualParams,
): abcjs.TuneObject[] {
  try {
    const tunes = renderEngravedScore(target, source, options);
    configureAudioPlayback(source, tunes);
    tunes.forEach((tune) => tune.setTiming?.(tune.getBpm?.()));
    return tunes;
  } catch (error) {
    // abcjs can leave partial SVG behind when engraving or timing fails.
    target.replaceChildren();
    throw error;
  }
}

/**
 * abcjs has no notehead/flag glyph below 1/128th note (duration < 1/128 whole)
 * and crashes inside createBeam (`reading 'parent'`). Promote sub-128th notes
 * up to 1/128 for engraving only while scaling any enclosing tuplet multiplier
 * inversely so measure and timing totals stay identical.
 */
function clampSub128thEngravingDurations(tune: abcjs.TuneObject): void {
  const minDur = 1 / 128;
  for (const line of (tune as unknown as ParsedTuneLines).lines ?? []) {
    for (const staff of line.staff ?? []) {
      for (const voice of staff?.voices ?? []) {
        let tupletStart: { startTriplet?: number; tripletMultiplier?: number; tripletR?: number } | null = null;
        let remaining = 0;
        let scaled = false;
        for (const event of voice ?? []) {
          if (event.el_type !== 'note' || event.rest?.type === 'spacer') continue;
          if (event.startTriplet && event.tripletMultiplier !== undefined) {
            tupletStart = event;
            remaining = event.tripletR ?? event.startTriplet;
            scaled = false;
          }
          if (event.duration && event.duration > 0 && event.duration < minDur) {
            let factor = 1;
            while (event.duration * factor < minDur - 1e-9 && factor < 16) factor *= 2;
            event.duration *= factor;
            if (tupletStart && !scaled && tupletStart.tripletMultiplier !== undefined) {
              tupletStart.tripletMultiplier /= factor;
              scaled = true;
            }
          }
          if (remaining > 0) {
            remaining--;
            if (remaining === 0) tupletStart = null;
          }
        }
      }
    }
  }
}

export function renderEngravedScore(
  target: HTMLElement,
  source: string,
  options?: abcjs.AbcVisualParams,
  preparation?: EngravingPreparationOptions,
): abcjs.TuneObject[] {
  const { prepared, syntheticRests } = prepareAbc(source, { ...preparation, engraving: true });
  // Provide anchors before abcjs measures candidate line wraps, which happens
  // before its afterParsing hook. Work in abcjs's LF-normalized coordinates.
  const { notation, tuplets } = prepareCompatibleAbc(prepared);
  const glyphs = notation.split('');
  if (notation.includes('x') && /\(\d/.test(notation)) {
    const tunes = abcjs.parseOnly(notation);
    for (const tune of tunes) {
      restoreExtendedTuplets(tune, tuplets, notation);
      const active = new Set<string>();
      for (const line of (tune as unknown as ParsedTuneLines).lines ?? []) {
        for (const [staffIndex, staff] of (line.staff ?? []).entries()) {
          for (const [voiceIndex, voice] of (staff?.voices ?? []).entries()) {
            const key = `${staffIndex}:${voiceIndex}`;
            for (const event of voice ?? []) {
              if (event.startTriplet) active.add(key);
              if (active.has(key) && event.rest?.type === 'invisible' && event.startChar !== undefined && event.endChar !== undefined) {
                const fragment = notation.slice(event.startChar, event.endChar);
                const tokens = fragment.matchAll(/"(?:\\.|[^"\\])*"?|%[^\n]*|![^!\n]*!|\+[^+\n]*\+|\[[A-Za-z]:[^\]\n]*\]|\{[^}\n]*\}|(x)/g);
                for (const match of tokens) {
                  if (!match[1]) continue;
                  const offset = event.startChar + match.index;
                  glyphs[offset] = 'z';
                  syntheticRests.add(offset);
                  break;
                }
              }
              if (event.endTriplet) active.delete(key);
            }
          }
        }
      }
    }
  }
  const renderOptions: abcjs.AbcVisualParams = {
    ...options,
    afterParsing(tune, tuneNumber, abcString) {
      restoreExtendedTuplets(tune, tuplets, notation);
      normalizeTrailingGraceSpacers(tune);
      normalizeWholeRestDurations(tune, notation);
      clampSub128thEngravingDurations(tune);
      options?.afterParsing?.(tune, tuneNumber, abcString);
      return tune;
    },
  };
  const renderSource = glyphs.join('');
  const tunes = abcjs.renderAbc(target, renderSource, renderOptions);
  hideRestGlyphs(tunes, syntheticRests);
  tunes.forEach(alignBarlines);
  if (preparation?.preserveInlineTempo) {
    // Keep inline [Q:...] marks visible in SVG while keeping synthesis and
    // cursor timing synchronized on the header tempo across all voices.
    configureAudioPlayback(source, tunes);
    tunes.forEach(disableInlineTempoTiming);
  } else {
    tunes.forEach(installOrnamentPlayback);
  }
  return tunes;
}

type EngravedSelectable = {
  absEl?: {
    abcelem?: {
      startChar?: number;
      endChar?: number;
      rest?: unknown;
    };
  };
  svgEl?: SVGElement;
};

type TuneWithEngraver = abcjs.TuneObject & {
  engraver?: {
    selectables?: EngravedSelectable[];
  };
};

/**
 * Restores the visual intent of invisible rests promoted solely to work around
 * abcjs's triplet-anchor crash. The SVG group remains in layout so the tuplet
 * bracket keeps a valid anchor and all timing stays unchanged.
 */
export function hideSyntheticTupletRests(
  originalAbc: string,
  tunes: abcjs.TuneObject[] | null | undefined,
  options?: EngravingPreparationOptions & { engraving?: boolean },
): void {
  if (!originalAbc || !tunes?.length) return;
  const { syntheticRests } = prepareAbc(originalAbc, options);
  hideRestGlyphs(tunes, syntheticRests);
}

function hideRestGlyphs(tunes: abcjs.TuneObject[], syntheticRests: Set<number>): void {
  if (syntheticRests.size === 0) return;

  for (const tune of tunes as TuneWithEngraver[]) {
    for (const selectable of tune.engraver?.selectables ?? []) {
      const event = selectable.absEl?.abcelem;
      if (!event?.rest || event.startChar === undefined || event.endChar === undefined) continue;
      for (let index = event.startChar; index < event.endChar; index++) {
        if (!syntheticRests.has(index)) continue;
        hideSvgNode(selectable.svgEl);
        break;
      }
    }
  }
}

export interface InitAbcjsSynthOptions {
  sequenceCallback?: (tracks: import('../playback/synth.js').SynthSequenceNote[][]) => void;
  visualObj: abcjs.TuneObject;
  audioContext?: AudioContext | null;
  soundFontVolumeMultiplier?: number;
  chordsOff?: boolean;
  pan?: number[];
  soundFontUrl?: string;
}

/**
 * Initializes an abcjs CreateSynth instance with remote SoundFont, falling back
 * to the built-in synthesizer if network fetch fails.
 */
export async function initAbcjsSynth(
  createSynth: any,
  options: InitAbcjsSynthOptions,
): Promise<void> {
  const soundFontUrl = options.soundFontUrl ?? 'https://paulrosen.github.io/midi-js-soundfonts/abcjs/';
  const soundFontVolumeMultiplier = options.soundFontVolumeMultiplier ?? 0.8;

  const baseOptions: Record<string, unknown> = {
    soundFontVolumeMultiplier,
    chordsOff: options.chordsOff ?? true,
  };
  if (options.pan) {
    baseOptions.pan = options.pan;
  }
  if (options.sequenceCallback) baseOptions.sequenceCallback = options.sequenceCallback;

  const primaryInitOptions: Record<string, unknown> = {
    visualObj: options.visualObj,
    options: {
      ...baseOptions,
      soundFontUrl,
    },
  };
  if (options.audioContext) {
    primaryInitOptions.audioContext = options.audioContext;
  }

  const fallbackInitOptions: Record<string, unknown> = {
    visualObj: options.visualObj,
    options: {
      ...baseOptions,
    },
  };
  if (options.audioContext) {
    fallbackInitOptions.audioContext = options.audioContext;
  }

  try {
    await createSynth.init(primaryInitOptions);
  } catch (sfErr) {
    console.warn('SoundFont remote init failed, using built-in synth:', sfErr);
    await createSynth.init(fallbackInitOptions);
  }
}
