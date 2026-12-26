export type SmoothScrollController = { cancel(): void };
export function easeOutCubic(t: number): number;
export function calculateCenterScrollTop(container: HTMLElement, cursor: Element, ratio?: number): number;
export function calculateCenterScrollLeft(container: HTMLElement, target: Element): number;
export function animateScrollTo(container: HTMLElement, target: number, duration?: number, onComplete?: () => void): SmoothScrollController;
export function animateHorizontalScrollTo(container: HTMLElement, target: number, duration?: number, onComplete?: () => void): SmoothScrollController;

export function beginPanelResize(
  event: Pick<PointerEvent, 'button' | 'pointerId' | 'clientX' | 'clientY' | 'preventDefault'>,
  target: HTMLElement,
  options: {
    direction: 'top' | 'right' | 'bottom' | 'left';
    size: number;
    clamp: (size: number) => number;
    onResize: (size: number) => void;
    onFinish?: () => void;
  },
): () => void;

export function menuPosition(bounds: {
  x: number; y: number; width: number; height: number;
  viewportWidth: number; viewportHeight: number; zoom?: number;
}): { left: number; top: number };

export function createPlaybackFollow(viewport: HTMLElement, isPlaying: () => boolean): {
  update(cursor: Element, system: unknown): void;
  reset(): void;
  dispose(): void;
};

export type SnapTarget = 'left' | 'right' | 'top' | 'bottom' | 'top-left' | 'bottom-left' | 'top-right' | 'bottom-right';
export const SPLIT_SNAP_GRID: readonly number[];
export const PANE_SNAP_TARGETS: readonly (readonly [SnapTarget | null, string])[];
export function paneSnapTarget(shell: HTMLElement | null, clientX: number, clientY: number, split: boolean): SnapTarget | null;
export function paneSnapLabel(target: SnapTarget, split: boolean): string;
export function paneSnapLayout(target: SnapTarget): 'rows' | 'columns' | 'split-left' | 'split-right';
export function paneLayoutAfterSnap<T extends string>(pane: T, target: SnapTarget, sequence: readonly T[]): {
  layout: 'rows' | 'columns' | 'split-left' | 'split-right';
  order: T[];
};
export function createPaneTabDrag<T extends string>(options: {
  getShell: () => HTMLElement | null;
  getPaneCount: () => number;
  onPreview: (pane: T | null, target: SnapTarget | null) => void;
  onDrop: (pane: T, target: SnapTarget) => void;
}): {
  begin(event: Pick<PointerEvent, 'button' | 'clientX' | 'clientY' | 'pointerId' | 'target'>, tab: HTMLElement, pane: T): void;
  cancel(reset?: boolean): void;
};

export function clampSheetZoom(zoom: number): number;
export function attachSheetWheelZoom(surface: HTMLElement, applySteps: (steps: number) => void): () => void;
