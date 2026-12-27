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

export function normalizeMusicXmlDirections(xmlContent: string): string {
  // @educandu/abc-tools only recognizes pedal start/stop and throws
  // "wrong direction type" on MusicXML's standard discontinue attribute,
  // aborting before emitting the ABC header and remaining parts.
  return xmlContent.replace(/(<pedal\b[^>]*\btype\s*=\s*["'])discontinue(["'])/gi, '$1stop$2');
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
    const output = convertMusicXmlToAbc(normalizeMusicXmlDirections(xmlContent));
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
