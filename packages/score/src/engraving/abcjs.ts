import abcjs from 'abcjs';
import { normalizeTrailingGraceSpacers, normalizeWholeRestDurations, padVoicesAtBarlines, parseCompatibleAbc, prepareCompatibleAbc, restoreExtendedTuplets, type ParsedTuneLines } from './abcjs-compatibility.js';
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
export function prepareAbcForAudio(abc: string, options?: { engraving?: boolean }): string {
  return prepareAbc(abc, { engraving: options?.engraving ?? false, preserveInlineTempo: false }).prepared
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
export function resolveAudioTuplets(tunes: abcjs.TuneObject[]): void {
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

const MIN_ENGRAVING_DURATION = 1 / 128;
const SUB128TH_NOTE_TOKEN = /"(?:\\.|[^"\\])*"?|%[^\n]*|![^!\n]*!|\+[^+\n]*\+|\[[A-Za-z]:[^\]\n]*\]|\{[^}\n]*\}|(?<head>\[[^\]\n]+\]|[_^=]*[A-Ga-gzx][,']*)(?<num>\d*)(?<slashes>\/+)?(?<den>\d*)/g;
const TUPLET_MARKER_BEFORE = /\((?:2:2:1|\d(?::\d*){0,2})[ \t]*(?:[ \t()]+|"(?:\\.|[^"\\])*"|![^!\n]*!|\+[^+\n]*\+|\[[A-Za-z]:[^\]\n]*\]|\{[^}\n]*\})*$/;

interface TextEdit {
  start: number;
  end: number;
  text: string;
}

function gcdPositive(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function mayContainSub128thNote(notation: string): boolean {
  let minUnit = 1 / 8;
  for (const m of notation.matchAll(/(?:^[ \t]*|\[)L:[ \t]*(\d+)[ \t]*\/[ \t]*(\d+)/gm)) {
    const unit = Number(m[1]) / Number(m[2]);
    if (unit > 0 && unit < minUnit) minUnit = unit;
  }
  if (minUnit < MIN_ENGRAVING_DURATION - 1e-9) return true;
  for (const m of notation.matchAll(/(\/+)?(\d+)?/g)) {
    if (!m[1]) continue;
    const den = m[2] ? Number(m[2]) : 2 ** m[1].length;
    if (den > 0 && minUnit / den < MIN_ENGRAVING_DURATION - 1e-9) return true;
  }
  return false;
}

function scaleDurationSuffix(numStr: string, slashes: string | undefined, denStr: string, factor: number): string {
  const num = numStr ? Number(numStr) : 1;
  const den = slashes ? (denStr ? Number(denStr) : 2 ** slashes.length) : 1;
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den) || num <= 0 || den <= 0) {
    return `${numStr}${slashes ?? ''}${denStr}`;
  }
  const scaledNum = num * factor;
  const g = gcdPositive(scaledNum, den);
  const n = scaledNum / g;
  const d = den / g;
  if (d === 1) return n === 1 ? '' : String(n);
  if (n === 1) return d === 2 ? '/' : `/${d}`;
  return `${n}/${d}`;
}

function scaleNoteDurationsInFragment(fragment: string, factor: number): string {
  return fragment.replace(SUB128TH_NOTE_TOKEN, (token, ...args) => {
    const groups = args.at(-1) as { head?: string; num?: string; slashes?: string; den?: string } | undefined;
    if (!groups?.head) return token;
    if (groups.head.startsWith('[')) {
      const inner = groups.head.slice(1, -1);
      // If the chord has an outer duration (e.g. [CE]/64), scale only the outer suffix.
      if (groups.num || groups.slashes) {
        return `${groups.head}${scaleDurationSuffix(groups.num ?? '', groups.slashes, groups.den ?? '', factor)}`;
      }
      // Otherwise scale individual tones inside the chord (e.g. [C/64E/64]) if they carry slashes,
      // or append the factor to the closing bracket when no inner duration is present.
      const scaledInner = inner.replace(/([_^=]*[A-Ga-g][,']*)(\d*)(\/+)?(\d*)/g, (_m, p: string, n: string, s: string | undefined, d: string) => (
        p + scaleDurationSuffix(n, s, d, factor)
      ));
      return `[${scaledInner}]`;
    }
    return `${groups.head}${scaleDurationSuffix(groups.num ?? '', groups.slashes, groups.den ?? '', factor)}`;
  });
}

function applyTextEditsWithOffsets<T>(
  source: string,
  edits: TextEdit[],
  syntheticRests: Set<number>,
  tuplets: Map<number, T>,
): { text: string; syntheticRests: Set<number>; tuplets: Map<number, T> } {
  if (edits.length === 0) {
    return { text: source, syntheticRests, tuplets };
  }
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  const nonOverlapping: TextEdit[] = [];
  let cursor = 0;
  for (const edit of sorted) {
    if (edit.start < cursor || edit.end < edit.start) continue;
    nonOverlapping.push(edit);
    cursor = edit.end;
  }
  let text = '';
  let last = 0;
  for (const edit of nonOverlapping) {
    text += source.slice(last, edit.start) + edit.text;
    last = edit.end;
  }
  text += source.slice(last);

  const remap = (offset: number): number => {
    let delta = 0;
    for (const edit of nonOverlapping) {
      if (edit.end <= offset) {
        delta += edit.text.length - (edit.end - edit.start);
      } else if (edit.start <= offset) {
        return edit.start + delta;
      } else {
        break;
      }
    }
    return offset + delta;
  };

  const nextRests = new Set<number>();
  for (const offset of syntheticRests) nextRests.add(remap(offset));
  const nextTuplets = new Map<number, T>();
  for (const [offset, value] of tuplets) nextTuplets.set(remap(offset), value);
  return { text, syntheticRests: nextRests, tuplets: nextTuplets };
}

function computeSub128thEngravingEdits(
  notation: string,
  tunes: abcjs.TuneObject[],
  tuplets: ReadonlyMap<number, { written: number; played: number; count: number }>,
): { edits: TextEdit[]; tupletOverrides: Map<number, { written: number; played: number; count: number } | null>; nonTupletClamped: boolean } {
  const edits: TextEdit[] = [];
  const tupletOverrides = new Map<number, { written: number; played: number; count: number } | null>();
  let nonTupletClamped = false;

  const findTupletHeader = (startChar: number, endChar: number): { start: number; end: number; offset?: number; written: number; played: number; count: number } | null => {
    const windowStart = Math.max(0, startChar - 256);
    const prefix = notation.slice(windowStart, startChar);
    const match = prefix.match(TUPLET_MARKER_BEFORE);
    let absStart: number | undefined;
    if (match && match.index !== undefined) {
      absStart = windowStart + match.index;
    } else {
      const inner = notation.slice(startChar, endChar);
      const innerMatch = inner.match(/^(?:[ \t()]+|"(?:\\.|[^"\\])*"|![^!\n]*!|\+[^+\n]*\+|\[[A-Za-z]:[^\]\n]*\]|\{[^}\n]*\})*(\((?:2:2:1|\d(?::\d*){0,2}))/);
      if (innerMatch) absStart = startChar + innerMatch[0].length - innerMatch[1].length;
    }
    if (absStart === undefined) return null;
    const headMatch = notation.slice(absStart, endChar).match(/^\((?:2:2:1|\d(?::\d*){0,2})/);
    if (!headMatch) return null;
    const headText = headMatch[0];
    const extended = tuplets.get(absStart);
    if (extended) {
      const paddedLen = notation.slice(absStart, endChar).match(/^\(2:2:1 */)?.[0].length ?? headText.length;
      return { start: absStart, end: absStart + paddedLen, offset: absStart, ...extended };
    }
    const parts = headText.slice(1).split(':');
    const written = Number(parts[0]);
    if (!Number.isSafeInteger(written) || written < 2) return null;
    const played = parts[1] ? Number(parts[1]) : 0;
    const count = parts[2] ? Number(parts[2]) : written;
    if (!Number.isSafeInteger(count) || count < 1) return null;
    return { start: absStart, end: absStart + headText.length, written, played, count };
  };

  for (const tune of tunes) {
    for (const line of (tune as unknown as ParsedTuneLines).lines ?? []) {
      for (const staff of line.staff ?? []) {
        for (const voice of staff?.voices ?? []) {
          type VoiceEvent = NonNullable<typeof voice>[number];
          let group: {
            startEvent: VoiceEvent;
            events: VoiceEvent[];
            remaining: number;
            maxFactor: number;
          } | null = null;

          const flushGroup = () => {
            if (!group) return;
            if (group.maxFactor > 1) {
              const factor = group.maxFactor;
              const startChar = group.startEvent.startChar;
              const endChar = group.startEvent.endChar;
              const header = (startChar !== undefined && endChar !== undefined) ? findTupletHeader(startChar, endChar) : null;
              if (header) {
                const playedBase = header.played || Math.round((group.startEvent.tripletMultiplier ?? 1) * header.written);
                let newWritten = header.written;
                let newPlayed = playedBase;
                if (playedBase > 0 && playedBase % factor === 0) {
                  newPlayed = playedBase / factor;
                } else {
                  newWritten = header.written * factor;
                }
                if (newWritten >= 2 && newWritten <= 9 && newPlayed >= 1 && newPlayed <= 9 && header.count <= 9) {
                  edits.push({ start: header.start, end: header.end, text: `(${newWritten}:${newPlayed}:${header.count}` });
                  if (header.offset !== undefined) tupletOverrides.set(header.offset, null);
                } else if (header.offset !== undefined) {
                  tupletOverrides.set(header.offset, { written: newWritten, played: newPlayed, count: header.count });
                } else {
                  edits.push({ start: header.start, end: header.end, text: '(2:2:1' });
                  tupletOverrides.set(header.start, { written: newWritten, played: newPlayed, count: header.count });
                }
                for (const ev of group.events) {
                  if (ev.startChar !== undefined && ev.endChar !== undefined) {
                    const editStart = Math.max(ev.startChar, header.end);
                    const frag = notation.slice(editStart, ev.endChar);
                    const scaled = scaleNoteDurationsInFragment(frag, factor);
                    if (scaled !== frag) edits.push({ start: editStart, end: ev.endChar, text: scaled });
                  }
                }
              } else {
                nonTupletClamped = true;
                for (const ev of group.events) {
                  if (ev.startChar !== undefined && ev.endChar !== undefined && ev.duration && ev.duration < MIN_ENGRAVING_DURATION - 1e-9) {
                    const frag = notation.slice(ev.startChar, ev.endChar);
                    const scaled = scaleNoteDurationsInFragment(frag, factor);
                    if (scaled !== frag) edits.push({ start: ev.startChar, end: ev.endChar, text: scaled });
                  }
                }
              }
            }
            group = null;
          };

          for (const event of voice ?? []) {
            if (event.el_type !== 'note' || event.rest?.type === 'spacer') continue;
            if (event.startTriplet && event.tripletMultiplier !== undefined) {
              flushGroup();
              group = {
                startEvent: event,
                events: [],
                remaining: event.tripletR ?? event.startTriplet,
                maxFactor: 1,
              };
            }
            let factor = 1;
            if (event.duration && event.duration > 0 && event.duration < MIN_ENGRAVING_DURATION - 1e-9) {
              while (event.duration * factor < MIN_ENGRAVING_DURATION - 1e-9 && factor < 64) factor *= 2;
            }
            if (group) {
              group.events.push(event);
              if (factor > group.maxFactor) group.maxFactor = factor;
              group.remaining--;
              if (group.remaining <= 0) flushGroup();
            } else if (factor > 1 && event.startChar !== undefined && event.endChar !== undefined) {
              nonTupletClamped = true;
              const frag = notation.slice(event.startChar, event.endChar);
              const scaled = scaleNoteDurationsInFragment(frag, factor);
              if (scaled !== frag) edits.push({ start: event.startChar, end: event.endChar, text: scaled });
            }
          }
          flushGroup();
        }
      }
    }
  }

  return { edits, tupletOverrides, nonTupletClamped };
}

/**
 * abcjs has no notehead/flag glyph below 1/128th note (duration < 1/128 whole)
 * and crashes inside createBeam (`reading 'parent'`). Promote sub-128th notes
 * up to 1/128 for engraving only while scaling any enclosing tuplet multiplier
 * inversely so measure and timing totals stay identical.
 */
function clampSub128thEngravingDurations(tune: abcjs.TuneObject): void {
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
          if (event.duration && event.duration > 0 && event.duration < MIN_ENGRAVING_DURATION) {
            let factor = 1;
            while (event.duration * factor < MIN_ENGRAVING_DURATION - 1e-9 && factor < 64) factor *= 2;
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

/**
 * abcjs's drawGlissando logs "Glissando Element not set." and forgets to return
 * when !~(! and !~)! are unpaired on a rendered line (for example across a
 * barline that wrap breaks into a new system, or across a '$' break), then
 * crashes reading anchor*.heads[0]. Keep glissandos balanced within a single
 * measure and clear cross-bar or unpaired markers for engraving only.
 */
function stripCrossBarGlissandos(notation: string): string {
  if (!notation.includes('!~(') && !notation.includes('!~)')) return notation;
  const blankRanges: Array<[number, number]> = [];
  const tokenPattern = /%[^\n]*|"(?:\\.|[^"\\])*"|\||\$|\n|!~\(!|!~\)!/g;
  let openStarts: number[] = [];
  for (const m of notation.matchAll(tokenPattern)) {
    const tok = m[0];
    const idx = m.index ?? 0;
    if (tok === '!~(!') {
      openStarts.push(idx);
    } else if (tok === '!~)!') {
      if (openStarts.length > 0) openStarts.pop();
      else blankRanges.push([idx, idx + tok.length]);
    } else if (tok === '|' || tok === '$' || tok === '\n') {
      for (const s of openStarts) blankRanges.push([s, s + 4]);
      openStarts = [];
    }
  }
  for (const s of openStarts) blankRanges.push([s, s + 4]);
  if (blankRanges.length === 0) return notation;
  const chars = notation.split('');
  for (const [s, e] of blankRanges) {
    for (let i = s; i < e; i++) chars[i] = ' ';
  }
  return chars.join('');
}

function splitOversizedTupletRests(
  notation: string,
  tunes: abcjs.TuneObject[],
  tuplets: ReadonlyMap<number, { written: number; played: number; count: number }>,
  syntheticRests: Set<number>,
): { edits: TextEdit[]; tupletOverrides: Map<number, { written: number; played: number; count: number } | null> } {
  const edits: TextEdit[] = [];
  const tupletOverrides = new Map<number, { written: number; played: number; count: number } | null>();
  const defaultLengthMatch = notation.match(/^[ \t]*L:[ \t]*(\d+)[ \t]*\/[ \t]*(\d+)/m);
  const unit = defaultLengthMatch ? Number(defaultLengthMatch[1]) / Number(defaultLengthMatch[2]) : 1 / 8;
  const maxUnits = Math.max(1, Math.round(1 / unit));

  for (const tune of tunes) {
    for (const line of (tune as unknown as ParsedTuneLines).lines ?? []) {
      for (const staff of line.staff ?? []) {
        for (const voice of staff?.voices ?? []) {
          let activeTuplet: { startChar: number; extra: number } | null = null;
          let remaining = 0;
          for (const event of voice ?? []) {
            if (event.el_type !== 'note' || event.rest?.type === 'spacer') continue;
            if (event.startTriplet && event.tripletMultiplier !== undefined && event.startChar !== undefined) {
              activeTuplet = { startChar: event.startChar, extra: 0 };
              remaining = event.tripletR ?? event.startTriplet;
            }
            if (activeTuplet && event.rest && event.duration && event.duration > 1 + 1e-6 && event.startChar !== undefined && event.endChar !== undefined) {
              const frag = notation.slice(event.startChar, event.endChar);
              const m = frag.match(/([zx])(\d+)(?![0-9/])/);
              if (m) {
                const total = Number(m[2]);
                const restChar = event.rest?.type === 'invisible' ? 'z' : m[1];
                if (Number.isSafeInteger(total) && total > maxUnits) {
                  const pieces: string[] = [];
                  let rem = total;
                  while (rem > 0) {
                    const chunk = Math.min(rem, maxUnits);
                    pieces.push(chunk === 1 ? restChar : `${restChar}${chunk}`);
                    rem -= chunk;
                  }
                  const replaced = frag.slice(0, m.index) + pieces.join('') + frag.slice((m.index ?? 0) + m[0].length);
                  edits.push({ start: event.startChar, end: event.endChar, text: replaced });
                  if (event.rest?.type === 'invisible') {
                    // Mark every emitted chunk position (before remap, startChar..endChar covers the original span).
                    syntheticRests.add(event.startChar + (m.index ?? 0));
                  }
                  activeTuplet.extra += pieces.length - 1;
                }
              }
            }
            if (remaining > 0) {
              remaining--;
              if (remaining === 0) {
                if (activeTuplet && activeTuplet.extra > 0) {
                  const winStart = Math.max(0, activeTuplet.startChar - 256);
                  const prefix = notation.slice(winStart, activeTuplet.startChar);
                  const tm = prefix.match(TUPLET_MARKER_BEFORE);
                  const absStart = tm && tm.index !== undefined ? winStart + tm.index : undefined;
                  if (absStart !== undefined) {
                    const ext = tuplets.get(absStart);
                    if (ext) {
                      tupletOverrides.set(absStart, { ...ext, count: ext.count + activeTuplet.extra });
                    }
                  }
                }
                activeTuplet = null;
              }
            }
          }
        }
      }
    }
  }
  return { edits, tupletOverrides };
}

export function renderEngravedScore(
  target: HTMLElement,
  source: string,
  options?: abcjs.AbcVisualParams,
  preparation?: EngravingPreparationOptions,
): abcjs.TuneObject[] {
  const { prepared, syntheticRests: initialSyntheticRests } = prepareAbc(source, { ...preparation, engraving: true });
  // Provide anchors and clamp sub-128th durations before abcjs measures
  // candidate line wraps, which happens before its afterParsing hook.
  // Work in abcjs's LF-normalized coordinates.
  const { notation: compatNotation, tuplets } = prepareCompatibleAbc(prepared);
  const notation = stripCrossBarGlissandos(compatNotation);
  const needsRestPass = /[xz]/.test(notation) && /\(\d/.test(notation);
  const needsDurationPass = mayContainSub128thNote(notation);
  let workNotation = notation;
  let workingTuplets = new Map(tuplets);
  let workingRests = new Set(initialSyntheticRests);
  let nonTupletClamped = false;

  if (needsRestPass) {
    const restEdits: TextEdit[] = [];
    const preParsed = abcjs.parseOnly(workNotation);
    for (const tune of preParsed) {
      restoreExtendedTuplets(tune, workingTuplets, workNotation);
      const active = new Set<string>();
      for (const line of (tune as unknown as ParsedTuneLines).lines ?? []) {
        for (const [staffIndex, staff] of (line.staff ?? []).entries()) {
          for (const [voiceIndex, voice] of (staff?.voices ?? []).entries()) {
            const key = `${staffIndex}:${voiceIndex}`;
            for (const event of voice ?? []) {
              if (event.startTriplet) active.add(key);
              if (active.has(key) && event.rest?.type === 'invisible' && !(event.duration && event.duration > 1 + 1e-6) && event.startChar !== undefined && event.endChar !== undefined) {
                const fragment = workNotation.slice(event.startChar, event.endChar);
                const tokens = fragment.matchAll(/"(?:\\.|[^"\\])*"?|%[^\n]*|![^!\n]*!|\+[^+\n]*\+|\[[A-Za-z]:[^\]\n]*\]|\{[^}\n]*\}|(x)/g);
                for (const match of tokens) {
                  if (!match[1]) continue;
                  const offset = event.startChar + match.index;
                  restEdits.push({ start: offset, end: offset + 1, text: 'z' });
                  workingRests.add(offset);
                  break;
                }
              }
              if (event.endTriplet) active.delete(key);
            }
          }
        }
      }
    }
    const oversized = splitOversizedTupletRests(workNotation, preParsed, workingTuplets, workingRests);
    restEdits.push(...oversized.edits);
    for (const [offset, override] of oversized.tupletOverrides) {
      if (override === null) workingTuplets.delete(offset);
      else workingTuplets.set(offset, override);
    }
    const restApplied = applyTextEditsWithOffsets(workNotation, restEdits, workingRests, workingTuplets);
    workNotation = restApplied.text;
    workingRests = restApplied.syntheticRests;
    workingTuplets = restApplied.tuplets;
  }

  // Run sub-128th scaling after rest edits so 'x' -> 'z' and '/64' -> '/32' never overlap.
  if (needsDurationPass) {
    const preParsed = abcjs.parseOnly(workNotation);
    for (const tune of preParsed) {
      restoreExtendedTuplets(tune, workingTuplets, workNotation);
    }
    const sub = computeSub128thEngravingEdits(workNotation, preParsed, workingTuplets);
    nonTupletClamped = sub.nonTupletClamped;
    for (const [offset, override] of sub.tupletOverrides) {
      if (override === null) workingTuplets.delete(offset);
      else workingTuplets.set(offset, override);
    }
    const subApplied = applyTextEditsWithOffsets(workNotation, sub.edits, workingRests, workingTuplets);
    workNotation = subApplied.text;
    workingRests = subApplied.syntheticRests;
    workingTuplets = subApplied.tuplets;
  }

  const renderSource = workNotation;
  const renderRests = workingRests;
  const renderTuplets = workingTuplets;

  const renderOptions: abcjs.AbcVisualParams = {
    ...options,
    afterParsing(tune, tuneNumber, abcString) {
      restoreExtendedTuplets(tune, renderTuplets, renderSource);
      normalizeTrailingGraceSpacers(tune);
      normalizeWholeRestDurations(tune, renderSource);
      clampSub128thEngravingDurations(tune);
      padVoicesAtBarlines(tune);
      options?.afterParsing?.(tune, tuneNumber, abcString);
      return tune;
    },
  };
  let tunes: abcjs.TuneObject[];
  try {
    tunes = abcjs.renderAbc(target, renderSource, renderOptions);
  } catch (error) {
    // abcjs's wrap layout can leave an undefined voice slot in createABCVoice on
    // certain multi-voice lyric scores. Retry once without wrap so valid scores
    // still engrave cleanly instead of failing.
    const message = typeof (error as { message?: unknown } | null)?.message === 'string'
      ? (error as { message: string }).message
      : String(error);
    if (options?.wrap && /reading 'length'/.test(message)) {
      target.replaceChildren?.();
      const { wrap: _wrap, ...noWrapOptions } = renderOptions;
      tunes = abcjs.renderAbc(target, renderSource, noWrapOptions);
    } else {
      throw error;
    }
  }
  hideRestGlyphs(tunes, renderRests);
  tunes.forEach(alignBarlines);
  if (preparation?.preserveInlineTempo) {
    // Keep inline [Q:...] marks visible in SVG while keeping synthesis and
    // cursor timing synchronized on the header tempo across all voices.
    configureAudioPlayback(source, tunes);
    tunes.forEach(disableInlineTempoTiming);
  } else if (nonTupletClamped) {
    configureAudioPlayback(source, tunes);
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
