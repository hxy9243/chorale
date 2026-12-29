import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { JSDOM } from 'jsdom';
import {
  DEFAULT_SCORE_ENGRAVING_OPTIONS,
  renderEngravedScore,
  validateScoreAlignment,
} from '@chorale/score/engraving';
import { extractMusicXml, parseMusicXmlForImport } from '@chorale/score/musicxml';

const files = process.argv.slice(2);
if (!files.length) throw new Error('Usage: npm run check:alignment -- [--strict] <score.abc|score.musicxml|score.mxl> [...]');

const strict = files.includes('--strict');
const inputs = files.filter((arg) => arg !== '--strict');
if (!inputs.length) throw new Error('Usage: npm run check:alignment -- [--strict] <score.abc|score.musicxml|score.mxl> [...]');

const dom = new JSDOM('');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
try {
  for (const file of inputs) {
    const container = document.body.appendChild(document.createElement('div'));
    try {
      const bytes = await readFile(file);
      let abc = bytes.toString('utf8');
      let sourceMeasures;
      if (['.xml', '.musicxml', '.mxl'].includes(extname(file).toLowerCase())) {
        const xml = await extractMusicXml(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        const score = new window.DOMParser().parseFromString(xml, 'text/xml');
        const measureCounts = [...score.querySelectorAll('score-partwise > part')].map((part) => part.querySelectorAll(':scope > measure').length);
        sourceMeasures = measureCounts.length ? Math.max(...measureCounts) : score.querySelectorAll('score-timewise > measure').length;
        abc = parseMusicXmlForImport(xml, { cache: false }).abc;
      }
      const tunes = renderEngravedScore(
        container,
        abc,
        { add_classes: true, ...DEFAULT_SCORE_ENGRAVING_OPTIONS },
        { preserveInlineTempo: true },
      );
      if (!tunes.length) throw new Error('No ABC tune to engrave.');
      for (const [index, tune] of tunes.entries()) {
        const result = validateScoreAlignment(tune, { sourceMeasures });
        if (!result.ok || (strict && result.summary.warnings > 0)) process.exitCode = 1;
        console.log(JSON.stringify({
          file,
          tune: index + 1,
          ok: result.ok,
          ...result.summary,
          issues: result.issues,
        }));
      }
    } catch (error) {
      process.exitCode = 1;
      console.error(JSON.stringify({ file, error: error.message }));
    } finally {
      container.remove();
    }
  }
} finally {
  dom.window.close();
  delete globalThis.window;
  delete globalThis.document;
}
