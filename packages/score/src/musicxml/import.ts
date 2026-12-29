import { convertMusicXmlToAbc } from '@educandu/abc-tools';
import { decodeMusicXml, type MusicXmlExtractionLimits } from './decode.mjs';

/**
 * Ensures DOMParser is available (polyfilled for Vitest/Node environments if needed)
 */
function getDOMParser(): DOMParser {
  if (typeof window !== 'undefined' && window.DOMParser) {
    return new window.DOMParser();
  }
  // If in Node/test environment without global window
  if (typeof globalThis !== 'undefined' && (globalThis as any).DOMParser) {
    return new (globalThis as any).DOMParser();
  }
  throw new Error('DOMParser is not available in the current environment.');
}

/**
 * Extract raw MusicXML string from a file buffer or text.
 * Handles both plain XML (.xml, .musicxml) and zipped MusicXML (.mxl).
 */
export async function extractMusicXml(
  fileOrBuffer: File | ArrayBuffer | string,
  limits?: MusicXmlExtractionLimits,
): Promise<string> {
  if (typeof fileOrBuffer === 'string') {
    if (limits?.maxXmlBytes !== undefined && new TextEncoder().encode(fileOrBuffer).byteLength > limits.maxXmlBytes) {
      throw new RangeError(`MusicXML score exceeds the ${limits.maxXmlBytes} byte limit.`);
    }
    return fileOrBuffer;
  }

  const arrayBuffer = fileOrBuffer instanceof File
    ? await fileOrBuffer.arrayBuffer()
    : fileOrBuffer;

  return decodeMusicXml(arrayBuffer, (xml) => getDOMParser().parseFromString(xml, 'text/xml'), limits);
}

const MAX_XML_CACHE_SIZE = 50;
const xmlToAbcCache = new Map<string, { abc: string; warnings: string[] }>();

/**
 * Clears the in-memory MusicXML to ABC conversion cache.
 */
export function clearMusicXmlCache(): void {
  xmlToAbcCache.clear();
}

/**
 * Converts MusicXML string into ABC notation string.
 */
export function parseMusicXmlToAbc(xmlContent: string): string {
  return parseMusicXmlForImport(xmlContent).abc;
}

const COMPOUND_ACCIDENTAL_MAP: Record<string, string> = {
  'natural-flat': 'flat',
  'natural-sharp': 'sharp',
  'natural-double-sharp': 'double-sharp',
  'double-sharp-natural': 'double-sharp',
  'natural-double-flat': 'double-flat',
  'double-flat-natural': 'double-flat',
};

export function normalizeMusicXmlDirections(xmlContent: string): string {
  // @educandu/abc-tools only recognizes pedal start/stop (throwing
  // "wrong direction type" on discontinue), only maps the 7 basic
  // accidental names (emitting literal "undefined" prefixes on compound
  // cautionary accidentals like natural-sharp / natural-flat), and throws
  // inside parseParts if a <part-group type="start"> lacks a matching stop.
  return xmlContent
    .replace(/(<pedal\b[^>]*\btype\s*=\s*["'])discontinue(["'])/gi, '$1stop$2')
    .replace(
      /<lyric\b[^>]*>[\s\S]*?<\/lyric>/gi,
      (lyricBlock) => lyricBlock.replace(
        /(<text\b[^>]*>)([^<]*[\r\n][^<]*)(<\/text>)/gi,
        (_match, open: string, text: string, close: string) => `${open}${text.replace(/[\r\n]+/g, ' ').replace(/[ \t]{2,}/g, ' ').trim()}${close}`,
      ),
    )
    .replace(
      /(<accidental\b[^>]*>)\s*(natural-flat|natural-sharp|natural-double-sharp|double-sharp-natural|natural-double-flat|double-flat-natural)\s*(<\/accidental>)/gi,
      (_match, open: string, value: string, close: string) => `${open}${COMPOUND_ACCIDENTAL_MAP[value.toLowerCase()] ?? value}${close}`,
    )
    .replace(/<part-list\b[^>]*>[\s\S]*?<\/part-list>/i, (partList) => {
      const openGroups: string[] = [];
      for (const match of partList.matchAll(/<part-group\b([^>]*?)\/?>/gi)) {
        const attrs = match[1];
        const type = attrs.match(/\btype\s*=\s*["'](start|stop)["']/i)?.[1]?.toLowerCase();
        const num = attrs.match(/\bnumber\s*=\s*["']([^"']+)["']/i)?.[1] ?? '1';
        if (type === 'start') {
          openGroups.push(num);
        } else if (type === 'stop') {
          const idx = openGroups.lastIndexOf(num);
          if (idx >= 0) openGroups.splice(idx, 1);
        }
      }
      if (openGroups.length === 0) return partList;
      const closers = openGroups.reverse().map((num) => `  <part-group type="stop" number="${num}"/>`).join('\n');
      return partList.replace(/<\/part-list>$/i, `${closers}\n</part-list>`);
    });
}

function serializeXmlDocument(doc: Document): string {
  if (typeof window !== 'undefined' && window.XMLSerializer) {
    return new window.XMLSerializer().serializeToString(doc);
  }
  if (typeof globalThis !== 'undefined' && (globalThis as any).XMLSerializer) {
    return new (globalThis as any).XMLSerializer().serializeToString(doc);
  }
  // linkedom documents serialize directly via toString() without XMLSerializer.
  const text = String(doc);
  if (text && !text.startsWith('[object ')) return text;
  throw new Error('XMLSerializer is not available in the current environment.');
}

const STRUCTURAL_BAR_STYLES = new Set(['light-light', 'light-heavy', 'heavy-light', 'heavy-heavy']);
const BARLINE_CHILD_ORDER = ['bar-style', 'footnote', 'level', 'wavy-line', 'segno', 'coda', 'fermata', 'ending', 'repeat'];
const POSITION_ATTRS = ['default-x', 'default-y', 'relative-x', 'relative-y'];

function barlineLocation(barline: Element): 'left' | 'right' | 'middle' {
  const loc = (barline.getAttribute('location') || 'right').toLowerCase();
  if (loc === 'left' || loc === 'middle') return loc;
  return 'right';
}

function directChildrenByTag(parent: Element, tagName: string): Element[] {
  return Array.from(parent.children).filter((child) => child.localName === tagName);
}

function insertBarlineChild(barline: Element, child: Element): void {
  const targetRank = BARLINE_CHILD_ORDER.indexOf(child.localName);
  if (targetRank >= 0) {
    for (const existing of Array.from(barline.children)) {
      const rank = BARLINE_CHILD_ORDER.indexOf(existing.localName);
      if (rank > targetRank) {
        barline.insertBefore(child, existing);
        return;
      }
    }
  }
  barline.appendChild(child);
}

function cloneCanonicalElement(_doc: Document, source: Element): Element {
  const clone = source.cloneNode(true) as Element;
  for (const attr of POSITION_ATTRS) clone.removeAttribute(attr);
  return clone;
}

function endingKey(el: Element): string {
  return `${(el.getAttribute('number') || '').trim()}:${(el.getAttribute('type') || '').trim().toLowerCase()}`;
}

function syncBarlinesForMeasureGroup(doc: Document, measureNodes: Element[]): boolean {
  if (measureNodes.length < 2) return false;
  let changed = false;

  for (const side of ['left', 'right'] as const) {
    const sideBarlines = measureNodes.map((m) =>
      directChildrenByTag(m, 'barline').find((bl) => barlineLocation(bl) === side) ?? null,
    );

    const canonicalEndings = new Map<string, Element>();
    let canonicalRepeat: Element | null = null;
    let canonicalStyle: Element | null = null;
    let hasEndingOnAny = false;

    for (const bl of sideBarlines) {
      if (!bl) continue;
      for (const ending of directChildrenByTag(bl, 'ending')) {
        hasEndingOnAny = true;
        const key = endingKey(ending);
        if (!canonicalEndings.has(key)) canonicalEndings.set(key, ending);
      }
      if (!canonicalRepeat) {
        const repeat = directChildrenByTag(bl, 'repeat')[0];
        if (repeat) canonicalRepeat = repeat;
      }
      if (!canonicalStyle) {
        const style = directChildrenByTag(bl, 'bar-style')[0];
        const value = style?.textContent?.trim().toLowerCase() ?? '';
        if (style && STRUCTURAL_BAR_STYLES.has(value)) canonicalStyle = style;
      }
    }

    // Only propagate structural bar-styles when paired with repeats or endings so
    // intentional single-part visual double-bars aren't blindly forced elsewhere.
    const shouldPropagateStyle = Boolean(canonicalStyle && (hasEndingOnAny || canonicalRepeat));
    if (!hasEndingOnAny && !canonicalRepeat && !shouldPropagateStyle) continue;

    for (let i = 0; i < measureNodes.length; i++) {
      const measure = measureNodes[i];
      let barline = sideBarlines[i];
      const existingEndings = new Set(
        barline ? directChildrenByTag(barline, 'ending').map(endingKey) : [],
      );
      const existingRepeat = barline
        ? directChildrenByTag(barline, 'repeat')[0] ?? null
        : null;
      const existingStyle = barline
        ? directChildrenByTag(barline, 'bar-style')[0] ?? null
        : null;
      const existingStyleVal = existingStyle?.textContent?.trim().toLowerCase() ?? '';

      const missingEndings = [...canonicalEndings.entries()]
        .filter(([key]) => !existingEndings.has(key))
        .map(([, el]) => el);
      const needRepeat = Boolean(canonicalRepeat && !existingRepeat);
      const needStyle = Boolean(
        shouldPropagateStyle
        && canonicalStyle
        && (!existingStyle || existingStyleVal === 'regular'),
      );

      if (!missingEndings.length && !needRepeat && !needStyle) continue;

      if (!barline) {
        barline = doc.createElement('barline');
        barline.setAttribute('location', side);
        if (side === 'left' && measure.firstChild) {
          measure.insertBefore(barline, measure.firstChild);
        } else {
          measure.appendChild(barline);
        }
        sideBarlines[i] = barline;
      }

      if (needStyle && canonicalStyle) {
        if (existingStyle) existingStyle.textContent = canonicalStyle.textContent;
        else insertBarlineChild(barline, cloneCanonicalElement(doc, canonicalStyle));
      }
      for (const ending of missingEndings) {
        insertBarlineChild(barline, cloneCanonicalElement(doc, ending));
      }
      if (needRepeat && canonicalRepeat) {
        insertBarlineChild(barline, cloneCanonicalElement(doc, canonicalRepeat));
      }
      changed = true;
    }
  }

  return changed;
}

/**
 * Propagates volta (<ending>), <repeat>, and associated structural <bar-style>
 * markers across all parts at the same measure index. MuseScore/DCMLab/Finale
 * exports commonly write <ending> only on Part 1, which causes xml2abc to emit
 * |1 / :|2 / || on the upper staff only and desynchronize lower voices in playback.
 */
export function normalizeMusicXmlBarlines(xmlContent: string): string {
  const document = getDOMParser().parseFromString(xmlContent, 'text/xml');
  const root = document.documentElement;
  if (document.getElementsByTagName('parsererror').length) return xmlContent;

  let changed = false;
  if (root?.localName === 'score-partwise') {
    const parts = directChildrenByTag(root, 'part');
    if (parts.length < 2) return xmlContent;
    const partMeasures = parts.map((part) => directChildrenByTag(part, 'measure'));
    const maxLen = Math.max(0, ...partMeasures.map((m) => m.length));
    for (let i = 0; i < maxLen; i++) {
      const group = partMeasures.map((m) => m[i]).filter((m): m is Element => Boolean(m));
      if (syncBarlinesForMeasureGroup(document, group)) changed = true;
    }
  } else if (root?.localName === 'score-timewise') {
    const measures = directChildrenByTag(root, 'measure');
    for (const measure of measures) {
      const parts = directChildrenByTag(measure, 'part');
      if (syncBarlinesForMeasureGroup(document, parts)) changed = true;
    }
  } else {
    return xmlContent;
  }

  if (!changed) return xmlContent;
  const serialized = serializeXmlDocument(document);
  if (xmlContent.trimStart().startsWith('<?xml') && !serialized.startsWith('<?xml')) {
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + serialized;
  }
  return serialized;
}

export function parseMusicXmlForImport(xmlContent: string, { cache = true } = {}): { abc: string; warnings: string[] } {
  if (!xmlContent || !xmlContent.trim()) {
    throw new Error('Empty MusicXML content provided.');
  }

  if (cache && xmlToAbcCache.has(xmlContent)) {
    return xmlToAbcCache.get(xmlContent)!;
  }

  // Polyfill window.DOMParser if running in Node environment during Vitest runs
  if (typeof window !== 'undefined' && !window.DOMParser && (globalThis as any).DOMParser) {
    window.DOMParser = (globalThis as any).DOMParser;
  }

  try {
    const document = getDOMParser().parseFromString(xmlContent, 'text/xml');
    const root = document.documentElement;
    if (document.getElementsByTagName('parsererror').length || !['score-partwise', 'score-timewise'].includes(root?.localName)) {
      throw new Error('Expected a valid MusicXML score document.');
    }
    const normalized = normalizeMusicXmlBarlines(normalizeMusicXmlDirections(xmlContent));
    const output = convertMusicXmlToAbc(normalized, { m: 1 });
    const abc = typeof output === 'string' ? output : output?.result;

    if (!abc || !abc.trim()) {
      throw new Error('MusicXML conversion produced no notation.');
    }

    if (cache && xmlToAbcCache.size >= MAX_XML_CACHE_SIZE) {
      const firstKey = xmlToAbcCache.keys().next().value;
      if (firstKey !== undefined) {
        xmlToAbcCache.delete(firstKey);
      }
    }
    const warning = typeof output === 'string' ? undefined : output?.warningMessage?.trim();
    const result = { abc, warnings: warning ? [warning] : [] };
    if (cache) xmlToAbcCache.set(xmlContent, result);

    return result;
  } catch (error: any) {
    console.error('MusicXML to ABC conversion error:', error);
    throw new Error(`Failed to convert MusicXML to ABC: ${error?.message || error}`);
  }
}
