import abcjs from 'abcjs';
import { initAbcjsSynth, prepareAbcForPlayback } from '../utils/abcAudio';
import { mixAudioBuffers } from './scoreVideoRecorder';

export class ScoreAudioExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScoreAudioExportError';
  }
}

/** Encode a Web Audio AudioBuffer as a 16-bit PCM RIFF/WAVE ArrayBuffer. */
export const encodeAudioBufferToWav = (buffer: AudioBuffer): ArrayBuffer => {
  const numChannels = Math.max(1, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;

  const wav = new ArrayBuffer(44 + dataSize);
  const view = new DataView(wav);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  // RIFF header
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');

  // fmt chunk
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample

  // data chunk
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch += 1) {
    channels.push(buffer.getChannelData(ch));
  }

  let offset = 44;
  for (let frame = 0; frame < numFrames; frame += 1) {
    for (let ch = 0; ch < numChannels; ch += 1) {
      const sample = Math.max(-1, Math.min(1, channels[ch][frame] ?? 0));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return wav;
};

/** Render canonical ABC notation to a WAV Blob using abcjs playback synthesis. */
export const renderScoreToWav = async (abcSource: string): Promise<Blob> => {
  if (!abcSource.trim()) {
    throw new ScoreAudioExportError('The score is empty — nothing to export.');
  }
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new ScoreAudioExportError('Audio export is only available in the app window.');
  }
  const AudioCtx: typeof AudioContext | undefined =
    window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx || !(abcjs as unknown as { synth?: { CreateSynth?: unknown } }).synth?.CreateSynth) {
    throw new ScoreAudioExportError('Audio synthesis is not supported in this environment.');
  }

  const container = document.createElement('div');
  container.style.position = 'fixed';
  container.style.left = '-9999px';
  container.style.top = '-9999px';
  container.style.visibility = 'hidden';
  document.body.appendChild(container);

  let audioContext: AudioContext | null = null;
  try {
    const tunes = abcjs.renderAbc(container, prepareAbcForPlayback(abcSource));
    const tune = tunes?.[0];
    if (!tune) {
      throw new ScoreAudioExportError('The score could not be rendered for audio export.');
    }

    audioContext = new AudioCtx();
    const createSynth = new (abcjs as unknown as { synth: { CreateSynth: new () => any } }).synth.CreateSynth();
    await initAbcjsSynth(createSynth, {
      visualObj: tune,
      audioContext,
      soundFontVolumeMultiplier: 0.8,
    });
    await createSynth.prime();

    const rawBuffers: AudioBuffer[] = createSynth.audioBuffers?.length
      ? createSynth.audioBuffers
      : (createSynth.getAudioBuffer?.() ? [createSynth.getAudioBuffer()] : []);
    const mixed = rawBuffers.length ? mixAudioBuffers(audioContext, rawBuffers) : null;
    if (!mixed || mixed.length === 0) {
      throw new ScoreAudioExportError('Audio synthesis produced no audio output.');
    }

    return new Blob([encodeAudioBufferToWav(mixed)], { type: 'audio/wav' });
  } finally {
    container.remove();
    if (audioContext && typeof audioContext.close === 'function') {
      void audioContext.close().catch(() => {});
    }
  }
};
