import { animateScrollTo, calculateCenterScrollTop } from './scroll.mjs';
export * from './scroll.mjs';
export * from './pane-drag.mjs';

export function beginPanelResize(event, target, { direction, size, clamp, onResize, onFinish }) {
  if (event.button > 0) return () => {};
  const doc = target.ownerDocument;
  const view = doc.defaultView;
  const vertical = direction === 'top' || direction === 'bottom';
  const axis = vertical ? 'clientY' : 'clientX';
  const orientation = direction === 'left' || direction === 'top' ? -1 : 1;
  const pointer = event.pointerId;
  const origin = event[axis];
  const resizeClass = vertical ? 'is-resizing-row' : 'is-resizing-col';
  let active = true;

  function move(next) {
    if (next.pointerId !== undefined && next.pointerId !== pointer) return;
    onResize(clamp(size + (next[axis] - origin) * orientation));
  }

  function finish(next) {
    if (!active || (next && next.pointerId !== pointer)) return;
    active = false;
    view.removeEventListener('pointermove', move);
    view.removeEventListener('pointerup', finish);
    view.removeEventListener('pointercancel', finish);
    target.removeEventListener('lostpointercapture', finish);
    if (target.hasPointerCapture?.(pointer)) target.releasePointerCapture(pointer);
    doc.body.classList.remove(resizeClass);
    onFinish?.();
  }

  event.preventDefault?.();
  try { target.setPointerCapture?.(pointer); } catch { /* Window listeners still track the pointer. */ }
  target.addEventListener('lostpointercapture', finish);
  doc.body.classList.add(resizeClass);
  view.addEventListener('pointermove', move);
  view.addEventListener('pointerup', finish);
  view.addEventListener('pointercancel', finish);
  return () => finish();
}

export function menuPosition({ x, y, width, height, viewportWidth, viewportHeight, zoom = 1 }) {
  return {
    left: Math.max(8, Math.min(x / zoom, (viewportWidth - width) / zoom - 8)),
    top: Math.max(8, Math.min(y / zoom, (viewportHeight - height) / zoom - 8)),
  };
}

export function createPlaybackFollow(viewport, isPlaying) {
  const view = viewport.ownerDocument.defaultView;
  let target;
  let system;
  let scroll;
  let resume;

  function center() {
    if (!target?.isConnected || !isPlaying()) return;
    scroll?.cancel();
    const reducedMotion = view.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    scroll = animateScrollTo(viewport, calculateCenterScrollTop(viewport, target), reducedMotion ? 0 : 200);
  }

  function pauseFollow(event) {
    if (!isPlaying() || event.ctrlKey || event.metaKey) return;
    if (event.type === 'keydown' && !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', ' ', 'Home', 'End'].includes(event.key)) return;
    if (event.type === 'pointerdown' && event.target !== viewport) return;
    scroll?.cancel();
    clearTimeout(resume);
    resume = setTimeout(() => {
      resume = undefined;
      center();
    }, 2000);
  }

  const manualEvents = ['wheel', 'touchmove', 'keydown', 'pointerdown'];
  for (const name of manualEvents) viewport.addEventListener(name, pauseFollow, { passive: true });

  function reset() {
    scroll?.cancel();
    clearTimeout(resume);
    resume = undefined;
    system = undefined;
    target = undefined;
  }

  return {
    update(cursor, line) {
      target = cursor;
      if (!isPlaying() || resume !== undefined || line === system) return;
      system = line;
      center();
    },
    reset,
    dispose() {
      reset();
      for (const name of manualEvents) viewport.removeEventListener(name, pauseFollow);
    },
  };
}

export const clampSheetZoom = (zoom) => Math.max(50, Math.min(200, zoom));

export function attachSheetWheelZoom(surface, applySteps) {
  const view = surface.ownerDocument.defaultView;
  let frame = null;
  let steps = 0;
  function wheel(event) {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    steps -= Math.sign(event.deltaY);
    if (frame !== null) return;
    frame = view.requestAnimationFrame(() => {
      frame = null;
      const pending = steps;
      steps = 0;
      if (pending) applySteps(pending);
    });
  }
  surface.addEventListener('wheel', wheel, { passive: false });
  return () => {
    surface.removeEventListener('wheel', wheel);
    if (frame !== null) view.cancelAnimationFrame(frame);
  };
}
