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
