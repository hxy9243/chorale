import abcjs from 'abcjs';
import { initAbcjsSynth, prepareAbcForEngraving } from './engraving/abcjs.js';

export class ScoreAudioExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScoreAudioExportError';
  }
}

/** Mix one or more abcjs-synthesized AudioBuffers with peak normalization to prevent clipping. */
export function mixAudioBuffers(audioCtx: AudioContext, buffers: AudioBuffer[]): AudioBuffer | null {
  if (!buffers || buffers.length === 0) return null;
  const sampleRate = buffers[0].sampleRate;
  const numberOfChannels = Math.max(...buffers.map((b) => b.numberOfChannels));
  const length = Math.max(...buffers.map((b) => b.length));
  const mixed = audioCtx.createBuffer(numberOfChannels, length, sampleRate);
  for (let ch = 0; ch < numberOfChannels; ch += 1) {
    const mixedData = mixed.getChannelData(ch);
    for (const b of buffers) {
      const chToRead = Math.min(ch, b.numberOfChannels - 1);
      const bData = b.getChannelData(chToRead);
      for (let i = 0; i < bData.length; i += 1) {
        mixedData[i] += bData[i];
      }
    }
  }

  let maxPeak = 0;
  for (let ch = 0; ch < numberOfChannels; ch += 1) {
    const data = mixed.getChannelData(ch);
    for (let i = 0; i < data.length; i += 1) {
      const abs = Math.abs(data[i]);
      if (abs > maxPeak) maxPeak = abs;
    }
  }

  if (maxPeak > 0.99) {
    const scale = 0.95 / maxPeak;
    for (let ch = 0; ch < numberOfChannels; ch += 1) {
      const data = mixed.getChannelData(ch);
      for (let i = 0; i < data.length; i += 1) {
        data[i] *= scale;
      }
    }
  }

  return mixed;
}

/** Encode a Web Audio AudioBuffer as a 16-bit PCM RIFF/WAVE ArrayBuffer. */
export function encodeAudioBufferToWav(buffer: AudioBuffer): ArrayBuffer {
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

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');

  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);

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
}

/** Render canonical ABC notation to a WAV Blob using abcjs playback synthesis. */
export async function renderScoreToWav(abcSource: string): Promise<Blob> {
  if (!abcSource.trim()) {
    throw new ScoreAudioExportError('The score is empty — nothing to export.');
  }
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new ScoreAudioExportError('Audio export is only available in the browser window.');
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
    const tunes = abcjs.renderAbc(container, prepareAbcForEngraving(abcSource));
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
}
