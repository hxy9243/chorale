import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import { useResizablePanel } from './useResizablePanel';
import {
  clampEditorPanelWidth,
  clampFileRailWidth,
  defaultFileRailWidth,
  MIN_CHAT_RAIL_WIDTH,
  fitWorkspacePanelLayout,
} from '../utils/workspaceSizing';

export const EDITOR_VISIBLE_KEY = 'chorale.workspace.editorVisible';
export const EDITOR_WIDTH_KEY = 'chorale.workspace.editorWidth';
export const EDITOR_HEIGHT_KEY = 'chorale.workspace.editorHeight';
export const EDITOR_HEIGHT_VERSION_KEY = 'chorale.workspace.editorHeightVersion';
export const FILE_RAIL_WIDTH_KEY = 'chorale.workspace.fileRailWidth';
export const FILE_RAIL_COLLAPSED_KEY = 'chorale.workspace.fileRailCollapsed';
export const FILE_RAIL_ACTIVE_PANEL_KEY = 'chorale.workspace.fileRailActivePanel';
export const SHEET_ZOOM_KEY = 'chorale.workspace.sheetZoom';

export type RailPanelId = 'files' | 'analysis' | 'playback' | 'chat';

const DEFAULT_RAIL_PANEL: RailPanelId = 'files';

const DEFAULT_EDITOR_WIDTH = 420;
export const DEFAULT_EDITOR_HEIGHT = 480;
export const MIN_EDITOR_HEIGHT = 180;
export const MIN_SHEET_HEIGHT = 200;
export const VERTICAL_DIVIDER_HEIGHT = 14;
export const clampEditorPanelHeight = (height: number, shellContentHeight = Infinity) => (
  Math.max(MIN_EDITOR_HEIGHT, Math.min(height, shellContentHeight - MIN_SHEET_HEIGHT - VERTICAL_DIVIDER_HEIGHT))
);

type WorkspacePaneLayout = {
  shellRef: RefObject<HTMLDivElement | null>;
  vertical: boolean;
  chatAvailable?: boolean;
  sheetVisible: boolean;
  waterfallVisible?: boolean;
  splitStack?: boolean;
};
const DEFAULT_SHEET_ZOOM = 100;
const MIN_SHEET_ZOOM = 50;
const MAX_SHEET_ZOOM = 200;

export const clampSheetZoom = (zoom: number) => Math.max(MIN_SHEET_ZOOM, Math.min(MAX_SHEET_ZOOM, zoom));

const readStoredBool = (key: string, fallback: boolean) => {
  if (typeof window === 'undefined') return fallback;
  const value = window.localStorage.getItem(key);
  return value === null ? fallback : value === 'true';
};

const readStoredRailPanel = (key: string, chatAvailable = false): RailPanelId => {
  if (typeof window === 'undefined') return DEFAULT_RAIL_PANEL;
  const stored = window.localStorage.getItem(key);
  if (stored === 'tools' || stored === 'analysis') return 'analysis';
  if (stored === 'playback') return 'playback';
  if (stored === 'chat' && chatAvailable) return stored;
  return DEFAULT_RAIL_PANEL;
};

const readStoredNumber = (
  key: string,
  fallback: number,
  clamp: (value: number) => number,
) => {
  if (typeof window === 'undefined') return fallback;
  const stored = window.localStorage.getItem(key);
  if (stored === null) return fallback;
  const value = Number(stored);
  return Number.isFinite(value) ? clamp(value) : fallback;
};

export const useWorkspaceLayout = (interfaceZoom: { zoom: number }, panes?: WorkspacePaneLayout) => {
  const layoutViewportWidth = useCallback(
    () => window.innerWidth * 100 / interfaceZoom.zoom,
    [interfaceZoom.zoom],
  );

  const [layoutWidth, setLayoutWidth] = useState(() => layoutViewportWidth());
  const [editorVisible, setEditorVisible] = useState<boolean>(() => readStoredBool(EDITOR_VISIBLE_KEY, false));
  const [zoom, setZoom] = useState<number>(() => (
    readStoredNumber(SHEET_ZOOM_KEY, DEFAULT_SHEET_ZOOM, clampSheetZoom)
  ));
  const [editorWidth, setEditorWidth] = useState<number>(() => (
    readStoredNumber(EDITOR_WIDTH_KEY, DEFAULT_EDITOR_WIDTH, clampEditorPanelWidth)
  ));
  const [editorHeight, setEditorHeight] = useState<number>(() => {
    const scale = typeof window !== 'undefined' && window.localStorage.getItem(EDITOR_HEIGHT_VERSION_KEY) !== '2' ? 1.5 : 1;
    return readStoredNumber(EDITOR_HEIGHT_KEY, DEFAULT_EDITOR_HEIGHT, (height) => clampEditorPanelHeight(height * scale));
  });
  const [railWidth, setRailWidth] = useState<number>(() => (
    readStoredNumber(
      FILE_RAIL_WIDTH_KEY,
      defaultFileRailWidth(layoutViewportWidth()),
      clampFileRailWidth,
    )
  ));
  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => (
    readStoredBool(FILE_RAIL_COLLAPSED_KEY, false)
  ));
  const [railActivePanel, setRailActivePanel] = useState<RailPanelId>(() => (
    readStoredRailPanel(FILE_RAIL_ACTIVE_PANEL_KEY, panes?.chatAvailable)
  ));
  useEffect(() => {
    window.localStorage.setItem(EDITOR_VISIBLE_KEY, String(editorVisible));
  }, [editorVisible]);

  useEffect(() => {
    window.localStorage.setItem(EDITOR_WIDTH_KEY, String(editorWidth));
  }, [editorWidth]);

  useEffect(() => {
    window.localStorage.setItem(EDITOR_HEIGHT_KEY, String(editorHeight));
    window.localStorage.setItem(EDITOR_HEIGHT_VERSION_KEY, '2');
  }, [editorHeight]);

  useEffect(() => {
    window.localStorage.setItem(SHEET_ZOOM_KEY, String(zoom));
  }, [zoom]);

  useEffect(() => {
    window.localStorage.setItem(FILE_RAIL_WIDTH_KEY, String(Math.round(railWidth)));
  }, [railWidth]);

  useEffect(() => {
    window.localStorage.setItem(FILE_RAIL_COLLAPSED_KEY, String(railCollapsed));
  }, [railCollapsed]);

  useEffect(() => {
    window.localStorage.setItem(FILE_RAIL_ACTIVE_PANEL_KEY, railActivePanel);
  }, [railActivePanel]);

  useEffect(() => {
    const handleResize = () => {
      const nextLayoutWidth = layoutViewportWidth();
      setLayoutWidth(nextLayoutWidth);
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [layoutViewportWidth]);

  const { beginResize: beginEditorResize } = useResizablePanel({
    initialWidth: editorWidth,
    clampWidth: clampEditorPanelWidth,
    onWidthChange: setEditorWidth,
    direction: 'left',
  });

  const { beginResize: beginEditorResizeFromRight } = useResizablePanel({
    initialWidth: editorWidth,
    clampWidth: clampEditorPanelWidth,
    onWidthChange: setEditorWidth,
    direction: 'right',
  });

  const { shellRef, vertical = false, sheetVisible: scoreVisible = true } = panes ?? {};
  const sheetVisible = scoreVisible || Boolean(panes?.waterfallVisible);

  // Read the live content box so an in-progress resize never uses stale bounds.
  // clientHeight is in layout pixels, including when interface zoom is applied.
  const clampVerticalEditorHeight = useCallback((height: number) => {
    const shell = shellRef?.current;
    if (!vertical || !sheetVisible || !editorVisible || !shell || shell.clientHeight <= 0) {
      return clampEditorPanelHeight(height);
    }
    const style = window.getComputedStyle(shell);
    const contentHeight = shell.clientHeight
      - (Number.parseFloat(style.paddingTop) || 0)
      - (Number.parseFloat(style.paddingBottom) || 0);
    return clampEditorPanelHeight(height, contentHeight);
  }, [shellRef, vertical, sheetVisible, editorVisible]);

  useLayoutEffect(() => {
    const shell = shellRef?.current;
    if (!shell || !vertical || !sheetVisible || !editorVisible) return;
    const fitEditorHeight = () => setEditorHeight(clampVerticalEditorHeight);
    fitEditorHeight();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fitEditorHeight);
    observer?.observe(shell);
    window.addEventListener('resize', fitEditorHeight);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', fitEditorHeight);
    };
  }, [clampVerticalEditorHeight, shellRef, vertical, sheetVisible, editorVisible, interfaceZoom.zoom]);

  const { beginResize: beginEditorVerticalResize } = useResizablePanel({
    initialSize: editorHeight,
    clampSize: clampVerticalEditorHeight,
    onSizeChange: setEditorHeight,
    direction: 'top',
  });

  const { beginResize: beginEditorVerticalResizeFromBottom } = useResizablePanel({
    initialSize: editorHeight,
    clampSize: clampVerticalEditorHeight,
    onSizeChange: setEditorHeight,
    direction: 'bottom',
  });

  const chatSelected = Boolean(panes?.chatAvailable && railActivePanel === 'chat');
  const horizontal = !vertical && !panes?.splitStack;
  const inlineEditorVisible = horizontal && editorVisible && scoreVisible;
  const additionalWorkspaceWidth = horizontal && panes?.waterfallVisible && (scoreVisible || editorVisible)
    ? 140 + 12 : 0;
  const fitLayout = useCallback((preferredRailWidth: number, viewportWidth: number) => fitWorkspacePanelLayout({
    viewportWidth,
    fileRailWidth: preferredRailWidth,
    fileRailMinimumWidth: chatSelected ? MIN_CHAT_RAIL_WIDTH : undefined,
    editorPanelWidth: editorWidth,
    fileRailVisible: !railCollapsed,
    editorPanelVisible: inlineEditorVisible,
    additionalWorkspaceWidth,
  }), [chatSelected, editorWidth, inlineEditorVisible, additionalWorkspaceWidth, railCollapsed]);
  const fittedPanelLayout = useMemo(() => fitLayout(railWidth, layoutWidth), [fitLayout, railWidth, layoutWidth]);

  const { beginResize: beginRailResize } = useResizablePanel({
    // Pointer positions are screen pixels; stored and fitted widths are layout pixels.
    getInitialSize: () => fittedPanelLayout.fileRailWidth * interfaceZoom.zoom / 100,
    clampWidth: (width) => fitLayout(width * 100 / interfaceZoom.zoom, layoutViewportWidth()).fileRailWidth,
    onWidthChange: setRailWidth,
    direction: 'right',
  });

  return {
    zoom,
    setZoom,
    editorVisible,
    setEditorVisible,
    editorWidth,
    setEditorWidth,
    editorHeight,
    setEditorHeight,
    railWidth,
    railCollapsed,
    setRailCollapsed,
    railActivePanel,
    setRailActivePanel,
    fittedPanelLayout,
    beginEditorResize,
    beginEditorResizeFromRight,
    beginEditorVerticalResize,
    beginEditorVerticalResizeFromBottom,
    beginRailResize,
  };
};
