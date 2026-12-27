import abcjs from 'abcjs';

const notationToken = /"(?:\\.|[^"\\])*"?|%[^\n]*|\{[^}\n]*\}|(?<pedals>(?:!ped(?:-up)?![ \t]*)*)(?<clef>\[K:(?:treble|bass|alto|tenor)(?:[ \t]+[^\]\n]*)?\])(?<bar>[ \t]*\|(?![\]|:\d]|\[(?:\d|"))\$?)?|![^!\n]*!|\+[^+\n]*\+|\[(?<chord>[_=^a-gA-Gxz0-9/',. \t-]+)\]|\((?<written>[1-9]\d*):(?<played>[1-9]\d*):(?<count>[1-9]\d*)/gi;

interface ExtendedTuplet { written: number; played: number; count: number }

interface ParsedEvent {
  el_type?: string;
  startChar?: number;
  endChar?: number;
  rest?: { type: string };
  startTriplet?: number;
  endTriplet?: boolean;
  tripletMultiplier?: number;
  tripletR?: number;
}

export interface ParsedTuneLines {
  lines?: { staff?: { voices?: ParsedEvent[][] }[] }[];
}

/** Normalize converter output without changing the length of any source range. */
export function prepareCompatibleAbc(abc: string) {
  const tuplets = new Map<number, ExtendedTuplet>();
  let inText = false;
  const notation = abc.replace(/\r\n?/g, '\n').replace(/^[^\n]+/gm, (line, lineOffset: number) => {
    if (/^[ \t]*%%begintext\b/i.test(line)) inText = true;
    if (/^[ \t]*%%endtext\b/i.test(line)) inText = false;
    if (inText || /^[ \t]*[A-Za-z]:/.test(line)) return line;

    return line.replace(notationToken, (...args) => {
      const token: string = args[0];
      const offset: number = args.at(-3);
      const { pedals, clef, bar, chord, written, played, count } = args.at(-1);
      // At a measure boundary, lay out the bar before the next clef. abcjs
      // also reads decorations before an inline clef as part of a note group.
      if (clef) return (bar ?? '') + clef + pedals;
      // An invisible rest emitted at the same onset as a pitched chord does
      // not add duration. abcjs would otherwise parse it outside the chord.
      if (chord && /[a-g]/i.test(chord)) {
        return '[' + chord.replace(/[xz](?:\d*\/+\d*|\d+)?/g, (rest: string) => ' '.repeat(rest.length)) + ']';
      }
      if (!written) return token;
      const fields = { written: Number(written), played: Number(played), count: Number(count) };
      if (Math.max(fields.written, fields.played, fields.count) <= 9 && fields.written >= 2) return token;
      if (!Number.isSafeInteger(fields.count) || fields.count > 10_000 ||
          !Number.isSafeInteger(fields.written) || !Number.isSafeInteger(fields.played)) return token;
      tuplets.set(lineOffset + offset, fields);
      // abcjs only reads one digit per field. A neutral one-event marker
      // locates the first parsed event without introducing extra barlines.
      return '(2:2:1'.padEnd(token.length);
    });
  });
  return { notation, tuplets };
}

export function restoreExtendedTuplets(tune: abcjs.TuneObject, tuplets: ReadonlyMap<number, ExtendedTuplet>): void {
  if (!tuplets.size) return;
  const active = new Map<string, number>();
  for (const line of (tune as unknown as ParsedTuneLines).lines ?? []) {
    for (const [staffIndex, staff] of (line.staff ?? []).entries()) {
      for (const [voiceIndex, voice] of (staff?.voices ?? []).entries()) {
        const key = `${staffIndex}:${voiceIndex}`;
        let remaining = active.get(key) ?? 0;
        for (const event of voice ?? []) {
          if (event.el_type !== 'note' || event.rest?.type === 'spacer') continue;
          if (event.startTriplet === 2 && event.tripletR === 1 && event.startChar !== undefined && event.endChar !== undefined) {
            for (let offset = event.startChar; offset < event.endChar; offset++) {
              const tuplet = tuplets.get(offset);
              if (!tuplet) continue;
              event.startTriplet = tuplet.written;
              event.tripletMultiplier = tuplet.played / tuplet.written;
              event.tripletR = tuplet.count;
              remaining = tuplet.count;
              break;
            }
          }
          if (remaining > 0) {
            remaining--;
            if (remaining === 0) event.endTriplet = true;
            else delete event.endTriplet;
          }
        }
        active.set(key, remaining);
      }
    }
  }
}

export function parseCompatibleAbc(abc: string, parseOnly = abcjs.parseOnly): abcjs.TuneObject[] {
  const { notation, tuplets } = prepareCompatibleAbc(abc);
  const tunes = parseOnly(notation);
  tunes.forEach((tune) => restoreExtendedTuplets(tune, tuplets));
  return tunes;
}
