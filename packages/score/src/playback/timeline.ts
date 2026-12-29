import type abcjs from 'abcjs';
import { secondsPerWholeNote, type SynthSequence, type WaterfallNote } from './synth.js';

interface PlaybackTune {
  setUpAudio(): SynthSequence & { tempo?: number };
  millisecondsPerMeasure(bpm?: number): number;
  getBarLength(): number;
  setTiming(): abcjs.NoteTimingEvent[];
  totalTime?: number;
}

export interface PlaybackTimeline {
  notes: (WaterfallNote & { volume?: number })[];
  events: (abcjs.NoteTimingEvent & { time: number })[];
  measures: PlaybackTimeline['events'];
  duration: number;
}

/** The browser oscillator and both browser visualizations consume these same events. */
export function scoreTimeline(tune: abcjs.TuneObject): PlaybackTimeline {
  // abcjs types omit the timing return value and the default audio options.
  const timing = tune as unknown as PlaybackTune;
  const sequence = timing.setUpAudio();
  const scale = secondsPerWholeNote({
    millisecondsPerMeasure: tune.millisecondsPerMeasure(sequence.tempo),
    meterSize: tune.getBarLength(),
  });
  const notes = scale > 0 ? sequence.tracks.flatMap((track, voice) => track.flatMap((event, index) => {
    const { pitch, start, duration, volume } = event;
    if (event.cmd !== 'note' || pitch === undefined || !Number.isInteger(pitch) || pitch < 0 || pitch > 127
      || start === undefined || !Number.isFinite(start) || start < 0
      || duration === undefined || !Number.isFinite(duration) || duration <= 0) return [];
    return [{
      id: `${voice}:${index}`,
      onsetSeconds: start * scale,
      durationSeconds: duration * scale,
      midiPitch: pitch,
      volume,
      voice,
    }];
  })).sort((a, b) => a.onsetSeconds - b.onsetSeconds) : [];
  const events = timing.setTiming()
    .filter((event) => event.type === 'event')
    .map((event) => ({ ...event, time: event.milliseconds / 1000 }));
  const measures = events.filter((event, index) => event.measureStart || index === 0);
  const duration = Math.max(timing.totalTime || 0, (sequence.totalDuration || 0) * scale,
    notes.reduce((end, note) => Math.max(end, note.onsetSeconds + note.durationSeconds), 0));
  return { notes, events, measures, duration };
}
