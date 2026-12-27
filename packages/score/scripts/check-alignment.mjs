import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { JSDOM } from 'jsdom';
import { findStaffBarlineMismatches, renderEngravedScore } from '@chorale/score/engraving';
import { extractMusicXml, parseMusicXmlForImport } from '@chorale/score/musicxml';
import { buildScoreTiming } from '@chorale/score/structure';

const files = process.argv.slice(2);
if (!files.length) throw new Error('Usage: npm run check:alignment -- <score.abc|score.musicxml|score.mxl> [...]');

const dom = new JSDOM('');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
try {
  for (const file of files) {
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
        abc = parseMusicXmlForImport(xml).abc;
      }
      const tunes = renderEngravedScore(container, abc, { add_classes: true, staffwidth: 690 });
      if (!tunes.length) throw new Error('No ABC tune to engrave.');
      for (const [index, tune] of tunes.entries()) {
        const mismatches = findStaffBarlineMismatches(tune);
        const parsedMeasures = buildScoreTiming(tune).measures.length;
        const measureCountMismatch = sourceMeasures !== undefined && parsedMeasures !== sourceMeasures;
        if (mismatches.length || measureCountMismatch) process.exitCode = 1;
        console.log(JSON.stringify({ file, tune: index + 1, sourceMeasures, parsedMeasures, measureCountMismatch,
          parserWarnings: tune.warnings?.length ?? 0, mismatches }));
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
