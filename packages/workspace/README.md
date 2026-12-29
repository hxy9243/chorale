# Chorale workspace

Import `@chorale/workspace/styles.css` for score viewports, pane dividers, and fixed context menus. Use `chorale-sheet-scroll` on the focusable scroll viewport, `chorale-pane-divider` on a separator with `aria-orientation`, and `chorale-context-surface` on a menu.

- `beginPanelResize(event, target, options)` starts a pointer drag. Supply the starting size, edge direction, clamp, and size callback. The returned function cancels the gesture and removes its listeners.
- `createPlaybackFollow(viewport, isPlaying)` follows a cursor at the upper third of the viewport on system changes. Call `update(cursor, system)` as the cursor moves, `reset()` when playback ends, and `dispose()` when removing the viewport.
- `createPaneTabDrag(options)` handles pointer capture, previews, and snap commits. Use `PANE_SNAP_TARGETS`, `SPLIT_SNAP_GRID`, and `paneSnapLabel` to build the shared target overlay, and `paneLayoutAfterSnap` to apply a target to the current pane sequence.
- `attachSheetWheelZoom(surface, onSteps)` intercepts modified wheel gestures only over the score surface and batches the steps per animation frame. `clampSheetZoom` constrains the score zoom.
- `menuPosition(bounds)` places a menu within the current viewport and accounts for interface zoom.
- `calculateCenterScrollTop`, `calculateCenterScrollLeft`, `animateScrollTo`, and `animateHorizontalScrollTo` are independently available to score views.

The host owns pane layout, persistence, playback and available menu actions.
