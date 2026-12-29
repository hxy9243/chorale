import assert from 'node:assert/strict';
import test from 'node:test';
import abcjs from 'abcjs';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { buildScoreTiming, prepareAbcWithMap } from '@chorale/score/structure';
import { deleteMeasures, getAbcCompletions, insertMeasures, replaceMeasures, sliceMeasureRange } from '@chorale/score/editing';
import { DEFAULT_SCORE_ENGRAVING_OPTIONS, findStaffBarlineMismatches, hideSyntheticTupletRests, measureHighlightBounds, mountProgressiveScore, parseCompatibleAbc, prepareAbcForEngraving, renderEngravedScore, scanScoreSystems } from '@chorale/score/engraving';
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
  const result = sliceMeasureRange(changed, 2, 2);
  assert.match(result.selectedAbc, /D4/);
  const [tune] = abcjs.parseOnly(result.selectedAbc);
  const [note] = tune.setUpAudio().tracks.flat().filter((event) => event.cmd === 'note');
  assert.equal(note.pitch, 62);
});

test('editing fails closed when compressed rests make the written range ambiguous', () => {
  for (const body of [
    'C4 | Z2 | D4 |]',
    'C4 |\n\nZ2 | D4 |]',
    'C4 |\n  \nX2 | D4 |]',
    'V:1 C4 | Z2 | D4 |]',
  ]) {
    const compressed = abc.replace('C4 | C4 |]', body);
    for (const operation of [
      () => sliceMeasureRange(compressed, 3, 3),
      () => insertMeasures(compressed, 3),
      () => deleteMeasures(compressed, 3, 3),
      () => replaceMeasures(compressed, 3, 3, 'F4 |'),
    ]) assert.throws(operation, { code: 'compressed_multimeasure_rests' });
  }
  const annotated = abc.replace('C4 | C4 |]', '"Z2" C4 | C4 |] % X2');
  assert.doesNotThrow(() => replaceMeasures(annotated, 2, 2, 'F4 |]'));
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

test('engraving preserves authored text and optional inline tempo', () => {
  const source = abc.replace('Library check', 'Exercise A10 Z2')
    .replace('C4 | C4 |]', 'C4 | [Q:1/4=60] "A10" D4 | E4 |] % Z2 A10');
  const prepared = prepareAbcForEngraving(source, { preserveInlineTempo: true });
  assert.equal(prepared, source);
  const [tune] = abcjs.parseOnly(prepared);
  tune.setTiming = () => [];
  assert.ok(Math.abs(scoreTimeline(tune).duration - 10) < .001);
});

test('engraving hides a synthetic tuplet rest after expanded rest bars', () => {
  for (const newline of ['\n', '\r\n', '\r']) {
    const source = abc.replace('C4 | C4 |]', 'Z3 | C4 | (3xCD E2 |]').replaceAll('\n', newline);
    const container = document.createElement('div');
    document.body.appendChild(container);
    try {
      const tunes = abcjs.renderAbc(container, prepareAbcForEngraving(source), { add_classes: true });
      hideSyntheticTupletRests(source, tunes, { engraving: true });
      assert.equal(container.querySelectorAll('.abcjs-rest[visibility="hidden"]').length, 1);
      assert.equal(container.querySelectorAll('.abcjs-note[visibility="hidden"]').length, 0);
    } finally {
      container.remove();
    }
  }
});

test('engraving keeps staves aligned when tuplets contain invisible rests', () => {
  const source = [
    'X:1', 'M:4/4', 'L:1/4', '%%score { T | B }', 'K:C',
    'V:T clef=treble', '(5:4:5 CxDEx | (3:2:3 CxD E2 |]',
    'V:B clef=bass', 'C,4 | C,4 |]',
  ].join('\n');
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    assert.throws(() => abcjs.renderAbc(container, prepareAbcForEngraving(source), { add_classes: true }));
    for (const wrap of [undefined, { preferredMeasuresPerLine: 1 }]) {
      const [tune] = renderEngravedScore(container, source, { add_classes: true, staffwidth: 450, wrap });
      assert.deepEqual(findStaffBarlineMismatches(tune), []);
      assert.equal(container.querySelectorAll('.abcjs-rest[visibility="hidden"]').length, 3);
      assert.equal(container.querySelectorAll('.abcjs-note[visibility="hidden"]').length, 0);
    }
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

test('engraving locks barlines across duration mismatches while validator still reports source bugs', async () => {
  const { validateScoreAlignment } = await import('@chorale/score/engraving');
  const source = [
    'X:1', 'M:4/4', 'L:1/4', '%%score { (T U) | B }', 'K:C',
    'V:T', 'C3 C63/64 |', 'V:U', 'G4 |', 'V:B clef=bass', 'C,4 |',
  ].join('\n');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const options = { add_classes: true, staffwidth: 450 };
  try {
    const [original] = abcjs.renderAbc(container, source, options);
    const [mismatch] = findStaffBarlineMismatches(original);
    assert.equal(mismatch.moved[0].bar, 1);
    const [aligned] = renderEngravedScore(container, source, options);
    assert.deepEqual(findStaffBarlineMismatches(aligned), []);
    const [underfilled] = renderEngravedScore(container, source.replace('C,4', 'C,3 C,/2'), options);
    assert.deepEqual(findStaffBarlineMismatches(underfilled), []);
    const validation = validateScoreAlignment(underfilled);
    assert.equal(validation.ok, false);
    assert.ok(validation.issues.some((issue) => issue.code === 'BAR_DURATION_MISMATCH'));
  } finally {
    container.remove();
  }
});

test('engraving and timing preserve long tuplets and normalize converted clefs and chords', () => {
  const source = [
    'X:1', 'T:(13:12:13 is text here', 'M:12/8', 'L:1/8', 'Q:1/4=120', '%%score { T | B }', 'K:C',
    'V:T clef=treble', '(13:12:13 CDEFGABcdefgx | [xCE]12 |]',
    'V:B clef=bass', 'C,12!ped-up![K:treble] | C12 |]',
  ].join('\n');
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    const [parsed] = parseCompatibleAbc(source);
    parsed.setTiming = () => [];
    const timeline = scoreTimeline(parsed);
    assert.equal(timeline.notes.length, 16);
    assert.ok(Math.abs(timeline.notes.at(-1).onsetSeconds - 3) < .001);
    assert.ok(Math.abs(timeline.duration - 6) < .001);
    const [engraved] = renderEngravedScore(container, source, { add_classes: true, staffwidth: 520 });
    assert.deepEqual(findStaffBarlineMismatches(engraved), []);
    assert.equal(container.querySelectorAll('.abcjs-rest[visibility="hidden"]').length, 1);
    assert.match(container.textContent, /\(13:12:13 is text here/);
  } finally {
    container.remove();
  }
});

test('engraving and timing restore extended tuplets separated by slurs and decorations', () => {
  const source = [
    'X:1', 'M:4/4', 'L:1/4', 'Q:1/4=100', '%%score { T | B }', 'K:C',
    'V:T clef=treble',
    "(19:4:19(!^!c'/4e'/4g'/4c''/4g'/4e'/4c'/4g/4e/4c/4G/4E/4C/4G,/4E,/4C,/4G,,/4E,,/4C,,/4) G3 |",
    'V:B clef=bass',
    'C,4 |',
  ].join('\n');
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    const [parsed] = parseCompatibleAbc(source);
    parsed.setTiming = () => [];
    const timeline = scoreTimeline(parsed);
    const tupletNote = parsed.lines[0].staff[0].voices[0].find((event) => event.startTriplet);
    assert.equal(tupletNote.startTriplet, 19);
    assert.equal(tupletNote.tripletR, 19);
    assert.ok(Math.abs(tupletNote.tripletMultiplier - 4 / 19) < 1e-9);
    assert.ok(timeline.notes.length >= 20);
    const [engraved] = renderEngravedScore(container, source, { add_classes: true, staffwidth: 690 });
    const [v0, v1] = engraved.engraver.staffgroups[0].voices.filter((v) => !v.duplicate);
    assert.ok(Math.abs(v0.durationindex - v1.durationindex) < 0.01);
    assert.deepEqual(findStaffBarlineMismatches(engraved), []);
  } finally {
    container.remove();
  }
});

test('engraving and timing keep staves aligned with trailing grace notes before barlines', () => {
  const source = [
    'X:1', 'M:4/4', 'L:1/4', 'Q:1/4=120', '%%score { T | B }', 'K:C',
    'V:T clef=treble',
    "[d'f']2 T[=c'_e']2{d'e'} | c4 |",
    'V:B clef=bass',
    'x4 | C,4 |',
  ].join('\n');
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    const [parsed] = parseCompatibleAbc(source);
    const phantom = parsed.lines[0].staff[0].voices[0].find((event) => event.rest?.type === 'spacer' && event.gracenotes?.length);
    assert.ok(phantom);
    assert.ok(phantom.duration < 0.001);
    const [engraved] = renderEngravedScore(container, source, { add_classes: true, staffwidth: 690 });
    const [v0, v1] = engraved.engraver.staffgroups[0].voices.filter((v) => !v.duplicate);
    assert.ok(Math.abs(v0.durationindex - v1.durationindex) < 0.001);
    assert.deepEqual(findStaffBarlineMismatches(engraved), []);
  } finally {
    container.remove();
  }
});

test('engraving and timing use active inline meter duration for whole-measure rests', () => {
  const source = [
    'X:1', 'M:2/4', 'L:1/4', '%%score 1 2', 'K:A',
    'V:1', 'z2 ||[M:4/4] z2 d z | z4 |',
    'V:2', 'z2 ||[M:4/4] B4 | A4 |',
  ].join('\n');
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    const [parsed] = parseCompatibleAbc(source);
    const wholeRest = parsed.lines[0].staff[0].voices[0].find((event) => event.rest?.type === 'whole');
    assert.equal(wholeRest.duration, 1);
    const [engraved] = renderEngravedScore(container, source, { add_classes: true, staffwidth: 690 });
    assert.deepEqual(findStaffBarlineMismatches(engraved), []);
  } finally {
    container.remove();
  }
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

test('MusicXML byte limits apply to the inflated manifest and score', async () => {
  const zip = new JSZip();
  zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="check.musicxml"/></rootfiles></container>');
  zip.file('check.musicxml', '<score-partwise>' + ' '.repeat(32_000) + '</score-partwise>');
  const bytes = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
  assert.ok(bytes.byteLength < 1_000);
  await assert.rejects(extractMusicXml(bytes, { maxXmlBytes: 1_000 }), /MusicXML score exceeds/);
  await assert.rejects(extractMusicXml(bytes, { maxContainerBytes: 40 }), /MXL manifest exceeds/);
  await assert.rejects(extractMusicXml('é', { maxXmlBytes: 1 }), /MusicXML score exceeds/);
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

test('browser package shares written measures and validated metadata edits', async () => {
  globalThis.ABCJS = abcjs;
  try {
    const browser = await import('@chorale/score/browser');
    const meter = browser.validateMeter('3/4');
    assert.equal(meter.valid, true);
    const revised = browser.updateAbcHeaderMetadata(abc, { meter: meter.value });
    assert.equal(browser.parseAbcHeaderMetadata(revised).meter, '3/4');
    const { prepared, toOriginalOffset } = browser.prepareAbcWithMap(revised);
    const [tune] = abcjs.parseOnly(prepared);
    const timing = browser.buildScoreTiming(tune, { voiceIdFor: browser.createVoiceResolver(revised, toOriginalOffset) });
    assert.equal(timing.mapping.totalMeasures, 2);
  } finally {
    delete globalThis.ABCJS;
  }
});

test('measure bounds span the complete system staff height', () => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  function graphic(className, x, y, width, height) {
    const element = document.createElementNS(svg.namespaceURI, 'path');
    element.setAttribute('class', className);
    element.getBBox = () => ({ x, y, width, height });
    svg.append(element);
    return element;
  }
  graphic('abcjs-staff abcjs-l1', 12, 150, 100, 0);
  graphic('abcjs-staff abcjs-l1', 12, 270, 100, 0);
  const note = graphic('abcjs-note abcjs-mm4 abcjs-l1', 28, 160, 7, 70);
  const bar = graphic('abcjs-bar abcjs-mm4 abcjs-l1', 64, 155, 1, 104);
  assert.deepEqual(measureHighlightBounds(svg, 4, [note, bar]), { x: 12, y: 150, width: 52, height: 120 });
});

test('MusicXML normalizes pedal discontinue so conversion keeps headers and later parts', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list>
    <score-part id="P1"><part-name>Voice</part-name></score-part>
    <score-part id="P2"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <direction><direction-type><pedal type="start"/></direction-type></direction>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
      <direction><direction-type><pedal type="discontinue"/></direction-type></direction>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`;
  const result = parseMusicXmlForImport(xml, { cache: false });
  assert.match(result.abc, /^M:4\/4$/m);
  assert.match(result.abc, /^L:/m);
  assert.match(result.abc, /^K:/m);
  assert.doesNotMatch(result.warnings.join('\n'), /wrong direction type/i);
  assert.match(result.abc, /V:2/);
});

test('shared engraving defaults wrap long systems evenly', () => {
  const source = abc.replace('C4 | C4 |]', 'C4 | D4 | E4 | F4 | G4 | A4 | B4 | c4 |]');
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    renderEngravedScore(container, source, { add_classes: true, ...DEFAULT_SCORE_ENGRAVING_OPTIONS });
    const systems = scanScoreSystems(container.querySelector('svg'));
    assert.equal(systems.length, 2);
    assert.equal(systems[0].minMeasure, 1);
    assert.equal(systems[0].maxMeasure, 4);
    assert.equal(systems[1].minMeasure, 5);
    assert.equal(systems[1].maxMeasure, 8);
  } finally {
    container.remove();
  }
});

test('MusicXML normalizes compound cautionary accidentals instead of emitting undefined', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>G</step><alter>1</alter><octave>4</octave></pitch><duration>2</duration><type>half</type><accidental>natural-sharp</accidental></note>
      <note><pitch><step>B</step><alter>-1</alter><octave>4</octave></pitch><duration>2</duration><type>half</type><accidental>natural-flat</accidental></note>
    </measure>
  </part>
</score-partwise>`;
  const result = parseMusicXmlForImport(xml, { cache: false });
  assert.doesNotMatch(result.abc, /undefined|defined[A-G]/i);
  assert.match(result.abc, /\^G2/);
  assert.match(result.abc, /_B2/);
});

test('engraving decomposes non-dyadic invisible spacer fractions without warnings', () => {
  const prepared = prepareAbcForEngraving('X:1\nM:4/4\nL:1/4\nK:C\nx5/2 C3/2 | x9/4 C7/4 | x11/16 C53/16 |]');
  assert.match(prepared, /x2x\/ C3\/2/);
  assert.match(prepared, /x2x\/4 C7\/4/);
  assert.match(prepared, /x\/x\/8x\/16/);
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    const [tune] = renderEngravedScore(container, 'X:1\nM:4/4\nL:1/4\nK:C\nV:1\nx5/2 C3/2 | x9/4 C7/4 |\nV:2\nC4 | C4 |', { add_classes: true, ...DEFAULT_SCORE_ENGRAVING_OPTIONS });
    const unrep = (tune.warnings ?? []).filter((w) => /Duration not representable/.test(w));
    assert.deepEqual(unrep, []);
  } finally {
    container.remove();
  }
});

test('engraving preserves whole-bar rest duration across wrapped lines with earlier meter changes', () => {
  const source = [
    'X:1', 'M:4/4', 'L:1/4', '%%score 1 2', 'K:C',
    'V:1', 'z4 | z4 | z4 | z4 | [M:2/4] z2 | [M:4/4] z4 | z4 | z4 |',
    'V:2', 'C4 | D4 | E4 | F4 | [M:2/4] G2 | [M:4/4] A4 | B4 | c4 |',
  ].join('\n');
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    const [engraved] = renderEngravedScore(container, source, { add_classes: true, ...DEFAULT_SCORE_ENGRAVING_OPTIONS });
    assert.deepEqual(findStaffBarlineMismatches(engraved), []);
  } finally {
    container.remove();
  }
});

test('grace notes realize contiguously without leaking accidentals or stealing half of whole notes', () => {
  const source = [
    'X:1', 'M:4/4', 'L:1/4', 'Q:1/4=120', 'K:C',
    '{/d}c2 {d}c4 | {^c}d2 c2 | c4{de} | e4 |]',
  ].join('\n');
  const [tune] = parseCompatibleAbc(source);
  const seq = tune.setUpAudio({ chordsOff: true });
  const notes = seq.tracks[0].filter((e) => e.cmd === 'note');

  // Acciaccatura {/d}c2 is strictly shorter than unslashed appoggiatura {d}c4 and leaves no gap.
  const slashed = notes[0];
  const afterSlashed = notes[1];
  assert.equal(slashed.style, 'grace');
  assert.ok(slashed.duration < 0.05);
  assert.ok(Math.abs(afterSlashed.start - (slashed.start + slashed.duration)) < 1e-6);

  // Unslashed {d}c4 caps at half a beat (0.125 whole), not half the whole note (0.5 whole).
  const appog = notes[2];
  const afterAppog = notes[3];
  assert.equal(appog.style, 'grace');
  assert.ok(Math.abs(appog.duration - 0.125) < 1e-6);
  assert.ok(Math.abs(afterAppog.start - (appog.start + appog.duration)) < 1e-6);

  // Grace accidental {^c} does not leak to later c2 in the same measure.
  const leakGrace = notes.find((n) => n.style === 'grace' && n.pitch === 73);
  const laterC = notes.find((n) => n.start > leakGrace.start + 0.25 && n.start < 2.4);
  assert.equal(laterC.pitch, 72);

  // Trailing grace notes before barline {de} are actually played right before e4 (at 3.5 whole).
  const trailing = notes.filter((n) => n.style === 'grace' && n.start > 2.5 && n.start < 3.5);
  assert.deepEqual(trailing.map((n) => n.pitch), [74, 76]);
  assert.ok(Math.abs((trailing.at(-1).start + trailing.at(-1).duration) - 3.5) < 1e-6);
});

test('trills, mordents, pralltrillers, and turns use diatonic pitches, clamp short notes, and avoid chord doubling', () => {
  const source = [
    'X:1', 'M:4/4', 'L:1/4', 'Q:1/4=120', 'K:C',
    'TE2 TB2 | !turn!E2 !invertedturn!C2 | MC2 PE2 | T[ce]2 |] ',
  ].join('\n');
  const [tune] = parseCompatibleAbc(source);
  const notes = tune.setUpAudio({ chordsOff: true }).tracks[0].filter((e) => e.cmd === 'note');

  // K:C: TE alternates E(64) and F(65), never F#(66); TB alternates B(71) and C(72), never C#(73).
  const te = notes.filter((n) => n.start < 0.5 - 1e-6);
  assert.deepEqual([...new Set(te.map((n) => n.pitch))].sort((a, b) => a - b), [64, 65]);
  const tb = notes.filter((n) => n.start >= 0.5 - 1e-6 && n.start < 1.0 - 1e-6);
  assert.deepEqual([...new Set(tb.map((n) => n.pitch))].sort((a, b) => a - b), [71, 72]);

  // !turn!E => F(65), E(64), D(62), E(64); !invertedturn!C => B(59), C(60), D(62), C(60).
  const turnE = notes.filter((n) => n.start >= 1.0 - 1e-6 && n.start < 1.5 - 1e-6);
  assert.deepEqual(turnE.map((n) => n.pitch), [65, 64, 62, 64]);
  const invTurnC = notes.filter((n) => n.start >= 1.5 - 1e-6 && n.start < 2.0 - 1e-6);
  assert.deepEqual(invTurnC.map((n) => n.pitch), [59, 60, 62, 60]);

  // MC => C(60), B(59), C(60); PE => E(64), F(65), E(64).
  const mordC = notes.filter((n) => n.start >= 2.0 - 1e-6 && n.start < 2.5 - 1e-6);
  assert.deepEqual(mordC.map((n) => n.pitch), [60, 59, 60]);
  const prallE = notes.filter((n) => n.start >= 2.5 - 1e-6 && n.start < 3.0 - 1e-6);
  assert.deepEqual(prallE.map((n) => n.pitch), [64, 65, 64]);

  // Chord trill T[ce]2 trills only top pitch E/F while sustaining C(72) once.
  const chordBar = notes.filter((n) => n.start >= 3.0 - 1e-6);
  const sustainedC = chordBar.filter((n) => n.pitch === 72);
  assert.equal(sustainedC.length, 1);
  assert.ok(Math.abs(sustainedC[0].duration - 0.5) < 1e-6);
  assert.deepEqual([...new Set(chordBar.filter((n) => n.pitch !== 72).map((n) => n.pitch))].sort((a, b) => a - b), [76, 77]);

  // Short-note mordents and trills never produce negative, zero, or overshooting durations.
  const [shortTune] = parseCompatibleAbc('X:1\nM:4/4\nL:1/32\nQ:1/4=120\nK:C\nMc Pc Tc d |]');
  const shortNotes = shortTune.setUpAudio({ chordsOff: true }).tracks[0].filter((e) => e.cmd === 'note');
  for (const n of shortNotes) assert.ok(n.duration > 0, `expected positive duration, got ${n.duration}`);
  const lastEnd = Math.max(...shortNotes.map((n) => n.start + n.duration));
  assert.ok(Math.abs(lastEnd - 4 / 32) < 1e-6);
});

test('preserveInlineTempo keeps SVG tempo labels while keeping audio, tuplets, graces, and cursor aligned', () => {
  const source = [
    'X:1', 'M:2/4', 'L:1/4', 'Q:1/4=100', '%%score { 1 | 2 }', 'K:E',
    'V:1 treble', 'G A/2 [Q:1/4=38]{/^A} (G/4F/4) | (10:8:3G2-[Q:1/4=33] G/4F/4 | E2 |]',
    'V:2 bass', 'E,, B,, | E,, B,, | E,,2 |]',
  ].join('\n');
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    const [tune] = renderEngravedScore(container, source, { add_classes: true }, { preserveInlineTempo: true });
    assert.match(container.textContent ?? '', /38/);
    const timeline = scoreTimeline(tune);
    assert.ok(Number.isFinite(timeline.duration) && timeline.duration > 0);
    const seq = tune.setUpAudio({ chordsOff: true });
    const v1 = seq.tracks[0].filter((e) => e.cmd === 'note');
    const v2 = seq.tracks[1].filter((e) => e.cmd === 'note');
    const end1 = Math.max(...v1.map((n) => n.start + n.duration));
    const end2 = Math.max(...v2.map((n) => n.start + n.duration));
    assert.ok(Math.abs(end1 - end2) < 1e-4, `voice drift: ${end1} vs ${end2}`);
    const grace = v1.find((n) => n.style === 'grace');
    const next = v1[v1.indexOf(grace) + 1];
    assert.ok(Math.abs(next.start - (grace.start + grace.duration)) < 1e-6);
    const mNums = timeline.measures.map((m) => m.measureNumber);
    assert.equal(mNums.length, 3);
    assert.deepEqual(mNums, [0, 1, 2]);
  } finally {
    container.remove();
  }
});

test('inline tempo after decorations or annotations does not split measures into bar_invisible', () => {
  const source = [
    'X:1', 'M:2/4', 'L:1/4', 'Q:1/4=100', '%%score { 1 | 2 }', 'K:E',
    'V:1 treble', '!f![Q:1/4=82]"^sostenuto" F2 | "^ten."[Q:1/4=33] G/2 A/2 !ff![Q:1/4=35] B | E2 |]',
    'V:2 bass', 'E,,2 | E,,2 | E,,2 |]',
  ].join('\n');
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    const [tune] = renderEngravedScore(container, source, { add_classes: true }, { preserveInlineTempo: true });
    const barCounts = {};
    for (const group of tune.engraver?.staffgroups ?? []) {
      for (let vi = 0; vi < group.voices.length; vi++) {
        barCounts[vi] = (barCounts[vi] ?? 0) + group.voices[vi].children.filter((el) => el.type === 'bar').length;
      }
    }
    assert.deepEqual(barCounts, { 0: 3, 1: 3 });
    const timeline = scoreTimeline(tune);
    assert.deepEqual(timeline.measures.map((m) => m.measureNumber), [0, 1, 2]);
    for (const ev of timeline.events) {
      const mms = [...new Set((ev.elements?.flat() ?? []).flatMap((el) => [...(el?.classList ?? [])].filter((c) => /^abcjs-mm\d+$/.test(c)).map((c) => Number(c.slice(8)))))];
      for (const mm of mms) assert.equal(mm, ev.measureNumber);
    }
    assert.match(container.textContent ?? '', /82/);
    assert.match(container.textContent ?? '', /33/);
    assert.match(container.textContent ?? '', /35/);
  } finally {
    container.remove();
  }
});

test('partial-tie chord with grace note preserves untied chord tone duration', () => {
  const source = ['X:1', 'M:4/4', 'L:1/4', 'Q:1/4=120', 'K:C', '{/d}[CE-] [CE] c2 |]'].join('\n');
  const [tune] = parseCompatibleAbc(source);
  const notes = tune.setUpAudio({ chordsOff: true }).tracks[0].filter((e) => e.cmd === 'note');
  const grace = notes.find((n) => n.style === 'grace');
  const cNote = notes.find((n) => n.style !== 'grace' && n.pitch === 60 && n.start < 0.25);
  const eNote = notes.find((n) => n.style !== 'grace' && n.pitch === 64 && n.start < 0.25);
  assert.ok(grace && cNote && eNote);
  assert.ok(Math.abs((cNote.start + cNote.duration) - 0.25) < 1e-6);
  assert.ok(Math.abs((eNote.start + eNote.duration) - 0.5) < 1e-6);
});

test('trailing grace on tied note, grace before rest, and inline clef octave reset all realize cleanly', () => {
  // Trailing grace on tied note: c2- c2{de} | e4 |]
  const [tiedTune] = parseCompatibleAbc('X:1\nM:4/4\nL:1/4\nQ:1/4=120\nK:C\nc2- c2{de} | e4 |]');
  const tiedNotes = tiedTune.setUpAudio({ chordsOff: true }).tracks[0].filter((e) => e.cmd === 'note');
  const tiedGraces = tiedNotes.filter((n) => n.style === 'grace');
  assert.deepEqual(tiedGraces.map((n) => n.pitch), [74, 76]);
  assert.ok(Math.abs((tiedGraces.at(-1).start + tiedGraces.at(-1).duration) - 1.0) < 1e-6);

  // Grace note before a rest (both at start and after a note).
  const [restTune] = parseCompatibleAbc('X:1\nM:4/4\nL:1/4\nQ:1/4=120\nK:C\n{/d}z2 c2 | c2 {/e}z2 |]');
  const restNotes = restTune.setUpAudio({ chordsOff: true }).tracks[0].filter((e) => e.cmd === 'note');
  const restGraces = restNotes.filter((n) => n.style === 'grace');
  assert.deepEqual(restGraces.map((n) => n.pitch), [74, 76]);
  assert.ok(Math.abs(restGraces[0].start - 0) < 1e-6);
  assert.ok(Math.abs(restGraces[1].start - 1.5) < 1e-6);

  // Inline [K:treble] resets [K:treble-8] transposition for subsequent grace notes.
  const [clefTune] = parseCompatibleAbc('X:1\nM:4/4\nL:1/4\nQ:1/4=120\nK:C treble-8\n{/d}c2 [K:C treble] {/d}c2 |]');
  const clefNotes = clefTune.setUpAudio({ chordsOff: true }).tracks[0].filter((e) => e.cmd === 'note');
  const clefGraces = clefNotes.filter((n) => n.style === 'grace');
  assert.deepEqual(clefGraces.map((n) => n.pitch), [62, 74]);
});

test('hoists inline key/tempo fields past prefixes, normalizes grace closing slurs, and resolves tuplets safely', () => {
  const source = [
    'X:1', 'M:4/4', 'L:1/4', 'Q:1/4=100', '%%score { 1 | 2 }', 'K:C',
    'V:1 treble', '!p![Q:1/4=55]"^sehr breit"[Q:1/4=55] C2 !<)![K:treble] ({GA)} | (9:8:2x/16[K:treble] [Gg]/ (3x/ D, C,3/2 E2 |]',
    'V:2 bass', 'C,4 | C,4 |]',
  ].join('\n');
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    const [tune] = renderEngravedScore(container, source, { add_classes: true }, { preserveInlineTempo: true });
    let invisible = 0;
    for (const group of tune.engraver?.staffgroups ?? []) {
      for (const voice of group.voices ?? []) {
        invisible += voice.children.filter((el) => el.type === 'bar' && el.abcelem?.type === 'bar_invisible').length;
      }
    }
    assert.equal(invisible, 0);
    const seq = tune.setUpAudio({ chordsOff: true });
    const badNotes = seq.tracks.flat().filter((e) => e.cmd === 'note' && (!Number.isFinite(e.duration) || e.duration <= 0));
    assert.equal(badNotes.length, 0);
  } finally {
    container.remove();
  }
});

test('clamps sub-128th tuplet notes for engraving before wrap without crashing createBeam', () => {
  const source = [
    'X:1', 'M:9/8', 'L:1/4', 'Q:1/4=100', 'K:F',
    '!p! A3-"_cresc." A- A/4(7:16:7(A/64=B/64^c/64d/64e/64f/64g/64) | a3- a- a/4!<(!(7:16:7(a/64=b/64^c\'/64d\'/64e\'/64f\'/64g\'/64)!<)! |]',
  ].join('\n');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const svgProto = window.SVGElement.prototype;
  const hadGetBBox = 'getBBox' in svgProto;
  const prevGetBBox = svgProto.getBBox;
  svgProto.getBBox = () => ({ x: 0, y: 0, width: 10, height: 10 });
  try {
    const [tune] = renderEngravedScore(
      container,
      source,
      { add_classes: true, oneSvgPerLine: true, ...DEFAULT_SCORE_ENGRAVING_OPTIONS },
      { preserveInlineTempo: true },
    );
    assert.ok(tune);
    const tupletStarts = tune.lines.flatMap((l) => (l.staff ?? []).flatMap((s) => (s.voices ?? []).flatMap((v) => v.filter((e) => e.startTriplet))));
    assert.equal(tupletStarts.length, 2);
    for (const ev of tupletStarts) {
      assert.equal(ev.duration, 1 / 128);
      assert.ok(Math.abs(ev.tripletMultiplier - 8 / 7) < 1e-6, `expected 8/7, got ${ev.tripletMultiplier}`);
    }
    const seq = tune.setUpAudio({ chordsOff: true });
    const notes = seq.tracks[0].filter((e) => e.cmd === 'note');
    const bad = notes.filter((e) => !Number.isFinite(e.duration) || e.duration <= 0);
    assert.equal(bad.length, 0);
    assert.equal(notes.length, 16);
  } finally {
    if (hadGetBBox) svgProto.getBBox = prevGetBBox;
    else delete svgProto.getBBox;
    container.remove();
  }
});

test('collapses rest-only chords, hoists shortcut decorations before inline fields, strips cross-bar glissandos, and splits oversized tuplet rests', () => {
  const source = [
    'X:1', 'M:4/4', 'L:1/4', 'Q:1/4=100', '%%score { 1 | 2 }', 'K:C',
    'U:S=!segno!', 'U:O=!coda!',
    'V:1 treble',
    '[xx] [xxx]/2 x/2 [xx]2 | S"^III"[Q:1/4=120] C2 !~(!D2 | !~)!E2 !~(!F/!~)!G/ F | (3 G/8 z8 G/8 |]',
    'V:2 bass',
    'C,4 | C,4 | C,4 | C,4 |]',
  ].join('\n');
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    const [tune] = renderEngravedScore(container, source, { add_classes: true }, { preserveInlineTempo: true });
    let invisible = 0;
    for (const group of tune.engraver?.staffgroups ?? []) {
      for (const voice of group.voices ?? []) {
        invisible += voice.children.filter((el) => el.type === 'bar' && el.abcelem?.type === 'bar_invisible').length;
      }
    }
    assert.equal(invisible, 0);
  } finally {
    container.remove();
  }
});

test('MusicXML closes unclosed part-group tags before part-list ends', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <part-group type="start" number="1"><group-symbol>brace</group-symbol></part-group>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`;
  const result = parseMusicXmlForImport(xml, { cache: false });
  assert.match(result.abc, /C4/);
});

test('preserves barlines with percent in quoted chords, drops {x}/{/xx} grace rests, strips undefined accidentals, and repairs split/unopened grace braces', () => {
  const source = [
    'X:1', 'M:4/4', 'L:1/4', 'Q:1/4=100', '%%score { 1 | 2 }', 'K:C',
    'V:1 treble',
    '"Cii%65" C2 D2 | ({=e} d\' d\'/4){x}b/4{x}g/4{x}e/4 (g/f/- f/4e/d/4) | TG4{FG | F2 c2{Bc) |(B} f4 |',
    'V:1 treble',
    'C{/xx}D{/xxxx}undefinedE F | "_dim."ab} c4 |',
    'V:2 bass',
    'C,4 | C,4 | C,4 | C,4 | C,4 | C,4 | C,4 |]',
  ].join('\n');
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    const [tune] = renderEngravedScore(container, source, { add_classes: true });
    const barCounts = [];
    for (const group of tune.engraver?.staffgroups ?? []) {
      for (let vi = 0; vi < group.voices.length; vi++) {
        barCounts[vi] = (barCounts[vi] ?? 0) + group.voices[vi].children.filter((el) => el.type === 'bar').length;
      }
    }
    assert.equal(new Set(barCounts).size, 1);
    assert.match(container.textContent ?? '', /Cii％65/);
    const seq = tune.setUpAudio({ chordsOff: true });
    const maxEnd = Math.max(...seq.tracks[0].filter((e) => e.cmd === 'note').map((n) => n.start + n.duration));
    const v2End = Math.max(...seq.tracks[1].filter((e) => e.cmd === 'note').map((n) => n.start + n.duration));
    assert.ok(Math.abs(maxEnd - v2End) < 0.01, `expected aligned end, got ${maxEnd} vs ${v2End}`);
  } finally {
    container.remove();
  }
});

test('MusicXML emits per-voice MIDI program numbers and progressive rendering preserves them with synced tempo', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1">
      <part-name>Violin 1</part-name>
      <midi-instrument id="P1-I1"><midi-channel>1</midi-channel><midi-program>41</midi-program></midi-instrument>
    </score-part>
    <score-part id="P2">
      <part-name>Violoncello</part-name>
      <midi-instrument id="P2-I1"><midi-channel>2</midi-channel><midi-program>43</midi-program></midi-instrument>
    </score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`;
  const imported = parseMusicXmlForImport(xml, { cache: false });
  assert.match(imported.abc, /^%%MIDI program 40$/m);
  assert.match(imported.abc, /^%%MIDI program 42$/m);

  const v1Lines = Array.from({ length: 16 }, (_, s) => {
    const tempo = s === 2 ? '[Q:1/4=240]' : '';
    return `${tempo}!>(! C4 | D4 | E4 | F4!>)! | %${(s + 1) * 4}`;
  }).join('\n');
  const v2Lines = Array.from({ length: 16 }, (_, s) => `C,4 | D,4 | E,4 | F,4 | %${(s + 1) * 4}`).join('\n');
  const progAbc = [
    'X:1', 'T:Quartet', '%%score [ 1 2 ]', 'L:1/4', 'Q:1/4=120', 'M:4/4', 'I:linebreak $', 'K:C',
    'V:1 treble nm="Violin 1"', '%%MIDI program 40',
    'V:2 bass nm="Violoncello"', '%%MIDI program 42',
    'V:1', v1Lines, 'V:2', v2Lines,
  ].join('\n');

  const container = document.createElement('div');
  document.body.appendChild(container);
  const svgProto = window.SVGElement.prototype;
  const hadGetBBox = 'getBBox' in svgProto;
  const prevGetBBox = svgProto.getBBox;
  svgProto.getBBox = () => ({ x: 0, y: 0, width: 690, height: 180 });
  try {
    const prog = mountProgressiveScore(container, progAbc, {
      systemsPerChunk: 4,
      initialChunks: 1,
      minSystemsForProgressive: 8,
      minChars: 100,
      engravingOptions: { preserveInlineTempo: true },
      renderOptions: { add_classes: true, oneSvgPerLine: true, staffwidth: 690 },
    });
    assert.ok(prog);
    const trackPrograms = prog.timeline.audio.tracks.map((track) => track.find((e) => e.cmd === 'program')?.instrument);
    assert.deepEqual(trackPrograms, [40, 42]);
    assert.ok(Math.abs(prog.timeline.duration - 128) < 0.05, `expected ~128s, got ${prog.timeline.duration}`);
    assert.equal(prog.timeline.measures.length, 64);
    prog.disconnect();
  } finally {
    if (hadGetBBox) svgProto.getBBox = prevGetBBox;
    else delete svgProto.getBBox;
    container.remove();
  }
});
