import type abcjs from 'abcjs';
import type { SynthSequence } from '../playback/synth.js';

const DIATONIC_SCALE = [0, 2, 4, 5, 7, 9, 11] as const;

const HANDLED_ORNAMENTS = new Set([
  'trill',
  'trillh',
  'mordent',
  'lowermordent',
  'pralltriller',
  'uppermordent',
  'turn',
  'turnx',
  'invertedturn',
  'invertedturnx',
  'roll',
]);

type AccidentalKind = 'sharp' | 'flat' | 'natural' | 'dblsharp' | 'dblflat' | 'quartersharp' | 'quarterflat';

interface ParsedPitch {
  pitch: number;
  accidental?: AccidentalKind;
  midipitch?: number;
  duration?: number;
  startTie?: boolean;
  endTie?: boolean;
}

interface ParsedGraceNote {
  pitch: number;
  accidental?: AccidentalKind;
  duration?: number;
  acciaccatura?: boolean;
}

interface ParsedElement {
  el_type?: string;
  startChar?: number;
  endChar?: number;
  duration?: number;
  pitches?: ParsedPitch[];
  gracenotes?: ParsedGraceNote[];
  decoration?: string[];
  rest?: { type?: string };
  accidentals?: Array<{ acc: string; note: string }>;
  root?: string;
  type?: string;
  transpose?: number;
  cmd?: string;
  params?: unknown[];
}

interface ParsedTune {
  lines?: Array<{
    staff?: Array<{
      key?: { root?: string; accidentals?: Array<{ acc: string; note: string }> };
      clef?: { type?: string; transpose?: number };
      voices?: ParsedElement[][];
    }>;
  }>;
  getBarLength?: () => number;
  millisecondsPerMeasure?: (bpm?: number) => number;
  setUpAudio?: (options?: Record<string, unknown>) => SynthSequence & { tempo?: number };
}

type SequenceNote = SynthSequence['tracks'][number][number] & {
  instrument?: number;
  style?: string;
  startChar?: number;
  endChar?: number;
  cents?: number;
};

interface ResolvedGrace {
  pitch: number;
  cents?: number;
  duration: number;
  acciaccatura: boolean;
}

interface OrnamentPlan {
  kind: 'main' | 'trailing-grace' | 'rest-grace';
  startChar: number;
  endChar: number;
  /** True when a rest-grace occurs before any pitched note (onset = 0). */
  atVoiceStart?: boolean;
  /** Keyed by written main note pitch (for chords, matched against track event pitches). */
  writtenPitches: number[];
  writtenDuration: number;
  graces: ResolvedGrace[];
  ornament: string | null;
  /** Diatonic upper/lower neighbor MIDI pitches for the top voice of the note/chord. */
  upperPitch: number | null;
  lowerPitch: number | null;
  instrumentOffset: number;
}

function extractOctave(pitch: number): number {
  return Math.floor(pitch / 7);
}

function extractNote(pitch: number): number {
  const mod = pitch % 7;
  return mod < 0 ? mod + 7 : mod;
}

function accidentalDelta(acc: string | undefined): number {
  switch (acc) {
    case 'sharp': return 1;
    case 'flat': return -1;
    case 'natural': return 0;
    case 'dblsharp': return 2;
    case 'dblflat': return -2;
    case 'quartersharp': return 0.25;
    case 'quarterflat': return -0.25;
    default: return 0;
  }
}

function keyAccidentalsFor(key: { root?: string; accidentals?: Array<{ acc: string; note: string }> } | undefined): number[] {
  const out = [0, 0, 0, 0, 0, 0, 0];
  if (!key) return out;
  const list = key.root === 'HP'
    ? [{ acc: 'natural', note: 'g' }, { acc: 'sharp', note: 'f' }, { acc: 'sharp', note: 'c' }]
    : (key.accidentals ?? []);
  for (const item of list) {
    if (!item?.note) continue;
    const idx = extractNote(item.note.toLowerCase().charCodeAt(0) - 'c'.charCodeAt(0));
    out[idx] += accidentalDelta(item.acc);
  }
  return out;
}

function computePitch(
  pitch: number,
  accidental: string | undefined,
  keyAcc: number[],
  barAcc: Map<number, number>,
  transpose: number,
  mutateBar: boolean,
): { pitch: number; cents?: number } {
  if (mutateBar && accidental !== undefined) {
    barAcc.set(pitch, accidentalDelta(accidental));
  }
  const baseAcc = mutateBar
    ? (barAcc.get(pitch) ?? keyAcc[extractNote(pitch)] ?? 0)
    : (accidental !== undefined ? accidentalDelta(accidental) : (barAcc.get(pitch) ?? keyAcc[extractNote(pitch)] ?? 0));
  let actual = extractOctave(pitch) * 12 + DIATONIC_SCALE[extractNote(pitch)] + 60 + baseAcc + transpose;
  let cents: number | undefined;
  const frac = actual - Math.floor(actual);
  if (Math.abs(frac - 0.25) < 1e-6) {
    actual = Math.floor(actual);
    cents = 50;
  } else if (Math.abs(frac - 0.75) < 1e-6) {
    actual = Math.round(actual);
    cents = -50;
  }
  return { pitch: Math.round(actual), cents };
}

function pickOrnament(decoration: string[] | undefined): string | null {
  if (!decoration?.length) return null;
  for (const item of decoration) {
    if (HANDLED_ORNAMENTS.has(item)) return item;
  }
  return null;
}

/**
 * Walks parsed voices in abcjs's track order, tracking key signature, bar
 * accidentals, and transposition WITHOUT leaking grace-note accidentals into
 * the bar, and produces one realization plan per graced or ornamented element.
 */
function collectVoicePlans(tune: ParsedTune): OrnamentPlan[][] {
  const voiceElements: Array<{
    key?: { root?: string; accidentals?: Array<{ acc: string; note: string }> };
    clef?: { type?: string; transpose?: number };
    elements: ParsedElement[];
  }>[] = [];

  for (const line of tune.lines ?? []) {
    let voiceIndex = 0;
    for (const staff of line.staff ?? []) {
      if (staff.clef?.type === 'TAB') continue;
      for (const voice of staff.voices ?? []) {
        if (!voiceElements[voiceIndex]) voiceElements[voiceIndex] = [];
        voiceElements[voiceIndex].push({ key: staff.key, clef: staff.clef, elements: voice });
        voiceIndex++;
      }
    }
  }

  return voiceElements.map((chunks) => {
    const plans: OrnamentPlan[] = [];
    let keyAcc = [0, 0, 0, 0, 0, 0, 0];
    let barAcc = new Map<number, number>();
    let transpose = 0;
    let clefOctaveActive = false;
    type NoteAnchor = { startChar: number; endChar: number; writtenPitches: number[]; writtenDuration: number };
    let lastMainAnchor: NoteAnchor | null = null;
    const activeTies = new Map<number, NoteAnchor>();
    let seenAnyNote = false;

    for (const chunk of chunks) {
      if (chunk.key && chunk.clef?.type !== 'perc') {
        keyAcc = keyAccidentalsFor(chunk.key);
      }
      if (chunk.clef && chunk.clef.type !== 'perc' && chunk.clef.transpose) {
        transpose = chunk.clef.transpose;
        clefOctaveActive = false;
      }
      if (chunk.clef?.type) {
        if (chunk.clef.type.includes('-8')) {
          transpose = -12;
          clefOctaveActive = true;
        } else if (chunk.clef.type.includes('+8')) {
          transpose = 12;
          clefOctaveActive = true;
        } else if (clefOctaveActive) {
          transpose = 0;
          clefOctaveActive = false;
        }
      }

      for (const elem of chunk.elements) {
        if (elem.el_type === 'key' || elem.el_type === 'keySignature') {
          keyAcc = keyAccidentalsFor(elem);
        } else if (elem.el_type === 'bar') {
          if (elem.type !== 'bar_invisible') {
            barAcc = new Map<number, number>();
            lastMainAnchor = null;
          }
        } else if (elem.el_type === 'clef') {
          if (elem.transpose) {
            transpose = elem.transpose;
            clefOctaveActive = false;
          }
          if (elem.type?.includes('-8')) {
            transpose = -12;
            clefOctaveActive = true;
          } else if (elem.type?.includes('+8')) {
            transpose = 12;
            clefOctaveActive = true;
          } else if (clefOctaveActive) {
            transpose = 0;
            clefOctaveActive = false;
          }
        } else if (elem.el_type === 'midi' && elem.cmd === 'transpose' && typeof elem.params?.[0] === 'number') {
          transpose = elem.params[0];
        } else if (elem.el_type === 'note') {
          const ornament = pickOrnament(elem.decoration);
          const rawGraces = elem.gracenotes ?? [];
          const hasGraces = rawGraces.length > 0;

          if (elem.rest?.type === 'spacer') {
            if (hasGraces && lastMainAnchor) {
              const graces: ResolvedGrace[] = rawGraces.map((g) => {
                const resolved = computePitch(g.pitch, g.accidental, keyAcc, barAcc, transpose, false);
                return {
                  pitch: resolved.pitch,
                  cents: resolved.cents,
                  duration: g.duration ?? 0.0625,
                  acciaccatura: Boolean(g.acciaccatura),
                };
              });
              plans.push({
                kind: 'trailing-grace',
                startChar: lastMainAnchor.startChar,
                endChar: lastMainAnchor.endChar,
                writtenPitches: lastMainAnchor.writtenPitches,
                writtenDuration: lastMainAnchor.writtenDuration,
                graces,
                ornament: null,
                upperPitch: null,
                lowerPitch: null,
                instrumentOffset: 0,
              });
            }
            continue;
          }

          if (elem.rest) {
            if (hasGraces && (lastMainAnchor || !seenAnyNote)) {
              const graces: ResolvedGrace[] = rawGraces.map((g) => {
                const resolved = computePitch(g.pitch, g.accidental, keyAcc, barAcc, transpose, false);
                return {
                  pitch: resolved.pitch,
                  cents: resolved.cents,
                  duration: g.duration ?? 0.0625,
                  acciaccatura: Boolean(g.acciaccatura),
                };
              });
              plans.push({
                kind: 'rest-grace',
                startChar: lastMainAnchor?.startChar ?? -1,
                endChar: lastMainAnchor?.endChar ?? -1,
                atVoiceStart: !lastMainAnchor && !seenAnyNote,
                writtenPitches: [],
                writtenDuration: elem.duration ?? 0.25,
                graces,
                ornament: null,
                upperPitch: null,
                lowerPitch: null,
                instrumentOffset: 0,
              });
            }
            seenAnyNote = true;
            lastMainAnchor = null;
            continue;
          }

          if (!elem.pitches?.length) continue;

          // Resolve grace pitches BEFORE applying main-note accidentals, without mutating barAcc.
          const graces: ResolvedGrace[] = hasGraces
            ? rawGraces.map((g) => {
              const resolved = computePitch(g.pitch, g.accidental, keyAcc, barAcc, transpose, false);
              return {
                pitch: resolved.pitch,
                cents: resolved.cents,
                duration: g.duration ?? 0.0625,
                acciaccatura: Boolean(g.acciaccatura),
              };
            })
            : [];

          // Now resolve main pitches and update barAcc cleanly from the main note.
          const mainResolved = elem.pitches.map((p) => {
            if (p.midipitch !== undefined) return { raw: p.pitch, midi: p.midipitch };
            const r = computePitch(p.pitch, p.accidental, keyAcc, barAcc, transpose, true);
            return { raw: p.pitch, midi: r.pitch };
          });

          const writtenPitches = mainResolved.map((p) => p.midi);
          const writtenDuration = elem.duration ?? 0.25;
          seenAnyNote = true;
          if (typeof elem.startChar === 'number' && typeof elem.endChar === 'number') {
            const ownAnchor: NoteAnchor = { startChar: elem.startChar, endChar: elem.endChar, writtenPitches, writtenDuration };
            let resolvedTieAnchor: NoteAnchor | null = null;
            for (const p of elem.pitches) {
              const existing = p.endTie ? activeTies.get(p.pitch) ?? null : null;
              if (existing && !resolvedTieAnchor) resolvedTieAnchor = existing;
              if (p.startTie) {
                if (!existing) activeTies.set(p.pitch, ownAnchor);
              } else if (p.endTie) {
                activeTies.delete(p.pitch);
              }
            }
            // abcjs keeps the first tied note's startChar/endChar after merging ties.
            lastMainAnchor = resolvedTieAnchor ?? ownAnchor;
          }

          if (hasGraces || ornament) {
            // Find the top voice pitch for chord ornaments and compute diatonic neighbors.
            let top = mainResolved[0];
            for (const item of mainResolved) {
              if (item.midi > top.midi) top = item;
            }
            const upper = computePitch(top.raw + 1, undefined, keyAcc, barAcc, transpose, false).pitch;
            const lower = computePitch(top.raw - 1, undefined, keyAcc, barAcc, transpose, false).pitch;

            if (typeof elem.startChar === 'number' && typeof elem.endChar === 'number') {
              plans.push({
                kind: 'main',
                startChar: elem.startChar,
                endChar: elem.endChar,
                writtenPitches,
                writtenDuration,
                graces,
                ornament,
                upperPitch: upper,
                lowerPitch: lower,
                instrumentOffset: 0,
              });
            }
          }
        }
      }
    }
    return plans;
  });
}

function allocateGraceDurations(
  graces: ResolvedGrace[],
  availableDuration: number,
  secondsPerWhole: number,
): number[] {
  if (!graces.length || availableDuration <= 0) return [];
  const scale = secondsPerWhole > 0 ? secondsPerWhole : 2;
  const isAcciaccatura = graces.some((g) => g.acciaccatura);
  const rawTotal = graces.reduce((sum, g) => sum + (g.duration > 0 ? g.duration : 0.0625), 0);

  let targetTotal: number;
  if (isAcciaccatura) {
    const perGraceSec = 0.035;
    const targetWhole = (graces.length * perGraceSec) / scale;
    const fractionCap = graces.length === 1 ? availableDuration * 0.25 : availableDuration * 0.4;
    targetTotal = Math.min(targetWhole, fractionCap);
  } else {
    const beatWhole = 0.25;
    const targetWhole = Math.min(availableDuration * 0.5, beatWhole * 0.5);
    targetTotal = targetWhole;
  }

  targetTotal = Math.max(0, Math.min(targetTotal, availableDuration * 0.6));
  if (targetTotal <= 1e-6 || rawTotal <= 0) return graces.map(() => 0);
  return graces.map((g) => targetTotal * ((g.duration > 0 ? g.duration : 0.0625) / rawTotal));
}

function makeNoteEvent(
  template: SequenceNote,
  pitch: number,
  start: number,
  duration: number,
  style: string,
  volume: number,
  cents?: number,
): SequenceNote {
  const event: SequenceNote = {
    cmd: 'note',
    pitch,
    volume,
    start,
    duration,
    gap: 0,
    instrument: template.instrument,
    style,
  };
  if (cents) event.cents = cents;
  return event;
}

function realizeOrnament(
  template: SequenceNote,
  ornament: string,
  start: number,
  duration: number,
  upperPitch: number,
  lowerPitch: number,
  secondsPerWhole: number,
): SequenceNote[] {
  if (duration <= 0 || template.pitch === undefined) return [];
  const basePitch = template.pitch;
  const scale = secondsPerWhole > 0 ? secondsPerWhole : 2;
  const vol = template.volume ?? 85;
  // Tempo-aware trill step (~15 notes/sec), clamped so short notes never overshoot or go negative.
  const baseStep = Math.max(1 / 64, Math.min(1 / 8, 0.065 / scale));
  const out: SequenceNote[] = [];

  if (ornament === 'trill' || ornament === 'trillh') {
    const neighbor = ornament === 'trillh' ? basePitch + 1 : upperPitch;
    const step = Math.min(baseStep, duration / 2);
    if (step <= 1e-6) {
      out.push(makeNoteEvent(template, basePitch, start, duration, 'main', vol));
      return out;
    }
    let cursor = start;
    let remaining = duration;
    let useUpper = true;
    while (remaining > 1e-6) {
      const len = remaining - step > step * 0.25 ? step : remaining;
      out.push(makeNoteEvent(template, useUpper ? neighbor : basePitch, cursor, len, 'decoration', vol));
      cursor += len;
      remaining -= len;
      useUpper = !useUpper;
    }
    return out;
  }

  if (ornament === 'pralltriller' || ornament === 'uppermordent' || ornament === 'mordent' || ornament === 'lowermordent') {
    const neighbor = ornament === 'mordent' || ornament === 'lowermordent' ? lowerPitch : upperPitch;
    const step = Math.min(baseStep, duration * 0.25);
    const tail = Math.max(0, duration - step * 2);
    out.push(makeNoteEvent(template, basePitch, start, step, 'decoration', vol));
    out.push(makeNoteEvent(template, neighbor, start + step, step, 'decoration', vol));
    if (tail > 1e-6) {
      out.push(makeNoteEvent(template, basePitch, start + step * 2, tail, 'main', vol));
    }
    return out;
  }

  if (ornament === 'turn' || ornament === 'turnx' || ornament === 'invertedturn' || ornament === 'invertedturnx') {
    const inverted = ornament === 'invertedturn' || ornament === 'invertedturnx';
    const step = duration / 4;
    const pitches = inverted
      ? [lowerPitch, basePitch, upperPitch, basePitch]
      : [upperPitch, basePitch, lowerPitch, basePitch];
    for (let i = 0; i < 4; i++) {
      out.push(makeNoteEvent(template, pitches[i], start + step * i, step, 'decoration', vol));
    }
    return out;
  }

  if (ornament === 'roll') {
    const step = Math.min(baseStep, duration / 2);
    let cursor = start;
    let remaining = duration;
    while (remaining > 1e-6) {
      const playLen = Math.min(step, remaining);
      out.push(makeNoteEvent(template, basePitch, cursor, playLen, 'decoration', vol));
      cursor += step * 2;
      remaining -= step * 2;
    }
    return out;
  }

  return [{ ...template, start, duration }];
}

function applyPlansToSequence(
  seq: SynthSequence & { tempo?: number },
  voicePlans: OrnamentPlan[][],
  secondsPerWhole: number,
): void {
  const tracks = seq.tracks ?? [];
  for (let v = 0; v < voicePlans.length && v < tracks.length; v++) {
    const plans = voicePlans[v];
    if (!plans.length) continue;
    const track = tracks[v] as SequenceNote[];
    const mainByRange = new Map<string, OrnamentPlan>();
    const trailingByRange = new Map<string, OrnamentPlan>();
    const restGraceByAnchor = new Map<string, OrnamentPlan>();
    const startRestGraces: OrnamentPlan[] = [];
    for (const plan of plans) {
      const key = `${plan.startChar}:${plan.endChar}`;
      if (plan.kind === 'main') mainByRange.set(key, plan);
      else if (plan.kind === 'trailing-grace') trailingByRange.set(key, plan);
      else if (plan.atVoiceStart) startRestGraces.push(plan);
      else restGraceByAnchor.set(key, plan);
    }

    const nextTrack: SequenceNote[] = [];
    // Insert any grace note before a leading rest at time 0.
    for (const plan of startRestGraces) {
      const graceDurs = allocateGraceDurations(plan.graces, plan.writtenDuration, secondsPerWhole);
      const firstNote = track.find((e) => e.cmd === 'note');
      const template: SequenceNote = firstNote ?? { cmd: 'note', pitch: 60, volume: 80, start: 0, duration: 0.0625, gap: 0 };
      const graceVol = Math.round((template.volume ?? 85) * 0.78);
      let cursor = 0;
      for (let g = 0; g < plan.graces.length; g++) {
        if (graceDurs[g] <= 1e-6) continue;
        nextTrack.push(makeNoteEvent(
          template,
          plan.graces[g].pitch,
          cursor,
          graceDurs[g],
          'grace',
          graceVol,
          plan.graces[g].cents,
        ));
        cursor += graceDurs[g];
      }
    }

    // Group simultaneous chord notes sharing the same startChar/endChar/start.
    for (let i = 0; i < track.length; i++) {
      const event = track[i];
      if (event.cmd !== 'note' || event.startChar === undefined || event.endChar === undefined) {
        nextTrack.push(event);
        continue;
      }
      const key = `${event.startChar}:${event.endChar}`;
      const mainPlan = mainByRange.get(key);
      const trailingPlan = trailingByRange.get(key);
      const restPlan = restGraceByAnchor.get(key);
      if (!mainPlan && !trailingPlan && !restPlan) {
        nextTrack.push(event);
        continue;
      }

      // Collect all chord notes belonging to this exact onset.
      const chordEvents: SequenceNote[] = [event];
      while (
        i + 1 < track.length
        && track[i + 1].cmd === 'note'
        && track[i + 1].startChar === event.startChar
        && track[i + 1].endChar === event.endChar
        && Math.abs((track[i + 1].start ?? 0) - (event.start ?? 0)) < 1e-6
      ) {
        chordEvents.push(track[++i]);
      }

      const onset = event.start ?? 0;
      const fullDuration = Math.max(...chordEvents.map((e) => e.duration ?? 0));
      let bodyStart = onset;
      let bodyEnd = onset + fullDuration;

      // 1. Leading grace notes (contiguous with main note, no dead gap).
      if (mainPlan?.graces.length) {
        const budget = Math.min(fullDuration, mainPlan.writtenDuration > 0 ? mainPlan.writtenDuration : fullDuration);
        const graceDurs = allocateGraceDurations(mainPlan.graces, budget, secondsPerWhole);
        const graceTotal = graceDurs.reduce((sum, d) => sum + d, 0);
        const graceVol = Math.round((event.volume ?? 85) * 0.78);
        let cursor = onset;
        for (let g = 0; g < mainPlan.graces.length; g++) {
          if (graceDurs[g] <= 1e-6) continue;
          nextTrack.push(makeNoteEvent(
            event,
            mainPlan.graces[g].pitch,
            cursor,
            graceDurs[g],
            'grace',
            graceVol,
            mainPlan.graces[g].cents,
          ));
          cursor += graceDurs[g];
        }
        bodyStart = onset + graceTotal;
      }

      // 2. Trailing grace notes before a barline (attached to the end of the preceding note).
      const trailingEvents: SequenceNote[] = [];
      if (trailingPlan?.graces.length) {
        const available = Math.max(0, bodyEnd - bodyStart);
        const graceDurs = allocateGraceDurations(trailingPlan.graces, available, secondsPerWhole);
        const graceTotal = graceDurs.reduce((sum, d) => sum + d, 0);
        const graceVol = Math.round((event.volume ?? 85) * 0.78);
        let cursor = bodyEnd - graceTotal;
        bodyEnd = cursor;
        for (let g = 0; g < trailingPlan.graces.length; g++) {
          if (graceDurs[g] <= 1e-6) continue;
          trailingEvents.push(makeNoteEvent(
            event,
            trailingPlan.graces[g].pitch,
            cursor,
            graceDurs[g],
            'grace',
            graceVol,
            trailingPlan.graces[g].cents,
          ));
          cursor += graceDurs[g];
        }
      }

      const bodyDuration = Math.max(0, bodyEnd - bodyStart);
      if (bodyDuration > 1e-6) {
        if (mainPlan?.ornament && mainPlan.upperPitch !== null && mainPlan.lowerPitch !== null) {
          // Ornament the top pitch only; keep lower chord voices sustained cleanly.
          let topIdx = 0;
          for (let c = 1; c < chordEvents.length; c++) {
            if ((chordEvents[c].pitch ?? -1) > (chordEvents[topIdx].pitch ?? -1)) topIdx = c;
          }
          for (let c = 0; c < chordEvents.length; c++) {
            const ce = chordEvents[c];
            const noteEnd = Math.min(bodyEnd, onset + (ce.duration ?? fullDuration));
            const noteDur = Math.max(0, noteEnd - bodyStart);
            if (noteDur <= 1e-6) continue;
            if (c === topIdx) {
              nextTrack.push(...realizeOrnament(
                ce,
                mainPlan.ornament,
                bodyStart,
                noteDur,
                mainPlan.upperPitch,
                mainPlan.lowerPitch,
                secondsPerWhole,
              ));
            } else {
              nextTrack.push({ ...ce, start: bodyStart, duration: noteDur });
            }
          }
        } else {
          for (const ce of chordEvents) {
            const noteEnd = Math.min(bodyEnd, onset + (ce.duration ?? fullDuration));
            const noteDur = Math.max(0, noteEnd - bodyStart);
            if (noteDur <= 1e-6) continue;
            nextTrack.push({ ...ce, start: bodyStart, duration: noteDur });
          }
        }
      }

      if (trailingEvents.length) nextTrack.push(...trailingEvents);

      // 3. Grace notes before an immediately following rest (placed at the rest onset).
      if (restPlan?.graces.length) {
        const restOnset = onset + fullDuration;
        const graceDurs = allocateGraceDurations(restPlan.graces, restPlan.writtenDuration, secondsPerWhole);
        const graceVol = Math.round((event.volume ?? 85) * 0.78);
        let cursor = restOnset;
        for (let g = 0; g < restPlan.graces.length; g++) {
          if (graceDurs[g] <= 1e-6) continue;
          nextTrack.push(makeNoteEvent(
            event,
            restPlan.graces[g].pitch,
            cursor,
            graceDurs[g],
            'grace',
            graceVol,
            restPlan.graces[g].cents,
          ));
          cursor += graceDurs[g];
        }
      }
    }

    tracks[v] = nextTrack;
  }
}

function secondsPerWholeFor(tune: ParsedTune, seq: SynthSequence & { tempo?: number }): number {
  const ms = tune.millisecondsPerMeasure?.(seq.tempo);
  const bar = tune.getBarLength?.();
  return typeof ms === 'number' && ms > 0 && typeof bar === 'number' && bar > 0
    ? ms / 1000 / bar
    : 2;
}

const patchedTunes = new WeakSet<object>();

/**
 * Wraps `tune.setUpAudio` so abcjs handles structure/repeats/ties/chords/dynamics
 * while our shared pass realizes grace notes and diatonic ornaments cleanly
 * without 50% grace stealing, dead gaps, accidental leaks, chromatic trills,
 * chord-trill doubling, overshoot, or negative/zero durations.
 */
export function installOrnamentPlayback(tune: abcjs.TuneObject | null | undefined): void {
  if (!tune || typeof tune.setUpAudio !== 'function' || patchedTunes.has(tune)) return;
  const parsed = tune as unknown as ParsedTune;
  const originalSetUpAudio = parsed.setUpAudio!.bind(tune);

  patchedTunes.add(tune);
  (tune as unknown as ParsedTune).setUpAudio = (options?: Record<string, unknown>) => {
    const plans = collectVoicePlans(parsed);
    const hasWork = plans.some((list) => list.length > 0);
    if (!hasWork) return originalSetUpAudio(options);

    // Temporarily mask grace notes and handled ornament decorations so abcjs's
    // flattener never mangles them, then restore immediately in finally.
    const saved: Array<{
      elem: ParsedElement;
      gracenotes?: ParsedGraceNote[];
      decoration?: string[];
    }> = [];
    for (const line of parsed.lines ?? []) {
      for (const staff of line.staff ?? []) {
        for (const voice of staff.voices ?? []) {
          for (const elem of voice) {
            const hasGrace = Boolean(elem.gracenotes?.length);
            const hasOrnament = Boolean(elem.decoration?.some((d) => HANDLED_ORNAMENTS.has(d)));
            if (!hasGrace && !hasOrnament) continue;
            saved.push({
              elem,
              gracenotes: elem.gracenotes,
              decoration: elem.decoration,
            });
            if (hasGrace) elem.gracenotes = undefined;
            if (hasOrnament && elem.decoration) {
              elem.decoration = elem.decoration.filter((d) => !HANDLED_ORNAMENTS.has(d));
            }
          }
        }
      }
    }

    let seq: SynthSequence & { tempo?: number };
    try {
      seq = originalSetUpAudio(options);
    } finally {
      for (const item of saved) {
        if (item.gracenotes !== undefined) item.elem.gracenotes = item.gracenotes;
        if (item.decoration !== undefined) item.elem.decoration = item.decoration;
      }
    }

    applyPlansToSequence(seq, plans, secondsPerWholeFor(parsed, seq));
    return seq;
  };
}
