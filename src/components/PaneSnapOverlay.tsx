import React from 'react';
import type { SnapTarget } from '../hooks/useWorkspacePanes';
import { PANE_SNAP_TARGETS, SPLIT_SNAP_GRID, paneSnapLabel } from '../../packages/workspace/workspace.mjs';

export interface PaneSnapOverlayProps {
  activeSnapTarget: SnapTarget | null;
  paneCount?: number;
}

export const PaneSnapOverlay: React.FC<PaneSnapOverlayProps> = ({ activeSnapTarget, paneCount = 2 }) => {
  const split = paneCount === 3;
  const tracks = SPLIT_SNAP_GRID.map(value => `${value}fr`).join(' ');
  return (
    <div className="pane-snap-overlay" role="presentation" aria-hidden="true" data-testid="pane-snap-overlay">
      {split && <div className="pane-snap-target-map" data-testid="pane-snap-target-map"
        style={{ gridTemplateColumns: tracks, gridTemplateRows: tracks }}>
        {PANE_SNAP_TARGETS.map(([target, label]) => (
          <div key={target ?? 'center'} className={`pane-snap-zone ${target === activeSnapTarget ? 'is-active' : ''} ${target === null ? 'is-center' : ''}`}>
            <span>{target === null && activeSnapTarget ? 'Drop at an edge or corner' : label}</span>
          </div>
        ))}
      </div>}
      {activeSnapTarget && (
        <div className={`pane-snap-indicator snap-${activeSnapTarget}`} data-testid={`pane-snap-${activeSnapTarget}`}>
          <div className="pane-snap-indicator-content">
            <span className="pane-snap-indicator-label">
              {paneSnapLabel(activeSnapTarget, split)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
