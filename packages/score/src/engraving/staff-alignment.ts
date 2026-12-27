import type abcjs from 'abcjs';

interface EngravedStaffGroup {
  voices: { duplicate?: boolean; durationindex?: number; children: EngravedItem[] }[];
}

interface EngravedItem {
  type: string;
  x?: number;
  abcelem?: { type?: string };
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
