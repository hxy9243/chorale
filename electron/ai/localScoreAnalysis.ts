import { compareRationalDurations, createRationalDuration } from '../../src/music/rational';
import { validateAnnotation } from '../../src/music/documentSchema';
import type { MeasuredScoreEvent, ScorePitch, ScoreSnapshot } from '../../src/music/scoreSnapshot';
import type { AnalysisEvidence, AnalysisFinding, AnalysisLens } from '../../src/analysis/types';
import type { RationalDuration } from '../../src/types/document';

export type Music21HarmonySliceResult = {
  position: { measure: number; offsetQuarterLength: string };
  durationQuarterLength: string;
  soundingPitches: string[];
  literalBass: string;
  candidate: {
    localKey: string;
    romanNumeral: string;
    root: string;
    quality: string;
    inversion: string;
    confidence: number;
  };
};

export type Music21HarmonyResult = {
  estimatedPassageKey: string | null;
  keySource: 'written' | 'ambiguous';
  warning: string;
  slices: Music21HarmonySliceResult[];
};

export type Music21VoiceLeadingItem = {
  id: string;
  rule: string;
  voices: string[];
  from: { measure: number; offsetQuarterLength: string };
  to: { measure: number; offsetQuarterLength: string };
  pitches: string[];
  intervals: string[];
  motion?: string | null;
  severity?: string;
  sourceEventIds?: string[];
};

export type Music21VoiceLeadingResult = {
  result: {
    schemaVersion: number;
    profile: string;
    findings: Music21VoiceLeadingItem[];
    diagnostics?: Array<{ code?: string; message?: string }>;
  };
  warning?: string;
};

export type LocalPrefillWindow = {
  key: string;
  startMeasure: number;
  endMeasure: number;
  targetMeasures: number[];
  lenses: AnalysisLens[];
};

export type LocalPrefillOutput = {
  findings: AnalysisFinding[];
  harmonyByWindow: Map<string, Music21HarmonyResult>;
  voiceLeadingByWindow: Map<string, Music21VoiceLeadingResult>;
  voiceOrder?: string[];
  voiceLeadingUnavailable: boolean;
};

export type LocalMusic21Prefill = (input: {
  snapshot: ScoreSnapshot;
  windows: readonly LocalPrefillWindow[];
  signal: AbortSignal;
}) => Promise<LocalPrefillOutput>;

const STEP_SEMITONES: Record<ScorePitch['step'], number> = {
  C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11,
};

const CHORD_QUALITY_SUFFIX: Record<string, string> = {
  major: '',
  minor: 'm',
  diminished: 'dim',
  augmented: 'aug',
  'dominant-seventh': '7',
  'major-seventh': 'maj7',
  'minor-seventh': 'm7',
  'half-diminished-seventh': 'm7b5',
  'diminished-seventh': 'dim7',
};

const VOICE_LEADING_RULE_LABELS: Record<string, string> = {
  'parallel-fifth': 'Parallel 5ths',
  'parallel-octave': 'Parallel 8ves',
  crossing: 'Voice crossing',
  overlap: 'Voice overlap',
  spacing: 'Spacing > octave',
  range: 'Voice range',
  'melodic-altered-interval': 'Altered melodic interval',
  'melodic-large-leap': 'Large melodic leap',
};

const SATB_ROLE_ORDER: Array<[RegExp, number]> = [
  [/^(?:s|sop|soprano)$/i, 0],
  [/^(?:a|alt|alto)$/i, 1],
  [/^(?:t|ten|tenor)$/i, 2],
  [/^(?:b|bas|bass)$/i, 3],
];

const pitchToMidi = (pitch: ScorePitch): number => {
  const acc = pitch.accidental ?? '';
  const alter = (acc.match(/#/g)?.length ?? 0) - (acc.match(/b/g)?.length ?? 0);
  return 12 * (pitch.octave + 1) + STEP_SEMITONES[pitch.step] + alter;
};

const pitchClassFromPitchName = (pitchName: string): string => {
  const match = /^([A-G][#b]*)-?\d+$/.exec(pitchName);
  return match ? match[1] : pitchName;
};

export const quarterLengthToWholeOffset = (quarterLength: string): RationalDuration | null => {
  const match = /^(\d+)(?:\/([1-9]\d*))?$/.exec(quarterLength.trim());
  if (!match) return null;
  const numerator = Number(match[1]);
  const denominator = match[2] ? Number(match[2]) : 1;
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator)) return null;
  return createRationalDuration(numerator, denominator * 4);
};

const formatQuarterBeat = (quarterLength: string): string => {
  const match = /^(\d+)(?:\/([1-9]\d*))?$/.exec(quarterLength.trim());
  if (!match) return quarterLength;
  const beat = Number(match[1]) / (match[2] ? Number(match[2]) : 1) + 1;
  return Number.isInteger(beat) ? String(beat) : beat.toFixed(2).replace(/\.?0+$/, '');
};

/** Infer a high-to-low candidate voice order from SATB naming or mean register. */
export const inferVoiceOrder = (snapshot: ScoreSnapshot): string[] | undefined => {
  const voiceIds = [...snapshot.voices];
  if (voiceIds.length < 2) return undefined;

  const voiceNames = new Map<string, string>();
  for (const match of snapshot.abc.matchAll(/(?:^|\n)\s*V:(\S+)[^\n]*?\b(?:name|nm)="([^"]+)"/g)) {
    voiceNames.set(match[1], match[2]);
  }

  const satbRoles = voiceIds.map(id => {
    const candidates = [id, voiceNames.get(id)].filter((s): s is string => Boolean(s?.trim()));
    for (const text of candidates) {
      for (const [pattern, rank] of SATB_ROLE_ORDER) {
        if (pattern.test(text.trim())) return rank;
      }
    }
    return null;
  });
  if (satbRoles.every(rank => rank !== null) && new Set(satbRoles).size === satbRoles.length) {
    return voiceIds
      .map((id, i) => ({ id, rank: satbRoles[i]! }))
      .sort((a, b) => a.rank - b.rank)
      .map(v => v.id);
  }

  const sums = new Map<string, { total: number; count: number }>();
  for (const measure of snapshot.measures) {
    for (const event of measure.events) {
      if (event.type !== 'note' || !event.pitches?.length) continue;
      const entry = sums.get(event.voiceId) ?? { total: 0, count: 0 };
      for (const pitch of event.pitches) {
        entry.total += pitchToMidi(pitch);
        entry.count += 1;
      }
      sums.set(event.voiceId, entry);
    }
  }
  const indexById = new Map(voiceIds.map((id, i) => [id, i]));
  return [...voiceIds].sort((a, b) => {
    const avgA = sums.get(a)?.count ? sums.get(a)!.total / sums.get(a)!.count : -Infinity;
    const avgB = sums.get(b)?.count ? sums.get(b)!.total / sums.get(b)!.count : -Infinity;
    if (avgA !== avgB) return avgB - avgA;
    return (indexById.get(a) ?? 0) - (indexById.get(b) ?? 0);
  });
};

const formatChordSymbol = (candidate: Music21HarmonySliceResult['candidate'], literalBass: string): string | null => {
  if (!candidate.root || candidate.root === 'unknown') return null;
  if (!Object.hasOwn(CHORD_QUALITY_SUFFIX, candidate.quality)) return null;
  const base = `${candidate.root}${CHORD_QUALITY_SUFFIX[candidate.quality]}`;
  if (candidate.inversion === 'first' || candidate.inversion === 'second' || candidate.inversion === 'third') {
    const bassPc = pitchClassFromPitchName(literalBass);
    if (bassPc && bassPc !== candidate.root) return `${base}/${bassPc}`;
  }
  return base;
};

const buildValidatedFinding = (
  rawAnnotation: Record<string, unknown>,
  lens: AnalysisLens,
  evidence: AnalysisEvidence[],
  id: string,
  now: string,
): AnalysisFinding | null => {
  const span = rawAnnotation.span as { startMeasure: number; endMeasure: number };
  const pickup = span.startMeasure === 0;
  const translated = pickup
    ? {
        ...rawAnnotation,
        span: { startMeasure: 1, endMeasure: span.endMeasure + 1 },
        ...(rawAnnotation.position && typeof rawAnnotation.position === 'object'
          ? {
              position: {
                ...(rawAnnotation.position as { measure: number; offset: RationalDuration }),
                measure: (rawAnnotation.position as { measure: number }).measure + 1,
              },
            }
          : {}),
      }
    : rawAnnotation;
  let annotation = validateAnnotation({ ...translated, id, source: 'assistant', createdAt: now, updatedAt: now });
  if (!annotation) return null;
  if (pickup) {
    annotation = annotation.kind === 'chord'
      ? {
          ...annotation,
          span: { startMeasure: 0, endMeasure: annotation.span.endMeasure - 1 },
          position: { ...annotation.position, measure: annotation.position.measure - 1 },
        }
      : { ...annotation, span: { startMeasure: 0, endMeasure: annotation.span.endMeasure - 1 } };
  }
  return { lens, annotation, evidence };
};

export const music21HarmonyToFindings = (
  harmony: Music21HarmonyResult,
  snapshot: ScoreSnapshot,
  targetMeasures: readonly number[],
  idPrefix: string,
): AnalysisFinding[] => {
  const allowed = new Set(targetMeasures);
  const byMeasure = new Map(snapshot.measures.map(m => [m.measureNumber, m]));
  const now = new Date().toISOString();
  const findings: AnalysisFinding[] = [];
  const usedPositions = new Set<string>();
  const lastInMeasure = new Map<number, string>();

  for (const slice of harmony.slices) {
    const measureNumber = slice.position.measure;
    if (!allowed.has(measureNumber)) continue;
    const offset = quarterLengthToWholeOffset(slice.position.offsetQuarterLength);
    if (!offset) continue;
    const posKey = `${measureNumber}:${offset.numerator}/${offset.denominator}`;
    if (usedPositions.has(posKey)) continue;

    const chordSymbol = formatChordSymbol(slice.candidate, slice.literalBass);
    if (!chordSymbol) continue;

    const measure = byMeasure.get(measureNumber);
    const matchingNotes = measure?.events.filter(
      event => event.type === 'note' && compareRationalDurations(event.position.offset, offset) === 0,
    ) ?? [];
    if (!matchingNotes.length) continue;

    const romanNumeral = slice.candidate.romanNumeral !== 'unknown' ? slice.candidate.romanNumeral : undefined;
    const signature = `${chordSymbol}|${romanNumeral ?? ''}`;
    if (lastInMeasure.get(measureNumber) === signature) continue;
    lastInMeasure.set(measureNumber, signature);
    usedPositions.add(posKey);

    const evidence: AnalysisEvidence[] = [];
    const seenVoices = new Set<string>();
    for (const note of matchingNotes) {
      if (seenVoices.has(note.voiceId)) continue;
      seenVoices.add(note.voiceId);
      evidence.push({ measure: measureNumber, offset, voiceId: note.voiceId });
      if (evidence.length >= 16) break;
    }

    const keyContext = slice.candidate.localKey !== 'unknown' ? ` in ${slice.candidate.localKey}` : '';
    const body = `Preliminary music21 harmony (${slice.soundingPitches.join(', ')}; bass ${slice.literalBass}${keyContext}). AI analysis will refine this passage.`;
    const finding = buildValidatedFinding(
      {
        kind: 'chord',
        span: { startMeasure: measureNumber, endMeasure: measureNumber },
        position: { measure: measureNumber, offset },
        label: romanNumeral ? `${chordSymbol} (${romanNumeral})` : chordSymbol,
        chordSymbol,
        ...(romanNumeral ? { romanNumeral } : {}),
        body,
      },
      'chords',
      evidence,
      `${idPrefix}-${findings.length}`,
      now,
    );
    if (finding) findings.push(finding);
  }
  return findings;
};

const findNoteEvidenceForVoice = (
  byMeasure: ReadonlyMap<number, ScoreSnapshot['measures'][number]>,
  measureNumber: number,
  offset: RationalDuration,
  voiceId: string,
): AnalysisEvidence | null => {
  const measure = byMeasure.get(measureNumber);
  if (!measure) return null;
  const exact = measure.events.find(
    event => event.type === 'note' && event.voiceId === voiceId && compareRationalDurations(event.position.offset, offset) === 0,
  );
  if (exact) return { measure: measureNumber, offset: exact.position.offset, voiceId };

  let latestBefore: MeasuredScoreEvent | undefined;
  for (const event of measure.events) {
    if (event.type !== 'note' || event.voiceId !== voiceId) continue;
    if (compareRationalDurations(event.position.offset, offset) <= 0) {
      if (!latestBefore || compareRationalDurations(event.position.offset, latestBefore.position.offset) > 0) {
        latestBefore = event;
      }
    }
  }
  if (latestBefore) return { measure: measureNumber, offset: latestBefore.position.offset, voiceId };

  const anyInMeasure = measure.events.find(event => event.type === 'note' && event.voiceId === voiceId);
  return anyInMeasure ? { measure: measureNumber, offset: anyInMeasure.position.offset, voiceId } : null;
};

export const music21VoiceLeadingToFindings = (
  voiceLeading: Music21VoiceLeadingResult,
  snapshot: ScoreSnapshot,
  targetMeasures: readonly number[],
  idPrefix: string,
): AnalysisFinding[] => {
  const allowed = new Set(targetMeasures);
  const byMeasure = new Map(snapshot.measures.map(m => [m.measureNumber, m]));
  const now = new Date().toISOString();
  const findings: AnalysisFinding[] = [];

  for (const item of voiceLeading.result?.findings ?? []) {
    const startMeasure = item.from?.measure;
    const endMeasure = item.to?.measure ?? startMeasure;
    if (!Number.isSafeInteger(startMeasure) || !Number.isSafeInteger(endMeasure)) continue;
    if (!allowed.has(startMeasure) || !allowed.has(endMeasure) || endMeasure < startMeasure) continue;

    const fromOffset = quarterLengthToWholeOffset(item.from.offsetQuarterLength);
    const toOffset = quarterLengthToWholeOffset(item.to?.offsetQuarterLength ?? item.from.offsetQuarterLength);
    if (!fromOffset || !toOffset) continue;

    const evidence: AnalysisEvidence[] = [];
    const seen = new Set<string>();
    const addEvidence = (ev: AnalysisEvidence | null) => {
      if (!ev) return;
      const key = `${ev.measure}:${ev.offset.numerator}/${ev.offset.denominator}:${ev.voiceId}`;
      if (seen.has(key)) return;
      seen.add(key);
      evidence.push(ev);
    };

    for (const voiceId of item.voices ?? []) {
      addEvidence(findNoteEvidenceForVoice(byMeasure, startMeasure, fromOffset, voiceId));
      if (endMeasure !== startMeasure || compareRationalDurations(fromOffset, toOffset) !== 0) {
        addEvidence(findNoteEvidenceForVoice(byMeasure, endMeasure, toOffset, voiceId));
      }
    }
    if (!evidence.length) continue;

    const ruleLabel = VOICE_LEADING_RULE_LABELS[item.rule] ?? item.rule;
    const voiceText = item.voices.join(', ');
    const location = startMeasure === endMeasure
      ? `m. ${startMeasure}, beat ${formatQuarterBeat(item.from.offsetQuarterLength)}`
      : `mm. ${startMeasure}–${endMeasure}`;
    const intervalText = item.intervals?.length ? ` (${item.intervals.join(' → ')})` : '';
    const pitchText = item.pitches?.length ? ` Pitches: ${item.pitches.join(', ')}.` : '';
    const body = `Computed music21 ${ruleLabel.toLowerCase()} in ${voiceText} at ${location}${intervalText}.${pitchText} AI analysis will layer commentary over this passage.`;

    const finding = buildValidatedFinding(
      {
        kind: 'voice-leading',
        span: { startMeasure, endMeasure },
        label: voiceText ? `${ruleLabel} (${voiceText})` : ruleLabel,
        body,
      },
      'voice-leading',
      evidence,
      `${idPrefix}-${findings.length}`,
      now,
    );
    if (finding) findings.push(finding);
  }
  return findings;
};

let cachedMusic21Runtime: Promise<unknown> | undefined;

const getCachedMusic21Runtime = (resolveRuntime: () => Promise<unknown>) => {
  if (!cachedMusic21Runtime) {
    cachedMusic21Runtime = resolveRuntime().catch(error => {
      cachedMusic21Runtime = undefined;
      throw error;
    });
  }
  return cachedMusic21Runtime;
};

export const runLocalMusic21Prefill: LocalMusic21Prefill = async ({ snapshot, windows, signal }) => {
  const harmonyByWindow = new Map<string, Music21HarmonyResult>();
  const voiceLeadingByWindow = new Map<string, Music21VoiceLeadingResult>();
  const findings: AnalysisFinding[] = [];
  const voiceOrder = inferVoiceOrder(snapshot);
  let voiceLeadingUnavailable = false;

  const needsHarmony = windows.some(w => w.lenses.includes('chords'));
  const needsVoiceLeading = windows.some(w => w.lenses.includes('voice-leading'));
  if (!needsHarmony && !needsVoiceLeading) {
    return { findings, harmonyByWindow, voiceLeadingByWindow, voiceOrder, voiceLeadingUnavailable };
  }

  const [harmonyModule, pythonModule] = await Promise.all([
    import('../../server/music21.mjs').catch(() => null),
    needsVoiceLeading ? import('../../server/music21-python.mjs').catch(() => null) : Promise.resolve(null),
  ]);

  let runtime: unknown;
  if (harmonyModule?.resolveMusic21Python) {
    try {
      runtime = await getCachedMusic21Runtime(() => harmonyModule.resolveMusic21Python());
    } catch {
      if (needsVoiceLeading) voiceLeadingUnavailable = true;
      return { findings, harmonyByWindow, voiceLeadingByWindow, voiceOrder, voiceLeadingUnavailable };
    }
  }
  if (signal.aborted) {
    return { findings, harmonyByWindow, voiceLeadingByWindow, voiceOrder, voiceLeadingUnavailable };
  }

  const voiceLeadingCode = voiceOrder
    ? `preferred = ${JSON.stringify(voiceOrder)}\npresent = list(dict.fromkeys(e["voiceId"] for e in events))\norder = [v for v in preferred if v in present] + [v for v in present if v not in preferred]\nresult = analyze(profile="free", voice_order=order if len(order) >= 2 else None, max_findings=100)`
    : 'result = analyze(profile="free", max_findings=100)';

  const perWindowFindings: AnalysisFinding[][] = windows.map(() => []);
  const concurrency = Math.min(4, windows.length);
  let nextIndex = 0;

  const worker = async () => {
    while (!signal.aborted) {
      const idx = nextIndex++;
      if (idx >= windows.length) return;
      const window = windows[idx];
      const tasks: Promise<void>[] = [];

      if (window.lenses.includes('chords') && harmonyModule) {
        tasks.push((async () => {
          try {
            const harmony = await harmonyModule.analyzeHarmonyWithMusic21(
              { abcSource: snapshot.abc, startMeasure: window.startMeasure, endMeasure: window.endMeasure },
              { signal, runtime },
            ) as Music21HarmonyResult;
            harmonyByWindow.set(window.key, harmony);
            perWindowFindings[idx].push(...music21HarmonyToFindings(harmony, snapshot, window.targetMeasures, `local-m21-chord-${window.key}`));
          } catch {
            // Local music21 harmony is optional; AI analysis still covers the passage.
          }
        })());
      }

      if (window.lenses.includes('voice-leading') && pythonModule) {
        tasks.push((async () => {
          try {
            const voiceLeading = await pythonModule.analyzeMusic21Python({
              abcSource: snapshot.abc,
              documentId: snapshot.documentId,
              revision: snapshot.revision,
              startMeasure: window.startMeasure,
              endMeasure: window.endMeasure,
              code: voiceLeadingCode,
            }, { signal, runtime }) as Music21VoiceLeadingResult;
            voiceLeadingByWindow.set(window.key, voiceLeading);
            perWindowFindings[idx].push(...music21VoiceLeadingToFindings(voiceLeading, snapshot, window.targetMeasures, `local-m21-vl-${window.key}`));
          } catch {
            voiceLeadingUnavailable = true;
          }
        })());
      }

      await Promise.all(tasks);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  for (const list of perWindowFindings) findings.push(...list);

  return { findings, harmonyByWindow, voiceLeadingByWindow, voiceOrder, voiceLeadingUnavailable };
};
