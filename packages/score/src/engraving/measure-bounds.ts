import type { BBox } from './systems.js';

const isInterferingElement = (element: Element): boolean => {
  const classes = element.classList;
  return (
    classes.contains('abcjs-dynamics')
    || classes.contains('abcjs-decoration')
    || classes.contains('abcjs-hairpin')
    || classes.contains('abcjs-annotation')
    || classes.contains('abcjs-chord')
    || classes.contains('abcjs-tempo')
    || classes.contains('abcjs-part')
    || classes.contains('abcjs-lyric')
    || classes.contains('abcjs-slur')
    || classes.contains('abcjs-tie')
    || classes.contains('abcjs-ending')
    || classes.contains('abcjs-measure-highlight')
    || classes.contains('abcjs-measure-hit-area')
    || classes.contains('chorale-line-measure-number')
    || classes.contains('chorale-above-staff-content')
  );
};

const resolveMeasureLineClass = (
  elements: readonly SVGGraphicsElement[],
): string | undefined => {
  // 1. Prefer barlines belonging to this measure
  for (const element of elements) {
    if (element.classList.contains('abcjs-bar')) {
      const lineClass = Array.from(element.classList).find((className) => /^abcjs-l\d+$/.test(className));
      if (lineClass) return lineClass;
    }
  }
  // 2. Prefer notes or rests belonging to this measure
  for (const element of elements) {
    if (element.classList.contains('abcjs-note') || element.classList.contains('abcjs-rest')) {
      const lineClass = Array.from(element.classList).find((className) => /^abcjs-l\d+$/.test(className));
      if (lineClass) return lineClass;
    }
  }
  // 3. Prefer non-interfering structural elements
  for (const element of elements) {
    if (!isInterferingElement(element)) {
      const lineClass = Array.from(element.classList).find((className) => /^abcjs-l\d+$/.test(className));
      if (lineClass) return lineClass;
    }
  }
  // 4. Fallback to any lineClass on elements
  return elements
    .flatMap((element) => Array.from(element.classList))
    .find((className) => /^abcjs-l\d+$/.test(className));
};

/** Get one rendered measure fragment using the staff positions in its notation. */
export const measureHighlightBounds = (
  container: Element,
  measureIndex: number,
  elements: readonly SVGGraphicsElement[],
): BBox => {
  const lineClass = resolveMeasureLineClass(elements);

  // Filter elements to this measure's system line when known, so decorations (e.g. hairpins)
  // that started on or crossed from another system line are completely ignored.
  const lineElements = lineClass
    ? elements.filter((element) => element.classList.contains(lineClass))
    : elements;

  // Clean elements exclude interfering decorations, hairpins, annotations, chords, voltas, etc.
  const cleanElements = lineElements.filter((element) => !isInterferingElement(element));
  const fallbackElements = cleanElements.length > 0
    ? cleanElements
    : lineElements.length > 0
      ? lineElements
      : elements;

  const contentBoxes = fallbackElements.map((element) => element.getBBox());
  const contentLeft = Math.min(...contentBoxes.map((box) => box.x));
  const contentTop = Math.min(...contentBoxes.map((box) => box.y));
  const contentRight = Math.max(...contentBoxes.map((box) => box.x + box.width));
  const contentBottom = Math.max(...contentBoxes.map((box) => box.y + box.height));

  const endBarBoxes = (lineClass ? lineElements : elements)
    .filter((element) => element.classList.contains('abcjs-bar'))
    .map((element) => element.getBBox());

  const staffBoxes = lineClass
    ? Array.from(container.querySelectorAll<SVGGraphicsElement>(`.abcjs-staff.${lineClass}`))
      .filter((element) => typeof element.getBBox === 'function')
      .map((element) => element.getBBox())
    : [];

  const previousBarSelector = lineClass
    ? `.abcjs-mm${measureIndex - 1}.abcjs-bar.${lineClass}`
    : `.abcjs-mm${measureIndex - 1}.abcjs-bar`;
  const previousBarBoxes = measureIndex > 0
    ? Array.from(container.querySelectorAll<SVGGraphicsElement>(previousBarSelector))
      .filter((element) => typeof element.getBBox === 'function')
      .map((element) => element.getBBox())
    : [];

  const endingBarLeft = endBarBoxes.length > 0
    ? Math.max(...endBarBoxes.map((box) => box.x))
    : null;

  const openingBarBoxes = endingBarLeft === null
    ? []
    : endBarBoxes.filter((box) => box.x + box.width < endingBarLeft - 1);

  const left = openingBarBoxes.length > 0
    ? Math.max(...openingBarBoxes.map((box) => box.x + box.width))
    : previousBarBoxes.length > 0
      ? Math.max(...previousBarBoxes.map((box) => box.x + box.width))
      : staffBoxes.length > 0
        ? Math.min(...staffBoxes.map((box) => box.x))
        : contentLeft;

  const right = endingBarLeft !== null
    ? endingBarLeft
    : staffBoxes.length > 0
      ? Math.max(...staffBoxes.map((box) => box.x + box.width))
      : contentRight;

  // Prefer staff lines for vertical boundaries so decorations above/below staff never stretch height.
  // Fall back to barlines, then contentBoxes if staff lines are absent.
  const verticalBoxes = staffBoxes.length > 0
    ? staffBoxes
    : endBarBoxes.length > 0
      ? endBarBoxes
      : contentBoxes;
  const top = Math.min(...verticalBoxes.map((box) => box.y));
  const bottom = Math.max(...verticalBoxes.map((box) => box.y + box.height));

  if (right <= left || bottom <= top) {
    return {
      x: left < right ? left : contentLeft,
      y: top < bottom ? top : contentTop,
      width: Math.max(1, right > left ? right - left : contentRight - contentLeft),
      height: Math.max(1, bottom > top ? bottom - top : contentBottom - contentTop),
    };
  }

  return { x: left, y: top, width: right - left, height: bottom - top };
};
