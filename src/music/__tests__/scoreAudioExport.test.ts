import { describe, expect, it } from 'vitest';
import { encodeAudioBufferToWav, renderScoreToWav, ScoreAudioExportError } from '../scoreAudioExport';

const makeBuffer = (channels: number[][], sampleRate = 44100): AudioBuffer => ({
  sampleRate,
  numberOfChannels: channels.length,
  length: channels[0]?.length ?? 0,
  duration: (channels[0]?.length ?? 0) / sampleRate,
  getChannelData: (ch: number) => new Float32Array(channels[ch] ?? []),
}) as unknown as AudioBuffer;

const readAscii = (view: DataView, offset: number, length: number): string => {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
};

describe('encodeAudioBufferToWav', () => {
  it('writes a valid 16-bit PCM RIFF/WAVE header and interleaved stereo samples', () => {
    const buffer = makeBuffer(
      [
        [0, 1, -1, 1.5],
        [0.5, -0.5, -1.5, 0],
      ],
      48000,
    );
    const wav = encodeAudioBufferToWav(buffer);
    const view = new DataView(wav);

    expect(wav.byteLength).toBe(44 + 4 * 2 * 2);
    expect(readAscii(view, 0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + 16);
    expect(readAscii(view, 8, 4)).toBe('WAVE');
    expect(readAscii(view, 12, 4)).toBe('fmt ');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(2); // stereo
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint16(34, true)).toBe(16); // bits per sample
    expect(readAscii(view, 36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(16);

    // Frame 0: L=0, R=0.5
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(Math.trunc(0.5 * 0x7fff));
    // Frame 1: L=1.0, R=-0.5
    expect(view.getInt16(48, true)).toBe(0x7fff);
    expect(view.getInt16(50, true)).toBe(Math.trunc(-0.5 * 0x8000));
    // Frame 2: L=-1.0, R=-1.5 (clamped to -1.0)
    expect(view.getInt16(52, true)).toBe(-0x8000);
    expect(view.getInt16(54, true)).toBe(-0x8000);
    // Frame 3: L=1.5 (clamped to 1.0), R=0
    expect(view.getInt16(56, true)).toBe(0x7fff);
    expect(view.getInt16(58, true)).toBe(0);
  });

  it('encodes mono buffers correctly', () => {
    const buffer = makeBuffer([[0, 0.25, -0.25]], 22050);
    const wav = encodeAudioBufferToWav(buffer);
    const view = new DataView(wav);

    expect(wav.byteLength).toBe(44 + 3 * 2);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(22050);
    expect(view.getUint32(40, true)).toBe(6);
  });
});

describe('renderScoreToWav', () => {
  it('throws a clear error for empty ABC source', async () => {
    await expect(renderScoreToWav('   ')).rejects.toBeInstanceOf(ScoreAudioExportError);
    await expect(renderScoreToWav('')).rejects.toThrow('empty');
  });
});
