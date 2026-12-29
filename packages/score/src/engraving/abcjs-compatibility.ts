import abcjs from 'abcjs';
import { installOrnamentPlayback } from './ornaments.js';

const notationToken = /"(?:\\.|[^"\\])*"?|%[^\n]*|\{[^}\n]*\}|(?<pedals>(?:!ped(?:-up)?![ \t]*)*)(?<clef>\[K:(?:treble|bass|alto|tenor)(?:[ \t]+[^\]\n]*)?\])(?<bar>[ \t]*\|(?![\]|:\d]|\[(?:\d|"))\$?)?|![^!\n]*!|\+[^+\n]*\+|\[(?<chord>[_=^a-gA-Gxz0-9/',. \t-]+)\](?<chordDur>\d*\/+\d*|\d+)?|\((?<written>[1-9]\d*):(?<played>[1-9]\d*):(?<count>[1-9]\d*)/gi;
// abcjs only parses inline fields ([K:...], [Q:...], [M:...], [L:...]) before
// note-group prefixes; placing one after decorations, shortcut letters
// (H/L/M/O/P/S/T/u/v), annotations, grace notes, [I:...], or '(' turns ']'
// into a phantom bar_invisible.
const inlineFieldPrefixToken = /%[^\n]*|(?<prefixes>(?:"(?:\\.|[^"\\])*"|![^!\n]*!|\+[^+\n]*\+|\{[^}\n]*\}|\[I:[^\]\n]*\]|[HLMOPSTuvy]|\((?![1-9]))+)(?<gap>[ \t]*)(?<field>\[(?:[KkQqMmLl]):[^\]\n]*\])/g;
// abcjs treats an unescaped '%' inside quoted annotations/chords as a line
// comment (dropping the rest of the line, including barlines). Fullwidth '％'
// matches abcjs's own '\%' rendering while keeping source lengths identical.
const quotedPercentToken = /%[^\n]*|"(?:\\.|[^"\\])*"/g;
// abcjs does not support invisible grace rests ({x}, {/xx}, {/xxxx}, {xxxx});
// it drops the braces and emits phantom quarter-note rests that break alignment.
const invisibleGraceRestToken = /%[^\n]*|"(?:\\.|[^"\\])*"|\{\/?[xz][\/xz]*\}/g;
// Older MusicXML conversions emitted literal "undefined" for compound cautionary
// accidentals; abcjs parses those letters as phantom d/e/f notes.
const undefinedAccidentalToken = /%[^\n]*|"(?:\\.|[^"\\])*"|undefined(?=[A-Ga-g])/g;
// abcjs crashes in createBeam when a closing slur ')' appears inside grace braces.
const graceClosingSlurToken = /%[^\n]*|"(?:\\.|[^"\\])*"|\{([^}\n]*)\)\}/g;
const graceBraceScanToken = /%[^\n]*|"(?:\\.|[^"\\])*"|![^!\n]*!|\+[^+\n]*\+|\[[A-Za-z]:[^\]\n]*\]|\{|\}|\|/g;

function repairUnclosedGraceBraces(line: string): string {
  if (!line.includes('{') && !line.includes('}')) return line;
  const edits: Array<{ start: number; end: number; text: string }> = [];
  let openBrace: number | null = null;
  let lastContentEnd: number | null = null;

  for (const match of line.matchAll(graceBraceScanToken)) {
    const token = match[0];
    const index = match.index ?? 0;
    if (token === '{') {
      openBrace = index;
      lastContentEnd = null;
    } else if (token === '}') {
      if (openBrace !== null) {
        openBrace = null;
        lastContentEnd = null;
      } else {
        // Stray unmatched closing brace (e.g. from a grace group missing its
        // opening '{' or split across a barline/linebreak like '|$F}', '"_dim."ab}',
        // or '|(B}'). Re-open '{' immediately before the preceding bare grace notes
        // when present so they stay grace notes instead of adding phantom beats.
        const before = line.slice(0, index);
        const graceNotes = before.match(/((?:[_^=]*[A-Ga-g][,']*(?:\d*\/+\d*|\d+)?)+)$/);
        if (graceNotes) {
          const insertAt = index - graceNotes[1].length;
          edits.push({ start: insertAt, end: insertAt, text: '{' });
        } else {
          edits.push({ start: index, end: index + 1, text: ' ' });
        }
      }
    } else if (token === '|' && openBrace !== null) {
      // Find the end of the grace pitches inside openBrace..index (before any trailing ')'/decorations/spaces).
      const inner = line.slice(openBrace + 1, index);
      const stripped = inner.replace(/(?:[ \t)]|![^!\n]*!|\+[^+\n]*\+|\[[A-Za-z]:[^\]\n]*\]|"(?:\\.|[^"\\])*")*$/, '');
      const closeAt = openBrace + 1 + stripped.length;
      if (closeAt < index && stripped.trim().length > 0) {
        // Consume one trailing space before '|' if available so character lengths stay unchanged.
        const spaceBeforeBar = line[index - 1] === ' ' || line[index - 1] === '\t' ? index - 1 : -1;
        if (spaceBeforeBar >= closeAt) {
          edits.push({ start: closeAt, end: spaceBeforeBar + 1, text: '}' + line.slice(closeAt, spaceBeforeBar) });
        } else {
          edits.push({ start: closeAt, end: closeAt, text: '}' });
        }
      } else if (lastContentEnd === null) {
        edits.push({ start: openBrace, end: openBrace + 1, text: ' ' });
      }
      openBrace = null;
      lastContentEnd = null;
    } else if (openBrace !== null && !token.startsWith('%')) {
      lastContentEnd = index + token.length;
    }
  }

  if (openBrace !== null) {
    // Grace brace still unclosed at end of line (e.g. trailing '| %684' comment).
    const inner = line.slice(openBrace + 1);
    const stripped = inner.replace(/(?:%[^\n]*|[ \t)]|![^!\n]*!|\+[^+\n]*\+|\[[A-Za-z]:[^\]\n]*\]|"(?:\\.|[^"\\])*")*$/, '');
    const closeAt = openBrace + 1 + stripped.length;
    if (stripped.trim().length > 0) {
      edits.push({ start: closeAt, end: closeAt, text: '}' });
    }
  }

  if (edits.length === 0) return line;
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = line;
  for (const edit of edits) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

const INTER_TUPLET_PREFIX = /^\(2:2:1(?:[ \t()]+|"(?:\\.|[^"\\])*"|![^!\n]*!|\+[^+\n]*\+|\[[A-Za-z]:[^\]\n]*\]|\{[^}\n]*\})*$/;
export const TRAILING_GRACE_DURATION = 1e-4;

interface ExtendedTuplet { written: number; played: number; count: number }

interface ParsedMeter {
  type?: string;
  value?: { num?: string; den?: string }[];
}

interface ParsedEvent {
  el_type?: string;
  startChar?: number;
  endChar?: number;
  duration?: number;
  pitches?: unknown[];
  gracenotes?: unknown[];
  rest?: { type: string };
  noStem?: boolean;
  startTriplet?: number;
  endTriplet?: boolean;
  tripletMultiplier?: number;
  tripletR?: number;
  type?: string;
  value?: { num?: string; den?: string }[];
}

export interface ParsedTuneLines {
  lines?: { staff?: { meter?: ParsedMeter; voices?: ParsedEvent[][] }[] }[];
}

/** Normalize converter output without changing the length of any source range. */
export function prepareCompatibleAbc(abc: string) {
  const tuplets = new Map<number, ExtendedTuplet>();
  let inText = false;
  let outDelta = 0;
  const notation = abc.replace(/\r\n?/g, '\n').replace(/^[^\n]+/gm, (line, lineOffset: number) => {
    if (/^[ \t]*%%begintext\b/i.test(line)) inText = true;
    if (/^[ \t]*%%endtext\b/i.test(line)) inText = false;
    if (inText || /^[ \t]*[A-Za-z]:/.test(line)) return line;

    let normalized = (line.includes('%') && line.includes('"'))
      ? line.replace(quotedPercentToken, (token) => (
        token.startsWith('"')
          ? token.replace(/\\.|%/g, (ch) => (ch === '%' ? '\uFF05' : ch))
          : token
      ))
      : line;

    normalized = normalized.includes('{')
      ? normalized.replace(invisibleGraceRestToken, (token) => (token.startsWith('{') ? ' '.repeat(token.length) : token))
      : normalized;

    normalized = normalized.includes('undefined')
      ? normalized.replace(undefinedAccidentalToken, (token) => (token === 'undefined' ? ' '.repeat(token.length) : token))
      : normalized;

    normalized = normalized.includes(')}')
      ? normalized.replace(graceClosingSlurToken, (token, inner?: string) => (
        inner !== undefined ? `{${inner}})` : token
      ))
      : normalized;

    if (normalized.includes('{') || normalized.includes('}')) {
      normalized = repairUnclosedGraceBraces(normalized);
    }

    const lineOutStart = lineOffset + outDelta;
    normalized = normalized.replace(notationToken, (...args) => {
      const token: string = args[0];
      const offset: number = args.at(-3);
      const { pedals, clef, bar, chord, chordDur, written, played, count } = args.at(-1);
      // At a measure boundary, lay out the bar before the next clef. abcjs
      // also reads decorations before an inline clef as part of a note group.
      if (clef) return (bar ?? '') + clef + pedals;
      // An invisible rest emitted at the same onset as a pitched chord does
      // not add duration. abcjs would otherwise parse it outside the chord.
      if (chord && /[a-g]/i.test(chord)) {
        return '[' + chord.replace(/[xz](?:\d*\/+\d*|\d+)?/g, (rest: string) => ' '.repeat(rest.length)) + ']' + (chordDur ?? '');
      }
      // Rest-only chords like [xx], [xxx]/8, or [xx]7/32 are emitted by xml2abc
      // for simultaneous invisible rests and confuse abcjs into emitting bar_invisible
      // or crashing TripletElem. Collapse them to a single rest token.
      if (chord && /[xz]/i.test(chord) && !/[a-g]/i.test(chord)) {
        const restChar = /z/i.test(chord) ? 'z' : 'x';
        const innerDur = chordDur ? '' : (chord.match(/[xz](\d*\/+\d*|\d+)/i)?.[1] ?? '');
        const replacement = restChar + (chordDur ?? innerDur);
        return replacement.length <= token.length ? replacement.padEnd(token.length) : replacement;
      }
      if (!written) return token;
      const fields = { written: Number(written), played: Number(played), count: Number(count) };
      if (Math.max(fields.written, fields.played, fields.count) <= 9 && fields.written >= 2) return token;
      if (!Number.isSafeInteger(fields.count) || fields.count > 10_000 ||
          !Number.isSafeInteger(fields.written) || !Number.isSafeInteger(fields.played)) return token;
      tuplets.set(lineOutStart + offset, fields);
      // abcjs only reads one digit per field. A neutral one-event marker
      // locates the first parsed event without introducing extra barlines.
      return '(2:2:1'.padEnd(token.length);
    });

    if (/\[(?:K|Q|M|L):/i.test(normalized)) {
      for (let pass = 0; pass < 16; pass++) {
        const next = normalized.replace(inlineFieldPrefixToken, (token, ...args) => {
          const groups = args.at(-1);
          return groups?.field ? groups.field + (groups.gap ?? '') + groups.prefixes : token;
        });
        if (next === normalized) break;
        normalized = next;
      }
    }

    outDelta += normalized.length - line.length;
    return normalized;
  });
  return { notation, tuplets };
}

export function restoreExtendedTuplets(
  tune: abcjs.TuneObject,
  tuplets: ReadonlyMap<number, ExtendedTuplet>,
  notation?: string,
): void {
  if (!tuplets.size) return;
  const active = new Map<string, number>();
  const consumed = new Set<number>();
  const tupletOffsets = [...tuplets.keys()].sort((a, b) => a - b);
  for (const line of (tune as unknown as ParsedTuneLines).lines ?? []) {
    for (const [staffIndex, staff] of (line.staff ?? []).entries()) {
      for (const [voiceIndex, voice] of (staff?.voices ?? []).entries()) {
        const key = `${staffIndex}:${voiceIndex}`;
        let remaining = active.get(key) ?? 0;
        for (const event of voice ?? []) {
          if (event.el_type !== 'note' || event.rest?.type === 'spacer') continue;
          if (event.startTriplet === 2 && event.tripletR === 1 && event.startChar !== undefined && event.endChar !== undefined) {
            let matchedOffset: number | undefined;
            for (let offset = event.startChar; offset < event.endChar; offset++) {
              if (tuplets.has(offset) && !consumed.has(offset)) {
                matchedOffset = offset;
                break;
              }
            }
            // abcjs starts event.startChar after leading slurs/decorations that
            // follow the replaced `(2:2:1` marker (e.g. `(19:4:19(!^!c'/4`).
            if (matchedOffset === undefined && notation) {
              for (let i = tupletOffsets.length - 1; i >= 0; i--) {
                const offset = tupletOffsets[i];
                if (offset >= event.startChar || consumed.has(offset)) continue;
                if (INTER_TUPLET_PREFIX.test(notation.slice(offset, event.startChar))) {
                  matchedOffset = offset;
                  break;
                }
                if (event.startChar - offset > 256) break;
              }
            }
            if (matchedOffset !== undefined) {
              const tuplet = tuplets.get(matchedOffset)!;
              consumed.add(matchedOffset);
              event.startTriplet = tuplet.written;
              event.tripletMultiplier = tuplet.played / tuplet.written;
              event.tripletR = tuplet.count;
              remaining = tuplet.count;
            }
          }
          if (remaining > 0) {
            remaining--;
            if (remaining === 0) event.endTriplet = true;
            else delete event.endTriplet;
          }
        }
        active.set(key, remaining);
      }
    }
  }
}

/**
 * abcjs emits a pitchless spacer note with duration 0.125 when grace notes
 * appear immediately before a barline (e.g. `T[=c'_e']2{d'e'} |`). Setting
 * duration to 0 triggers abcjs's quarter-note fallback (`duration = 0.25`),
 * so use a tiny positive epsilon to keep voice durations aligned.
 */
export function normalizeTrailingGraceSpacers(tune: abcjs.TuneObject): void {
  for (const line of (tune as unknown as ParsedTuneLines).lines ?? []) {
    for (const staff of line.staff ?? []) {
      for (const voice of staff?.voices ?? []) {
        for (const event of voice ?? []) {
          if (
            event.el_type === 'note'
            && !event.pitches
            && event.rest?.type === 'spacer'
            && event.gracenotes?.length
            && event.duration
          ) {
            event.duration = TRAILING_GRACE_DURATION;
          }
        }
      }
    }
  }
}

function meterWholeNoteDuration(meter: ParsedMeter | undefined): number | undefined {
  if (!meter) return undefined;
  if (meter.type === 'common_time' || meter.type === 'cut_time') return 1;
  if (meter.type === 'specified' && meter.value?.length) {
    const { num, den } = meter.value[0];
    const beats = String(num ?? '').split('+').reduce((sum, part) => sum + Number(part), 0);
    const beatType = Number(den);
    if (beats > 0 && beatType > 0) return beats / beatType;
  }
  return undefined;
}

/**
 * After an inline meter change (e.g. `M:2/4` -> `[M:4/4]`), abcjs assigns
 * full-measure rests (`rest.type === 'whole'`, emitted from `z4`) the initial
 * header meter's duration instead of the active inline meter's duration.
 *
 * When a line is wrapped before `afterParsing`, `staff.meter` may be omitted on
 * continuation lines, so prefer the explicit authored `z<num>[/<den>]` duration
 * computed from the tune's unit note length (`L:`) when available.
 */
export function normalizeWholeRestDurations(tune: abcjs.TuneObject, notation?: string): void {
  const defaultLengthMatch = notation?.match(/^[ \t]*L:[ \t]*(\d+)[ \t]*\/[ \t]*(\d+)/m);
  const defaultUnitLength = defaultLengthMatch
    ? Number(defaultLengthMatch[1]) / Number(defaultLengthMatch[2])
    : undefined;
  const activeMeterByStaff = new Map<number, number>();
  for (const line of (tune as unknown as ParsedTuneLines).lines ?? []) {
    for (const [staffIndex, staff] of (line.staff ?? []).entries()) {
      const staffMeter = meterWholeNoteDuration(staff?.meter);
      if (staffMeter !== undefined) activeMeterByStaff.set(staffIndex, staffMeter);
      for (const voice of staff?.voices ?? []) {
        let meterDuration = activeMeterByStaff.get(staffIndex);
        for (const event of voice ?? []) {
          if (event.el_type === 'meter') {
            const next = meterWholeNoteDuration(event);
            if (next !== undefined) {
              meterDuration = next;
              activeMeterByStaff.set(staffIndex, next);
            }
          } else if (event.el_type === 'note' && event.rest?.type === 'whole') {
            let targetDuration = meterDuration;
            if (notation && defaultUnitLength && event.startChar !== undefined && event.endChar !== undefined) {
              const source = notation.slice(event.startChar, event.endChar);
              const match = source.match(/\bz(\d+)(?:\/(\d+)?)?(?![0-9/])/);
              if (match) {
                const num = Number(match[1]);
                const den = match[2] ? Number(match[2]) : (source.includes('/') ? 2 : 1);
                if (num > 0 && den > 0) targetDuration = (num / den) * defaultUnitLength;
              }
            }
            if (targetDuration !== undefined && event.duration !== targetDuration) {
              event.duration = targetDuration;
            }
          }
        }
      }
    }
  }
}

export interface PaddedBarDurationMismatch {
  measure: number;
  voiceId: string;
  expected: string;
  actual: string;
}

const paddedBarMismatches = new WeakMap<abcjs.TuneObject, PaddedBarDurationMismatch[]>();

export function getPaddedBarDurationMismatches(tune: abcjs.TuneObject | undefined): PaddedBarDurationMismatch[] {
  return (tune && paddedBarMismatches.get(tune)) ?? [];
}

function gcdNum(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function formatQuarterDuration(wholeNotes: number): string {
  const quarters = wholeNotes * 4;
  // Approximate cleanly for diagnostic reporting (powers/small multiples up to 192).
  let bestNum = Math.round(quarters);
  let bestDen = 1;
  let bestErr = Math.abs(quarters - bestNum);
  for (const den of [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192]) {
    const num = Math.round(quarters * den);
    const err = Math.abs(quarters - num / den);
    if (err < bestErr - 1e-7) {
      bestNum = num;
      bestDen = den;
      bestErr = err;
    }
    if (bestErr < 1e-6) break;
  }
  const d = gcdNum(bestNum, bestDen);
  return `${bestNum / d}/${bestDen / d}`;
}

interface BarSlice {
  voice: ParsedEvent[];
  insertIndex: number;
  duration: number;
  hasNotes: boolean;
  inOpenTriplet: boolean;
  isMultiRest: boolean;
  isSplitEnd: boolean;
  isPickupCandidate: boolean;
}

/**
 * Pads shorter voices at each barline boundary with a synthetic invisible rest
 * so every active voice reaches max(barDuration) before the barline. Keeps
 * abcjs horizontal layout and setUpAudio() locked at measure boundaries even
 * for overlong bars, while recording every real mismatch in a WeakMap so
 * validateScoreAlignment() still flags BAR_DURATION_MISMATCH source bugs.
 */
export function padVoicesAtBarlines(tune: abcjs.TuneObject): void {
  const lines = (tune as unknown as ParsedTuneLines).lines ?? [];
  if (!lines.length) return;

  // Group written bars per voice ID across lines.
  const voiceBarLists = new Map<string, BarSlice[]>();
  const voiceTupletState = new Map<string, { multiplier: number; remaining: number }>();

  for (const line of lines) {
    let slot = 0;
    for (const staff of line.staff ?? []) {
      for (const voice of staff?.voices ?? []) {
        const voiceId = `voice-${++slot}`;
        if (!voiceBarLists.has(voiceId)) voiceBarLists.set(voiceId, []);
        if (!voiceTupletState.has(voiceId)) voiceTupletState.set(voiceId, { multiplier: 1, remaining: 0 });
        const bars = voiceBarLists.get(voiceId)!;
        const tup = voiceTupletState.get(voiceId)!;

        let cur: BarSlice = {
          voice,
          insertIndex: 0,
          duration: 0,
          hasNotes: false,
          inOpenTriplet: tup.remaining > 0,
          isMultiRest: false,
          isSplitEnd: false,
          isPickupCandidate: false,
        };

        for (let idx = 0; idx < voice.length; idx++) {
          const event = voice[idx];
          if (event.el_type === 'bar') {
            if (event.type === 'bar_invisible') continue;
            if (cur.hasNotes) {
              cur.insertIndex = idx;
              cur.inOpenTriplet = tup.remaining > 0;
              cur.isSplitEnd = Boolean(event.type && /right_repeat|dbl_repeat/.test(event.type));
              bars.push(cur);
              cur = {
                voice,
                insertIndex: idx + 1,
                duration: 0,
                hasNotes: false,
                inOpenTriplet: tup.remaining > 0,
                isMultiRest: false,
                isSplitEnd: false,
                isPickupCandidate: false,
              };
            } else {
              cur.insertIndex = idx + 1;
            }
            continue;
          }
          if (event.el_type !== 'note' || event.rest?.type === 'spacer') continue;
          if (event.startTriplet && event.tripletMultiplier !== undefined) {
            tup.multiplier = event.tripletMultiplier;
            tup.remaining = event.tripletR ?? event.startTriplet;
          }
          if (event.rest?.type === 'multimeasure' || event.rest?.type === 'invisible-multimeasure') {
            cur.isMultiRest = true;
            cur.hasNotes = true;
          } else if (typeof event.duration === 'number' && Number.isFinite(event.duration) && event.duration >= 0) {
            cur.hasNotes = true;
            cur.duration += event.duration * tup.multiplier;
          }
          if (tup.remaining > 0) {
            tup.remaining--;
            if (tup.remaining === 0) tup.multiplier = 1;
          }
          if (event.endTriplet) {
            tup.remaining = 0;
            tup.multiplier = 1;
          }
        }
        if (cur.hasNotes) {
          cur.insertIndex = voice.length;
          cur.inOpenTriplet = tup.remaining > 0;
          bars.push(cur);
        }
      }
    }
  }

  const voiceEntries = [...voiceBarLists.entries()];
  if (voiceEntries.length < 2) return;

  // Only synchronize when voices have the same bar count (avoid wildly mis-padding dropped barlines).
  const refCount = voiceEntries[0][1].length;
  if (refCount === 0 || voiceEntries.some(([, bars]) => bars.length !== refCount)) return;

  const EPS = 1e-5;
  const MAX_PAD_WHOLE = 4;
  // Insertions are queued per voice array and applied back-to-front so indices stay valid.
  const insertions = new Map<ParsedEvent[], Array<{ index: number; event: ParsedEvent }>>();
  const recorded: PaddedBarDurationMismatch[] = [];

  for (let b = 0; b < refCount; b++) {
    const slices = voiceEntries.map(([voiceId, bars]) => ({ voiceId, slice: bars[b] }));
    if (slices.some(({ slice }) => slice.isMultiRest || slice.inOpenTriplet)) continue;
    const active = slices.filter(({ slice }) => slice.hasNotes && slice.duration > EPS);
    if (active.length < 2) continue;
    const maxDur = Math.max(...active.map(({ slice }) => slice.duration));
    const minDur = Math.min(...active.map(({ slice }) => slice.duration));
    if (maxDur - minDur <= EPS) continue;
    // Skip pathological jumps that indicate a missing barline rather than a beat mismatch.
    if (maxDur - minDur > MAX_PAD_WHOLE) continue;

    for (const { voiceId, slice } of active) {
      const deficit = maxDur - slice.duration;
      if (deficit <= EPS) continue;
      recorded.push({
        measure: b + 1,
        voiceId,
        expected: formatQuarterDuration(maxDur),
        actual: formatQuarterDuration(slice.duration),
      });
      const list = insertions.get(slice.voice) ?? [];
      list.push({
        index: slice.insertIndex,
        event: {
          el_type: 'note',
          rest: { type: 'invisible' },
          duration: deficit,
          noStem: true,
        } as ParsedEvent,
      });
      insertions.set(slice.voice, list);
    }
  }

  for (const [voice, list] of insertions.entries()) {
    list.sort((a, b) => b.index - a.index);
    for (const { index, event } of list) {
      voice.splice(index, 0, event);
    }
  }

  if (recorded.length) {
    paddedBarMismatches.set(tune, recorded);
  }
}

export function parseCompatibleAbc(abc: string, parseOnly = abcjs.parseOnly): abcjs.TuneObject[] {
  const { notation, tuplets } = prepareCompatibleAbc(abc);
  const tunes = parseOnly(notation);
  tunes.forEach((tune) => {
    restoreExtendedTuplets(tune, tuplets, notation);
    normalizeTrailingGraceSpacers(tune);
    normalizeWholeRestDurations(tune, notation);
    padVoicesAtBarlines(tune);
    installOrnamentPlayback(tune);
  });
  return tunes;
}
