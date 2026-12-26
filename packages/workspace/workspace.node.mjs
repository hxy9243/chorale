import assert from 'node:assert/strict';
import test from 'node:test';
import { beginPanelResize, menuPosition } from './workspace.mjs';

test('resizing ignores other pointers, clamps the active pointer and cleans up', () => {
  const view = new EventTarget();
  const classes = new Set();
  const target = new EventTarget();
  target.ownerDocument = { defaultView: view, body: { classList: { add: value => classes.add(value), remove: value => classes.delete(value) } } };
  const sizes = [];
  const done = beginPanelResize({ clientY: 100, pointerId: 1 }, target, {
    direction: 'bottom', size: 180, clamp: size => Math.min(250, size), onResize: size => sizes.push(size),
  });
  const move = (pointerId, clientY) => view.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId, clientY }));
  move(2, 200);
  move(1, 140);
  move(1, 500);
  done();
  move(1, 130);
  assert.deepEqual(sizes, [220, 250]);
  assert.equal(classes.size, 0);
});

test('context menu stays inside the viewport at interface zoom', () => {
  assert.deepEqual(menuPosition({ x: 600, y: 460, width: 200, height: 180,
    viewportWidth: 750, viewportHeight: 500, zoom: 1.25 }), { left: 432, top: 248 });
});
