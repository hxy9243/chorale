import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import {
  DEFAULT_SCORE_ENGRAVING_OPTIONS,
  renderEngravedScore,
  validateScoreAlignment,
} from '@chorale/score/engraving';
import { normalizeMusicXmlBarlines, parseMusicXmlForImport } from '@chorale/score/musicxml';

function withDom(run) {
  const dom = new JSDOM('');
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  try {
    return run(dom.window.document);
  } finally {
    dom.window.close();
    if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow);
    else delete globalThis.window;
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc);
    else delete globalThis.document;
  }
}

const VOLTA_PART1_ONLY_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>RH</part-name></score-part>
    <score-part id="P2"><part-name>LH</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <barline location="left">
        <bar-style>heavy-light</bar-style>
        <repeat direction="forward"/>
      </barline>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="2">
      <barline location="left">
        <ending number="1" type="start" default-y="30">1.</ending>
      </barline>
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>4</duration><type>whole</type></note>
      <barline location="right">
        <bar-style>light-heavy</bar-style>
        <ending number="1" type="stop"/>
        <repeat direction="backward"/>
      </barline>
    </measure>
    <measure number="X1">
      <barline location="left">
        <ending number="2" type="start" default-y="30">2.</ending>
      </barline>
      <note><pitch><step>E</step><octave>5</octave></pitch><duration>4</duration><type>whole</type></note>
      <barline location="right">
        <ending number="2" type="discontinue"/>
      </barline>
    </measure>
    <measure number="3">
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><type>whole</type></note>
      <barline location="right"><bar-style>light-heavy</bar-style></barline>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>F</sign><line>4</line></clef>
      </attributes>
      <barline location="left">
        <bar-style>heavy-light</bar-style>
        <repeat direction="forward"/>
      </barline>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>G</step><octave>2</octave></pitch><duration>4</duration><type>whole</type></note>
      <barline location="right">
        <bar-style>light-heavy</bar-style>
        <repeat direction="backward"/>
      </barline>
    </measure>
    <measure number="X1">
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="3">
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note>
      <barline location="right"><bar-style>light-heavy</bar-style></barline>
    </measure>
  </part>
</score-partwise>`;

test('validateScoreAlignment flags missing volta endings and repeat drift across voices', () => {
  const brokenAbc = [
    'X:1',
    'T:Volta Mismatch',
    '%%score 1 2',
    'L:1/4',
    'M:4/4',
    'K:C',
    'V:1 treble',
    '|: c4 |1 d4 :|2 e4 || c4 |]',
    'V:2 bass',
    '|: C4 | G,4 :| C4 | C4 |]',
  ].join('\n');

  withDom((document) => {
    const target = document.body.appendChild(document.createElement('div'));
    const [tune] = renderEngravedScore(target, brokenAbc, { add_classes: true, ...DEFAULT_SCORE_ENGRAVING_OPTIONS });
    const result = validateScoreAlignment(tune, { sourceMeasures: 4 });
    assert.equal(result.ok, false);
    const codes = new Set(result.issues.map((issue) => issue.code));
    assert.ok(codes.has('VOLTA_MISMATCH'), `expected VOLTA_MISMATCH, got ${[...codes]}`);
    assert.ok(codes.has('REPEAT_EXPANSION_DRIFT'), `expected REPEAT_EXPANSION_DRIFT, got ${[...codes]}`);
  });
});

test('validateScoreAlignment does not false-positive PLAYBACK_OVERRUN on multi-pass repeats or ped warnings', () => {
  const threePassAbc = [
    'X:1',
    'T:Three Pass Strophic',
    '%%score 1 2',
    'L:1/4',
    'M:3/4',
    'K:C',
    'V:1 treble',
    '|: c3 |1 d3 :|2 e3 :|3 f3 || g3 |]',
    'V:2 bass',
    '|: !ped! C,3!ped-up! |1 G,,3 :|2 C,3 :|3 F,,3 || C,3 |]',
  ].join('\n');

  withDom((document) => {
    const target = document.body.appendChild(document.createElement('div'));
    const [tune] = renderEngravedScore(target, threePassAbc, { add_classes: true, ...DEFAULT_SCORE_ENGRAVING_OPTIONS });
    const result = validateScoreAlignment(tune, { sourceMeasures: 5 });
    assert.ok(!result.issues.some((issue) => issue.code === 'PLAYBACK_OVERRUN'), JSON.stringify(result.issues));
    assert.equal(result.summary.errorParserWarnings, 0);
  });
});

test('normalizeMusicXmlBarlines propagates volta endings from Part 1 to sibling parts', () => {
  withDom((document) => {
    const normalized = normalizeMusicXmlBarlines(VOLTA_PART1_ONLY_XML);
    const doc = new window.DOMParser().parseFromString(normalized, 'text/xml');
    const p2Measures = [...doc.querySelectorAll('part#P2 > measure')];
    const p2M2Endings = [...p2Measures[1].querySelectorAll('barline ending')];
    const p2MX1Endings = [...p2Measures[2].querySelectorAll('barline ending')];
    assert.equal(p2M2Endings.length, 2);
    assert.equal(p2MX1Endings.length, 2);

    const { abc } = parseMusicXmlForImport(VOLTA_PART1_ONLY_XML, { cache: false });
    const target = document.body.appendChild(document.createElement('div'));
    const [tune] = renderEngravedScore(target, abc, { add_classes: true, ...DEFAULT_SCORE_ENGRAVING_OPTIONS });
    const result = validateScoreAlignment(tune, { sourceMeasures: 4 });
    assert.equal(result.ok, true, JSON.stringify(result.issues));
  });
});

test('validateScoreAlignment flags missing repeat barlines and duration mismatches', () => {
  const brokenAbc = [
    'X:1',
    'T:Repeat And Duration Mismatch',
    '%%score 1 2',
    'L:1/4',
    'M:4/4',
    'K:C',
    'V:1 treble',
    '|: c4 | d4 :| e4 |]',
    'V:2 bass',
    'C4 | G,3 | C4 |]',
  ].join('\n');

  withDom((document) => {
    const target = document.body.appendChild(document.createElement('div'));
    const [tune] = renderEngravedScore(target, brokenAbc, { add_classes: true, ...DEFAULT_SCORE_ENGRAVING_OPTIONS });
    const result = validateScoreAlignment(tune, { sourceMeasures: 3 });
    assert.equal(result.ok, false);
    const codes = new Set(result.issues.map((issue) => issue.code));
    assert.ok(codes.has('REPEAT_MISMATCH'), `expected REPEAT_MISMATCH, got ${[...codes]}`);
    assert.ok(codes.has('BAR_DURATION_MISMATCH'), `expected BAR_DURATION_MISMATCH, got ${[...codes]}`);
  });
});

test('normalizeMusicXmlDirections collapses embedded newlines inside lyric text', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Voice</part-name></score-part>
    <score-part id="P2"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><lyric number="1"><text>1.\n  Fern</text></lyric></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><lyric number="1"><text>und</text></lyric></note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>G</step><octave>2</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`;
  withDom((document) => {
    const { abc } = parseMusicXmlForImport(xml, { cache: false });
    const target = document.body.appendChild(document.createElement('div'));
    const [tune] = renderEngravedScore(target, abc, { add_classes: true, ...DEFAULT_SCORE_ENGRAVING_OPTIONS });
    const result = validateScoreAlignment(tune, { sourceMeasures: 2 });
    assert.equal(result.ok, true, JSON.stringify(result.issues));
  });
});
