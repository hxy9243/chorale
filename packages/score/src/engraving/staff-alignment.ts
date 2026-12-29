import type abcjs from 'abcjs';
import { TRAILING_GRACE_DURATION } from './abcjs-compatibility.js';

interface EngravedStaffGroup {
  voices: { duplicate?: boolean; durationindex?: number; children: EngravedItem[] }[];
}

interface EngravedItem {
  type: string;
  x?: number;
  abcelem?: { type?: string; duration?: number; gracenotes?: unknown[]; rest?: { type?: string } };
  children?: { type: string; x?: number; graphelem?: SVGElement }[];
}

function staffGroups(tune: abcjs.TuneObject) {
  const { engraver } = tune as { engraver?: { staffgroups?: EngravedStaffGroup[] } };
  return engraver?.staffgroups ?? [];
}

function visibleBars(items: EngravedItem[]) {
  return items.filter((item) => item.type === 'bar' && item.abcelem?.type !== 'bar_invisible');
}

function firstBarStroke(bar: EngravedItem) {
  return bar.children?.find((part) => part.type === 'bar');
}

function isTrailingGraceSpacer(item: EngravedItem): boolean {
  return item.abcelem?.rest?.type === 'spacer'
    && Boolean(item.abcelem.gracenotes?.length)
    && item.abcelem.duration === TRAILING_GRACE_DURATION;
}

function isPreBarPrefix(item: EngravedItem): boolean {
  return item.type.startsWith('staff-extra') || item.type === 'tempo' || item.type === 'part';
}

function shiftBarStroke(stroke: { x?: number; graphelem?: SVGElement }, right: number): void {
  if (stroke.x === undefined || !stroke.graphelem || stroke.x === right) return;
  const existing = stroke.graphelem.getAttribute('transform');
  const shift = `translate(${right - stroke.x} 0)`;
  stroke.graphelem.setAttribute('transform', existing ? `${shift} ${existing}` : shift);
  stroke.x = right;
}

export function alignBarlines(tune: abcjs.TuneObject): void {
  alignPreBarAdjustmentBarlines(tune);
  alignClosingBarlines(tune);
}

/**
 * When a trailing grace-note group OR a pre-barline clef/key-signature change
 * (`staff-extra`) immediately precedes a barline, abcjs gives that prefix
 * horizontal width on only that voice, pushing its barline to the right of
 * matching barlines in other staves. Shift sibling bar strokes at that bar
 * index right to align vertically — guarded so bar counts match and the shift
 * never moves a barline past the following element.
 */
function alignPreBarAdjustmentBarlines(tune: abcjs.TuneObject): void {
  for (const system of staffGroups(tune)) {
    const staves = system.voices.filter((voice) => !voice.duplicate);
    if (staves.length < 2) continue;
    const perStaffBars = staves.map((staff) => visibleBars(staff.children));
    const count = perStaffBars[0].length;
    if (count === 0 || perStaffBars.some((bars) => bars.length !== count)) continue;

    // Track which bar indices on any staff immediately follow a trailing grace spacer
    // or a pre-bar staff-extra (clef / key signature change).
    const graceBarIndices = new Set<number>();
    const extraBarIndices = new Set<number>();
    const nextItemXByBar = new Map<number, number>();
    for (const voice of system.voices) {
      let barIndex = 0;
      let sawGrace = false;
      let sawExtra = false;
      for (let i = 0; i < voice.children.length; i++) {
        const item = voice.children[i];
        if (isTrailingGraceSpacer(item)) {
          sawGrace = true;
        } else if (isPreBarPrefix(item)) {
          sawExtra = true;
        } else if (item.type === 'bar' && item.abcelem?.type !== 'bar_invisible') {
          if (sawGrace) graceBarIndices.add(barIndex);
          else if (sawExtra) extraBarIndices.add(barIndex);
          // Record the earliest following element x so staff-extra shifts won't cross the next note.
          const next = voice.children[i + 1];
          if (next?.x !== undefined && next.type !== 'bar') {
            const prev = nextItemXByBar.get(barIndex);
            if (prev === undefined || next.x < prev) nextItemXByBar.set(barIndex, next.x);
          }
          sawGrace = false;
          sawExtra = false;
          barIndex++;
        } else {
          sawGrace = false;
          sawExtra = false;
        }
      }
    }
    if (!graceBarIndices.size && !extraBarIndices.size) continue;

    for (const barIndex of new Set([...graceBarIndices, ...extraBarIndices])) {
      const strokes = perStaffBars.flatMap((bars) => {
        const stroke = firstBarStroke(bars[barIndex]);
        return stroke?.x !== undefined && stroke.graphelem ? [{ stroke, x: stroke.x }] : [];
      });
      if (strokes.length !== staves.length) continue;
      const right = Math.max(...strokes.map(({ x }) => x));
      const minX = Math.min(...strokes.map(({ x }) => x));
      if (right - minX < 0.5) continue;
      if (!graceBarIndices.has(barIndex)) {
        const nextX = nextItemXByBar.get(barIndex);
        if (nextX !== undefined && right > nextX + 0.5) continue;
      }
      for (const { stroke } of strokes) shiftBarStroke(stroke, right);
    }
  }
}

export function alignClosingBarlines(tune: abcjs.TuneObject): void {
  for (const system of staffGroups(tune)) {
    const staves = system.voices.filter((voice) => !voice.duplicate);
    if (staves.length < 2) continue;
    const closings = staves.map((staff) => {
      const bars = visibleBars(staff.children);
      const last = bars.at(-1);
      const stroke = last && last === staff.children.at(-1) && last.abcelem?.type === 'bar_thin'
        ? firstBarStroke(last) : undefined;
      return { count: bars.length, time: staff.durationindex, stroke };
    });
    const [{ count, time }] = closings;
    if (time === undefined || closings.some((bar) => bar.count !== count || bar.time !== time)) continue;
    const strokes = closings.flatMap(({ stroke }) => stroke?.x !== undefined && stroke.graphelem
      ? [{ stroke, x: stroke.x, glyph: stroke.graphelem }] : []);
    if (strokes.length !== staves.length) continue;

    // abcjs moves each closing stroke to the running maximum as it visits
    // the voices. Earlier staves can miss that adjustment. Limit the repair
    // to simple closures at the same rounded time and within one staff space.
    const right = Math.max(...strokes.map(({ x }) => x));
    if (right - Math.min(...strokes.map(({ x }) => x)) > 8) continue;
    for (const { stroke, glyph, x } of strokes) {
      if (x === right) continue;
      const existing = glyph.getAttribute('transform');
      const shift = `translate(${right - x} 0)`;
      glyph.setAttribute('transform', existing ? `${shift} ${existing}` : shift);
      stroke.x = right;
    }
  }
}

/** Report inconsistent bar counts and displaced barlines in engraving coordinates. */
export function findStaffBarlineMismatches(tune: abcjs.TuneObject, tolerance = 2) {
  return staffGroups(tune).flatMap((group, systemIndex) => {
    const staves = group.voices.filter((voice) => !voice.duplicate).map((voice) => visibleBars(voice.children)
      // abcjs can move the drawn stroke independently of the item at a system end.
      .map((element) => firstBarStroke(element)?.x ?? element.x));
    const [reference, ...otherStaves] = staves;
    return otherStaves.flatMap((bars, index) => {
      const moved = bars.flatMap((x, barIndex) => {
        const expected = reference[barIndex];
        if (x === undefined || expected === undefined || Math.abs(x - expected) <= tolerance) return [];
        return [{ bar: barIndex + 1, x, expected }];
      });
      if (!moved.length && bars.length === reference.length) return [];
      return [{ system: systemIndex + 1, staff: index + 2, bars: bars.length, expectedBars: reference.length, moved }];
    });
  });
}
