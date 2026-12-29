import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { createPaneTabDrag } from '../../packages/workspace/workspace.mjs';
import type { SnapTarget, WorkspacePaneId } from './useWorkspacePanes';

interface UsePaneTabDragOptions {
  shellRef: RefObject<HTMLElement | null>;
  bothPanesVisible: boolean;
  allowSplitStack?: boolean;
  rearrangePane: (paneId: WorkspacePaneId, target: SnapTarget) => void;
}

export function usePaneTabDrag({ shellRef, bothPanesVisible, allowSplitStack = false, rearrangePane }: UsePaneTabDragOptions) {
  const [draggingPane, setDraggingPane] = useState<WorkspacePaneId | null>(null);
  const [activeSnapTarget, setActiveSnapTarget] = useState<SnapTarget | null>(null);
  const drag = useMemo(() => createPaneTabDrag<WorkspacePaneId>({
    getShell: () => shellRef.current,
    getPaneCount: () => bothPanesVisible ? (allowSplitStack ? 3 : 2) : 1,
    onPreview(pane, target) {
      setDraggingPane(pane);
      setActiveSnapTarget(target);
    },
    onDrop: rearrangePane,
  }), [allowSplitStack, bothPanesVisible, rearrangePane, shellRef]);

  const previousDrag = useRef(drag);
  useEffect(() => {
    previousDrag.current.cancel();
    previousDrag.current = drag;
  }, [drag]);
  useEffect(() => () => previousDrag.current.cancel(false), []);

  const handleTabPointerDown = (pane: WorkspacePaneId) => (event: ReactPointerEvent) => {
    drag.begin(event, event.currentTarget as HTMLElement, pane);
  };
  return { handleTabPointerDown, draggingPane, activeSnapTarget };
}
