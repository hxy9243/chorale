// Target geometry is shared by hit testing and the visible snap map.
export const SPLIT_SNAP_GRID = [0.4, 0.2, 0.4];
export const PANE_SNAP_TARGETS = [
  ['top-left', 'Stack top left'], ['top', 'Rows · top'], ['top-right', 'Stack top right'],
  ['left', 'Columns · left'], [null, 'Keep current layout'], ['right', 'Columns · right'],
  ['bottom-left', 'Stack bottom left'], ['bottom', 'Rows · bottom'], ['bottom-right', 'Stack bottom right'],
];

export function paneSnapLabel(target, split) {
  if (target.includes('-')) return PANE_SNAP_TARGETS.find(([name]) => name === target)?.[1];
  if (!split) return 'Snap to ' + target;
  return (target === 'top' || target === 'bottom' ? 'Arrange in rows · ' : 'Arrange in columns · ') + target;
}

export function paneSnapTarget(shell, clientX, clientY, split) {
  if (!shell) return null;
  const { left, top, width, height } = shell.getBoundingClientRect();
  if (![left, top, width, height, clientX, clientY].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  const xRatio = (clientX - left) / width;
  const yRatio = (clientY - top) / height;
  if (xRatio < 0 || xRatio > 1 || yRatio < 0 || yRatio > 1) return null;

  if (split) {
    const outer = SPLIT_SNAP_GRID[0];
    const x = xRatio < outer ? 'left' : xRatio > 1 - outer ? 'right' : null;
    const y = yRatio < outer ? 'top' : yRatio > 1 - outer ? 'bottom' : null;
    return x && y ? `${y}-${x}` : y ?? x;
  }

  if (yRatio < xRatio && yRatio < 1 - xRatio) return 'top';
  if (yRatio > xRatio && yRatio > 1 - xRatio) return 'bottom';
  return xRatio < .5 ? 'left' : 'right';
}

export function paneSnapLayout(target) {
  if (target.includes('-')) return target.endsWith('left') ? 'split-left' : 'split-right';
  return target === 'top' || target === 'bottom' ? 'rows' : 'columns';
}

export function paneLayoutAfterSnap(pane, target, sequence) {
  const others = sequence.filter((id) => id !== pane);
  const layout = paneSnapLayout(target);
  if (target.includes('-')) {
    return {
      layout,
      order: target.startsWith('top') ? [pane, ...others] : [others[0], pane, others[1]],
    };
  }
  return {
    layout,
    order: target === 'left' || target === 'top' ? [pane, ...others] : [...others, pane],
  };
}

export function createPaneTabDrag({ getShell, getPaneCount, onPreview, onDrop }) {
  let activeDrag;
  function begin(event, tab, pane) {
    if (event.button !== 0 || getPaneCount() < 2 || event.target?.closest?.('button')) return;
    if (activeDrag && activeDrag.pointer !== event.pointerId) return;
    activeDrag?.cancel();

    const { clientX: startX, clientY: startY, pointerId: pointer } = event;
    const doc = tab.ownerDocument;
    const view = doc.defaultView;
    let moved = false;
    let finished = false;

    function snap(next) {
      const count = getPaneCount();
      return count > 1 ? paneSnapTarget(getShell(), next.clientX, next.clientY, count === 3) : null;
    }
    function move(next) {
      if (next.pointerId !== pointer) return;
      if (!moved && Math.hypot(next.clientX - startX, next.clientY - startY) > 4) {
        moved = true;
        tab.classList.add('is-dragging');
        doc.body.classList.add('is-rearranging-panes');
      }
      if (moved) onPreview(pane, snap(next));
    }
    function finish(next) {
      if (next.pointerId !== pointer) return;
      const target = moved ? snap(next) : null;
      cancel();
      if (target) onDrop(pane, target);
    }
    function interrupted(next) {
      if (next.pointerId === pointer) cancel();
    }
    function keydown(next) {
      if (next.key === 'Escape') cancel();
    }
    function blur() { cancel(); }
    function cancel(reset = true) {
      if (finished) return;
      finished = true;
      activeDrag = undefined;
      view.removeEventListener('pointermove', move);
      view.removeEventListener('pointerup', finish);
      view.removeEventListener('pointercancel', interrupted);
      view.removeEventListener('keydown', keydown);
      view.removeEventListener('blur', blur);
      tab.removeEventListener('lostpointercapture', interrupted);
      doc.body.classList.remove('is-rearranging-panes');
      tab.classList.remove('is-dragging');
      try { tab.releasePointerCapture(pointer); } catch { /* Capture may already have been lost. */ }
      if (reset) onPreview(null, null);
    }
    activeDrag = { pointer, cancel };
    view.addEventListener('pointermove', move);
    view.addEventListener('pointerup', finish);
    view.addEventListener('pointercancel', interrupted);
    view.addEventListener('keydown', keydown);
    view.addEventListener('blur', blur);
    tab.addEventListener('lostpointercapture', interrupted);
    try { tab.setPointerCapture(pointer); } catch { /* Window listeners still track movement. */ }
  }

  return { begin, cancel: (reset) => activeDrag?.cancel(reset) };
}
