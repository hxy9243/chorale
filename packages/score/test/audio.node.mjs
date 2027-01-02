import assert from 'node:assert/strict';
import test from 'node:test';
import { ScoreAudioExportError, encodeAudioBufferToWav, mixAudioBuffers, renderScoreToWav } from '../dist/audio.mjs';

const makeBuffer = (channels, sampleRate = 44100) => ({
  sampleRate,
  numberOfChannels: channels.length,
  length: channels[0]?.length ?? 0,
  duration: (channels[0]?.length ?? 0) / sampleRate,
  getChannelData: (ch) => Float32Array.from(channels[ch] ?? []),
});

const readAscii = (view, offset, length) =>
  Array.from({ length }, (_, i) => String.fromCharCode(view.getUint8(offset + i))).join('');

test('encodeAudioBufferToWav writes a valid 16-bit PCM stereo WAV header and samples', () => {
  const wav = encodeAudioBufferToWav(makeBuffer([[0, 1, -1, 1.5], [0.5, -0.5, -1.5, 0]], 48000));
  const view = new DataView(wav);
  assert.equal(wav.byteLength, 44 + 16);
  assert.equal(readAscii(view, 0, 4), 'RIFF');
  assert.equal(view.getUint32(4, true), 52);
  assert.equal(readAscii(view, 8, 4), 'WAVE');
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(view.getUint32(24, true), 48000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(readAscii(view, 36, 4), 'data');
  assert.equal(view.getUint32(40, true), 16);
  assert.equal(view.getInt16(44, true), 0);
  assert.equal(view.getInt16(48, true), 0x7fff);
  assert.equal(view.getInt16(52, true), -0x8000);
  assert.equal(view.getInt16(54, true), -0x8000);
  assert.equal(view.getInt16(56, true), 0x7fff);
});

test('mixAudioBuffers sums and normalizes peaks above 0.99', () => {
  const ctx = {
    createBuffer(numberOfChannels, length, sampleRate) {
      const data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
      return { sampleRate, numberOfChannels, length, getChannelData: (ch) => data[ch] };
    },
  };
  const mixed = mixAudioBuffers(ctx, [makeBuffer([[0.8, -0.8]]), makeBuffer([[0.8, -0.8]])]);
  assert.ok(mixed);
  assert.ok(Math.abs(mixed.getChannelData(0)[0] - 0.95) < 1e-5);
  assert.ok(Math.abs(mixed.getChannelData(0)[1] + 0.95) < 1e-5);
});

test('renderScoreToWav rejects empty ABC source', async () => {
  await assert.rejects(() => renderScoreToWav('   '), ScoreAudioExportError);
});
