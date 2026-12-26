import { useEffect, useRef } from 'react';
import { beginPanelResize } from '../../packages/workspace/workspace.mjs';

export type ResizablePanelOptions = {
  initialWidth?: number;
  clampWidth?: (width: number) => number;
  onWidthChange?: (width: number) => void;
  initialSize?: number;
  getInitialSize?: () => number;
  clampSize?: (size: number) => number;
  onSizeChange?: (size: number) => void;
  direction?: 'left' | 'right' | 'top' | 'bottom';
};

export const useResizablePanel = ({
  initialWidth,
  clampWidth,
  onWidthChange,
  initialSize,
  getInitialSize,
  clampSize,
  onSizeChange,
  direction = 'right',
}: ResizablePanelOptions) => {
  const currentInitialSize = initialSize ?? initialWidth ?? 0;
  const currentClamp = clampSize ?? clampWidth ?? ((val: number) => val);
  const currentOnChange = onSizeChange ?? onWidthChange ?? (() => undefined);

  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanupRef.current?.(), []);

  const beginResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    cleanupRef.current?.();
    cleanupRef.current = beginPanelResize(event, event.currentTarget, {
      direction,
      size: getInitialSize?.() ?? currentInitialSize,
      clamp: currentClamp,
      onResize: currentOnChange,
    });
  };

  return { beginResize };
};
