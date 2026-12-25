import assert from 'node:assert/strict';
import test from 'node:test';
import abcjs from 'abcjs';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { buildScoreTiming, prepareAbcWithMap } from '@chorale/score/structure';
import { getAbcCompletions, replaceMeasures, sliceMeasureRange } from '@chorale/score/editing';
import { prepareAbcForEngraving, scanScoreSystems } from '@chorale/score/engraving';
import { scoreTimeline } from '@chorale/score/playback';
import { indexNoteWindow, pianoKeys, visibleNotes } from '@chorale/score/waterfall';
import { exportToMusicXml, extractMusicXml, parseMusicXmlForImport } from '@chorale/score/musicxml';
import { generateScorePdfHtml } from '@chorale/score/print';
import { ScoreVideoTimeline } from '@chorale/score/video';

const abc = 'X:1\nT:Library check\nM:4/4\nL:1/4\nQ:1/4=120\nK:C\nC4 | C4 |]';
const { window } = new JSDOM('');
globalThis.window = window;
globalThis.document = window.document;
test.after(() => {
  window.close();
  delete globalThis.window;
  delete globalThis.document;
});

test('structure maps a pickup to written measure zero', () => {
  const { prepared } = prepareAbcWithMap(abc.replace('C4 |', 'C |'));
  const [tune] = abcjs.parseOnly(prepared);
  assert.equal(buildScoreTiming(tune).mapping.firstMeasureNumber, 0);
});

test('editing completes a decoration and replaces the specified bar', () => {
  assert.equal(getAbcCompletions('!fer', 4).items[0].insert, '!fermata!');
  const changed = replaceMeasures(abc, 2, 2, 'D4 |]');
  assert.match(sliceMeasureRange(changed, 1, 1).selectedAbc, /C4/);
  assert.match(sliceMeasureRange(changed, 2, 2).selectedAbc, /D4/);
});

test('engraving prepares score text and identifies the rendered system', () => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    abcjs.renderAbc(container, prepareAbcForEngraving(abc), { add_classes: true });
    const systems = scanScoreSystems(container.querySelector('svg'));
    assert.equal(systems.length, 1);
    assert.equal(systems[0].minMeasure, 1);
    assert.equal(systems[0].maxMeasure, 2);
  } finally {
    container.remove();
  }
});

test('playback emits stable note identities and score-time seconds', () => {
  const [tune] = abcjs.parseOnly(abc);
  tune.setTiming = () => [];
  const timeline = scoreTimeline(tune);
  assert.deepEqual(timeline.notes.map((note) => note.midiPitch), [60, 60]);
  assert.ok(Math.abs(timeline.notes[1].onsetSeconds - 2) < .001);
  assert.ok(Math.abs(timeline.duration - 4) < .001);
  assert.notEqual(timeline.notes[0].id, timeline.notes[1].id);
});

test('waterfall lays out a piano key and selects the visible note window', () => {
  const note = { id: '0:0', midiPitch: 60, voice: 0, onsetSeconds: 1, durationSeconds: 2 };
  assert.ok(pianoKeys([note]).some((key) => key.midiPitch === 60));
  const index = indexNoteWindow([note]);
  assert.deepEqual(visibleNotes(index, 2), [note]);
  assert.deepEqual(visibleNotes(index, 4), []);
});

test('MusicXML imports the MXL rootfile and preserves pitch on re-export', async () => {
  const xml = exportToMusicXml({ abcSource: abc });
  const zip = new JSZip();
  zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="scores/check.musicxml"/></rootfiles></container>');
  zip.file('decoy.xml', '<other/>');
  zip.file('scores/check.musicxml', xml);
  const extracted = await extractMusicXml(await zip.generateAsync({ type: 'arraybuffer' }));
  assert.equal(extracted, xml);
  const imported = parseMusicXmlForImport(extracted);
  const roundTrip = exportToMusicXml({ abcSource: imported.abc });
  const score = new window.DOMParser().parseFromString(roundTrip, 'application/xml');
  assert.deepEqual([...score.querySelectorAll('note pitch step')].map((step) => step.textContent), ['C', 'C']);
});

test('print includes engraved systems and escapes annotation text', () => {
  const html = generateScorePdfHtml({
    abcSource: abc,
    annotations: [{ id: '1', kind: 'explanation', span: { startMeasure: 1, endMeasure: 1 }, label: 'Held <note>', body: '' }],
  });
  assert.match(html, /<svg/);
  assert.match(html, /Held &lt;note&gt;/);
  assert.match(html, /@page/);
});

test('video maps a frame through intro, score, and outro phases', () => {
  const timeline = new ScoreVideoTimeline({ introDurationSec: 1, scoreDurationSec: 4, outroDurationSec: 1 });
  assert.equal(timeline.getFrameState(0.5).phase, 'intro');
  assert.equal(timeline.getFrameState(2).scoreState.scoreTimeSec, 1);
  assert.equal(timeline.getFrameState(5.5).phase, 'outro');
});
