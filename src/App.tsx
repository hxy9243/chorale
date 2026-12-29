import { saveTextFile } from './utils/fileSave';
import { AnalysisPanel } from './components/AnalysisPanel';
import { PlaybackPanel } from './components/PlaybackPanel';
import { useScoreAnalysis } from './analysis/useScoreAnalysis';
import type abcjs from 'abcjs';
import type { StaffSoundTarget } from './components/StaffInstruments';
import { setStaffInstrument } from './music/staffInstruments';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileMusic, Plus, X } from 'lucide-react';
import { Header } from './components/Header';
import { FileRail } from './components/FileRail';
import { BackgroundImportStage } from './components/BackgroundImportStage';
import { useBackgroundScoreImports } from './hooks/useBackgroundScoreImports';
import { ScoreScanModal } from './components/ScoreScanModal';
import { AgentChatPanel, type AskSelectionRequest } from './components/AgentChatPanel';
import { useAIProviders } from './agent/useAIProviders';
import { ScoreCardHeader } from './components/ScoreCardHeader';
import { ScoreMetadataHeader } from './components/ScoreMetadataHeader';
import { SheetMusicView } from './components/SheetMusicView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AudioPlayer, type MeasurePreviewRequest } from './components/AudioPlayer';
import { WaterfallPane } from './components/WaterfallPane';
import type { WaterfallPlayback } from './music/waterfallPlayback';
import { useResizablePanel } from './hooks/useResizablePanel';
import { AbcEditor } from './components/AbcEditor';
import { WorkspacePaneMenu } from './components/workspace/WorkspacePaneMenu';
import { WorkspaceModals } from './components/workspace/WorkspaceModals';
import { PaneSnapOverlay } from './components/PaneSnapOverlay';
import { useInterfaceZoom, INTERFACE_ZOOM_KEY } from './hooks/useInterfaceZoom';
import {
  clampSheetZoom,
  useWorkspaceLayout,
  EDITOR_VISIBLE_KEY,
  EDITOR_WIDTH_KEY,
  EDITOR_HEIGHT_KEY,
  FILE_RAIL_WIDTH_KEY,
  FILE_RAIL_COLLAPSED_KEY,
  FILE_RAIL_ACTIVE_PANEL_KEY,
  SHEET_ZOOM_KEY,
} from './hooks/useWorkspaceLayout';
import { useDocumentStore } from './hooks/useDocumentStore';
import { useScoreExport, type ScoreExportFormat } from './hooks/useScoreExport';
import { useWorkspaceShortcuts } from './hooks/useWorkspaceShortcuts';
import { usePaneTabDrag } from './hooks/usePaneTabDrag';
import { useSplitStackLayout } from './hooks/useSplitStackLayout';
import {
  useWorkspacePanes,
  PANE_ORIENTATION_KEY,
  PANE_ORDER_KEY,
} from './hooks/useWorkspacePanes';
import { useScorePreview } from './hooks/useScorePreview';
import { useScoreBuild, type BuildStatus } from './hooks/useScoreBuild';
import { usePluginMcpBridge } from './hooks/usePluginMcpBridge';
import type { ScoreAnchor } from './types/document';
import { parseAbcHeaderMetadata, type ScoreMetadata } from './utils/abcMetadata';
import type { PlaybackPosition } from './utils/repeatPlayback';
import { prepareAbcForPlayback, renderPlaybackScore } from './utils/abcAudio';
import { extractScore } from './music/scoreSnapshot';
import type { PlaybackSourceRanges } from './music/abcPresentation';

export {
  EDITOR_VISIBLE_KEY,
  EDITOR_WIDTH_KEY,
  EDITOR_HEIGHT_KEY,
  PANE_ORIENTATION_KEY,
  PANE_ORDER_KEY,
  FILE_RAIL_WIDTH_KEY,
  FILE_RAIL_COLLAPSED_KEY,
  FILE_RAIL_ACTIVE_PANEL_KEY,
  SHEET_ZOOM_KEY,
  INTERFACE_ZOOM_KEY,
  type BuildStatus,
};

const DEFAULT_SHEET_ZOOM = 100;
export const WATERFALL_VISIBLE_KEY = 'chorale.workspace.waterfallVisible';

export const App: React.FC = () => {
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [chordsEnabled, setChordsEnabled] = useState(false);
  const [staffSound, setStaffSound] = useState<{ documentId: string; target: StaffSoundTarget } | null>(null);
  const {
    documents,
    activeFileId,
    activeDocument: storedActiveDocument,
    activeFileName,
    abcCode: storedAbcCode,
    hydrationStatus,
    persistedDocumentIds,
    abcRevision,
    activeAnchor,
    setActiveAnchor,
    saveStatus,
    saveError,
    retrySave,
    loading,
    error,
    editingHistory,
    activeHistoryIndex,
    canUndo: storedCanUndo,
    canRedo: storedCanRedo,
    handleUndo,
    handleRedo,
    handleRevertTo,
    handleSelectFile: selectFile,
    handleAbcChange,
    handleUpdateMetadata,
    handleCreateDocument: createDocument,
    handleMeasureMutation,
    handleWholeScoreReplacement,
    handleProcessMusicXml: processMusicXml,
    handleDeleteDocument,
    handleDuplicateDocument,
    handleReorderDocument,
    handleAddAnnotation,
    handleAddAnnotations,
    handleUpdateAnnotation,
    handleDeleteAnnotation,
    handleSetAnnotations,
    handleDeleteAnnotations,
    handleRefreshDocuments,
  } = useDocumentStore();

  const backgroundImports = useBackgroundScoreImports({ documents, persistedDocumentIds, hydrationStatus, createDocument, selectDocument: selectFile });
  const activeImport = backgroundImports.activeJob;
  const activeDocument = activeImport ? undefined : storedActiveDocument;
  const abcCode = activeImport ? '' : storedAbcCode;
  const canUndo = !activeImport && storedCanUndo;
  const canRedo = !activeImport && storedCanRedo;
  const selectImport = backgroundImports.select;
  const handleSelectFile = useCallback((id: string) => { selectImport(null); selectFile(id); }, [selectImport, selectFile]);
  const handleCreateDocument = useCallback((abc: string, title: string) => { selectImport(null); return createDocument(abc, title); }, [selectImport, createDocument]);
  const handleProcessMusicXml = useCallback((data: ArrayBuffer | string, name: string) => { selectImport(null); return processMusicXml(data, name); }, [selectImport, processMusicXml]);

  const interfaceZoom = useInterfaceZoom();
  const aiProviders = useAIProviders();

  // Workspace tabbed panes & menu
  const {
    sheetVisible,
    paneOrientation,
    setPaneOrientation,
    paneOrder,
    paneSequence,
    sheetPaneOnRight,
    rearrangePane,
    paneMenuOpen,
    paneMenuRef,
    openSheetPane,
    openEditorPane,
    closeSheetPane,
    setSheetVisible,
    closePaneMenu,
    togglePaneMenu,
  } = useWorkspacePanes();

  const shellRef = useRef<HTMLDivElement>(null);
  const [waterfallVisible, setWaterfallVisible] = useState(() => window.localStorage.getItem(WATERFALL_VISIBLE_KEY) === 'true');
  useEffect(() => { window.localStorage.setItem(WATERFALL_VISIBLE_KEY, String(waterfallVisible)); }, [waterfallVisible]);

  const {
    zoom,
    setZoom,
    editorVisible,
    setEditorVisible,
    editorHeight,
    editorWidth,
    setEditorWidth,
    fittedPanelLayout,
    railCollapsed,
    setRailCollapsed,
    railActivePanel,
    setRailActivePanel,
    beginEditorResize,
    beginEditorResizeFromRight,
    beginEditorVerticalResize,
    beginEditorVerticalResizeFromBottom,
    beginRailResize,
  } = useWorkspaceLayout(interfaceZoom, {
    shellRef,
    vertical: paneOrientation === 'vertical',
    splitStack: paneOrientation === 'split-left' || paneOrientation === 'split-right',
    sheetVisible,
    waterfallVisible,
    chatAvailable: aiProviders.desktopAvailable,
  });

  const [waterfallPlayback, setWaterfallPlayback] = useState<WaterfallPlayback | null>(null);
  const [waterfallWidth, setWaterfallWidth] = useState(440);
  const waterfallLayoutRef = useRef<HTMLDivElement>(null);
  const clampWaterfallWidth = useCallback((width: number) => Math.max(240, Math.min(width, (waterfallLayoutRef.current?.clientWidth || 900) * 0.65)), []);
  const [waterfallHeight, setWaterfallHeight] = useState(320);
  const visiblePanes = paneSequence.filter((id) => id === 'sheet' ? sheetVisible : id === 'editor' ? editorVisible : waterfallVisible);
  const splitStack = useSplitStackLayout(shellRef, paneOrientation, paneSequence, visiblePanes);
  // Resize from the edge facing Sheet, so each gap has exactly one divider.
  const resizeFromEnd = (id: typeof paneSequence[number]) => sheetVisible
    ? visiblePanes.indexOf(id) < visiblePanes.indexOf('sheet') : visiblePanes[0] === id;
  const editorResizeFromEnd = resizeFromEnd('editor');
  const waterfallResizeFromEnd = resizeFromEnd('waterfall');
  const paneStyle = (id: typeof paneSequence[number]) => ({ '--pane-order': visiblePanes.indexOf(id) * 3 } as React.CSSProperties);
  const dividerStyle = (id: typeof paneSequence[number]) => ({ '--pane-order': visiblePanes.indexOf(id) * 3 + (resizeFromEnd(id) ? 1 : -1) } as React.CSSProperties);
  const clampWaterfallHeight = useCallback((height: number) => Math.max(180, Math.min(height, (shellRef.current?.clientHeight || 900) - 214)), []);
  const { beginResize: beginWaterfallResize } = useResizablePanel({
    initialSize: paneOrientation === 'vertical' ? waterfallHeight : waterfallWidth,
    clampSize: paneOrientation === 'vertical' ? clampWaterfallHeight : clampWaterfallWidth,
    onSizeChange: paneOrientation === 'vertical' ? setWaterfallHeight : setWaterfallWidth,
    direction: paneOrientation === 'vertical' ? (waterfallResizeFromEnd ? 'bottom' : 'top') : (waterfallResizeFromEnd ? 'right' : 'left'),
  });

  const horizontalEditorWidth = waterfallVisible ? editorWidth : fittedPanelLayout.editorPanelWidth;
  const clampEditorWithWaterfall = useCallback((width: number) => {
    const shell = shellRef.current;
    if (!shell?.clientWidth) return Math.max(140, width);
    const style = window.getComputedStyle(shell);
    const contentWidth = shell.clientWidth
      - (Number.parseFloat(style.paddingLeft) || 0)
      - (Number.parseFloat(style.paddingRight) || 0);
    const dividerWidth = [...shell.querySelectorAll<HTMLElement>(':scope > .editor-divider, :scope > .waterfall-divider')]
      .reduce((sum, divider) => sum + divider.clientWidth, 0);
    const waterfallPane = shell.querySelector<HTMLElement>('.waterfall-pane');
    const siblingWidth = sheetVisible ? 140 + (waterfallPane?.clientWidth || waterfallWidth) : 140;
    return Math.max(140, Math.min(width, contentWidth - siblingWidth - dividerWidth));
  }, [sheetVisible, waterfallWidth]);
  const { beginResize: beginEditorWithWaterfallResize } = useResizablePanel({
    initialSize: horizontalEditorWidth,
    getInitialSize: () => shellRef.current?.querySelector<HTMLElement>('.editor-pane')?.clientWidth || horizontalEditorWidth,
    clampSize: clampEditorWithWaterfall,
    onSizeChange: setEditorWidth,
    direction: editorResizeFromEnd ? 'right' : 'left',
  });
  const handleEditorResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (paneOrientation === 'vertical') {
      (editorResizeFromEnd ? beginEditorVerticalResizeFromBottom : beginEditorVerticalResize)(event);
    } else if (waterfallVisible) {
      // Keep the other fixed pane from absorbing the drag through flex shrink.
      const displayedWaterfallWidth = shellRef.current?.querySelector<HTMLElement>('.waterfall-pane')?.clientWidth;
      if (displayedWaterfallWidth && sheetVisible) setWaterfallWidth(displayedWaterfallWidth);
      beginEditorWithWaterfallResize(event);
    } else {
      (editorResizeFromEnd ? beginEditorResizeFromRight : beginEditorResize)(event);
    }
  };

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'integration' | 'providers' | undefined>();
  const [settingsRequestId, setSettingsRequestId] = useState(0);
  const [mcpSetupDeferred, setMcpSetupDeferred] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [newScoreModalOpen, setNewScoreModalOpen] = useState(false);
  const [videoExportModalOpen, setVideoExportModalOpen] = useState(false);
  const [editorFocusMeasure, setEditorFocusMeasure] = useState<number | null>(null);
  const [scoreNavigationAnchor, setScoreNavigationAnchor] = useState<ScoreAnchor | null>(null);
  const [playbackSourceRanges, setPlaybackSourceRanges] = useState<PlaybackSourceRanges | null>(null);

  const playbackPositionRef = useRef<PlaybackPosition>({
    currentSeconds: 0,
    isPlaying: false,
  });

  const openSettings = useCallback(() => {
    setSettingsInitialTab(undefined);
    setSettingsOpen(true);
  }, []);
  const openAnalysisSettings = useCallback(() => {
    setSettingsInitialTab('providers'); setSettingsRequestId(value => value + 1); setSettingsOpen(true);
  }, []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  useEffect(() => {
    const bridge = window.choraleMcp;
    if (!bridge) return;
    let active = true;
    const openIntegration = () => {
      setSettingsInitialTab('integration');
      setSettingsRequestId((value) => value + 1);
      setSettingsOpen(true);
    };
    const unsubscribe = bridge.onOpenSettings(openIntegration);
    void bridge.offerSetup().then((result) => {
      if (!active) return;
      if (result === 'open-settings') openIntegration();
      if (result === 'declined') setMcpSetupDeferred(true);
    }).catch(() => { /* Setup remains available in Settings if the offer fails. */ });
    return () => { active = false; unsubscribe(); };
  }, []);
  useEffect(() => {
    if (!mcpSetupDeferred) return;
    const timer = window.setTimeout(() => setMcpSetupDeferred(false), 10000);
    return () => window.clearTimeout(timer);
  }, [mcpSetupDeferred]);
  const openHistoryModal = useCallback(() => setHistoryModalOpen(true), []);
  const closeHistoryModal = useCallback(() => setHistoryModalOpen(false), []);
  const closeNewScoreModal = useCallback(() => setNewScoreModalOpen(false), []);
  const closeVideoExportModal = useCallback(() => setVideoExportModalOpen(false), []);

  // Keyboard shortcuts (Undo/Redo)
  useWorkspaceShortcuts({
    canUndo,
    canRedo,
    onUndo: handleUndo,
    onRedo: handleRedo,
  });

  // Score proposal & preview lifecycle
  const {
    scorePreview,
    displayAbc,
    handlePreviewScoreProposal,
    handleApplyScoreProposal,
    handleDiscardScoreProposal,
    handleExitScorePreview,
  } = useScorePreview({
    activeFileId,
    abcCode,
    abcRevision,
    activeAnchor,
    setActiveAnchor,
    handleWholeScoreReplacement,
    handleMeasureMutation,
  });

  const [draftSheetPreview, setDraftSheetPreview] = useState<{ documentId?: string; revision: number; source: string } | null>(null);
  const [transportPlaying, setTransportPlaying] = useState(false);
  const handleDraftSheetPreview = useCallback((source: string | null) => {
    setDraftSheetPreview((current) => source === null ? null
      : current?.source === source && current.documentId === activeDocument?.id && current.revision === abcRevision ? current
      : { source, documentId: activeDocument?.id, revision: abcRevision });
  }, [activeDocument?.id, abcRevision]);
  const draftSheetSource = !transportPlaying && !scorePreview && draftSheetPreview?.documentId === activeDocument?.id
    && draftSheetPreview?.revision === abcRevision ? draftSheetPreview.source : null;

  // ABC syntax compilation & validation lifecycle
  const {
    buildStatus,
    buildResult,
    tunes,
    canRenderScore,
    workspaceMessage,
    handleTuneRendered,
  } = useScoreBuild({
    activeDocument,
    displayAbc,
    abcRevision,
  });


  // A closed score pane must not leave the shared transport on a previous
  // revision. Reuse its prepared synthesis pipeline, without creating audio.
  const renderedSourceRef = useRef('');
  const scoreAnalysis = useScoreAnalysis(activeDocument, buildStatus !== 'invalid' && canRenderScore, aiProviders.analysisSelection);

  const displayPlaybackSourceKey = JSON.stringify([activeDocument?.id, displayAbc]);
  const [renderedPlaybackSourceKey, setRenderedPlaybackSourceKey] = useState<string | null>(null);
  const [measurePreviewRequest, setMeasurePreviewRequest] = useState<MeasurePreviewRequest | null>(null);
  const handlePreviewMeasure = (measure: number, source: string) => {
    setMeasurePreviewRequest({ measure, sourceKey: JSON.stringify([activeDocument?.id, source]), stop: playbackPositionRef.current.isPlaying });
  };
  const handlePlayFromMeasure = useCallback((measure: number) => {
    setMeasurePreviewRequest({ measure, sourceKey: displayPlaybackSourceKey, continuous: true, stop: playbackPositionRef.current.isPlaying });
  }, [displayPlaybackSourceKey]);
  const handlePlaySelection = useCallback((anchor: ScoreAnchor, loop: boolean) => {
    setMeasurePreviewRequest({ measure: anchor.startMeasure, endMeasure: anchor.endMeasure,
      sourceKey: displayPlaybackSourceKey, loop, restart: true });
  }, [displayPlaybackSourceKey]);
  const [editorSelectionRequest, setEditorSelectionRequest] = useState<{
    documentId: string; revision: number; anchor: ScoreAnchor;
  } | null>(null);
  const [askSelectionRequest, setAskSelectionRequest] = useState<AskSelectionRequest | null>(null);
  const handleEditSelection = (anchor: ScoreAnchor) => {
    if (!activeDocument) return;
    openEditorPane(setEditorVisible);
    setEditorSelectionRequest({ documentId: activeDocument.id, revision: abcRevision, anchor });
  };
  const handleAskSelection = (anchor: ScoreAnchor, newChat: boolean) => {
    if (!activeDocument) return;
    setRailCollapsed(false);
    setRailActivePanel('chat');
    setAskSelectionRequest({ fileId: activeDocument.id, revision: abcRevision, anchor, newChat });
  };
  const [previousPreviewSourceKey, setPreviousPreviewSourceKey] = useState(displayPlaybackSourceKey);
  if (previousPreviewSourceKey !== displayPlaybackSourceKey) {
    setPreviousPreviewSourceKey(displayPlaybackSourceKey);
    if (measurePreviewRequest?.sourceKey !== displayPlaybackSourceKey) setMeasurePreviewRequest(null);
  }
  const handlePlaybackTuneRendered = useCallback((rendered: abcjs.TuneObject[] | null) => {
    if (rendered?.length) renderedSourceRef.current = displayPlaybackSourceKey;
    setRenderedPlaybackSourceKey(rendered?.length ? displayPlaybackSourceKey : null);
    handleTuneRendered(rendered);
  }, [handleTuneRendered, displayPlaybackSourceKey]);
  useEffect(() => {
    if (sheetVisible || !canRenderScore || (tunes?.length && renderedSourceRef.current === displayPlaybackSourceKey)) return;
    try {
      const rendered = renderPlaybackScore(document.createElement('div'), displayAbc);
      handlePlaybackTuneRendered(rendered.length ? rendered : null);
    } catch {
      handlePlaybackTuneRendered(null);
    }
  }, [sheetVisible, canRenderScore, displayAbc, displayPlaybackSourceKey, handlePlaybackTuneRendered, tunes]);


  const { draggingPane, activeSnapTarget, handleTabPointerDown } = usePaneTabDrag({
    shellRef,
    bothPanesVisible: visiblePanes.length > 1,
    allowSplitStack: visiblePanes.length === 3,
    rearrangePane,
  });

  const paneMenu = <WorkspacePaneMenu
    paneMenuRef={paneMenuRef}
    sheetVisible={sheetVisible}
    editorVisible={editorVisible}
    waterfallVisible={waterfallVisible}
    onOpenSheet={() => openSheetPane(editorVisible)}
    onOpenEditor={() => openEditorPane(setEditorVisible)}
    onOpenWaterfall={() => { setWaterfallVisible(true); closePaneMenu(); }}
    paneOrientation={paneOrientation}
    onClose={closePaneMenu}
    onLayoutChange={(layout) => {
      setPaneOrientation(layout);
      if (layout === 'split-left' || layout === 'split-right') {
        setSheetVisible(true);
        setEditorVisible(true);
        setWaterfallVisible(true);
      }
      closePaneMenu();
    }}
  />;

  // Adjust state during render when activeFileId changes
  const [prevActiveFileId, setPrevActiveFileId] = useState(activeFileId);
  if (activeFileId !== prevActiveFileId) {
    setPrevActiveFileId(activeFileId);
    setEditorFocusMeasure(null);
    setScoreNavigationAnchor(null);
    setPlaybackSourceRanges(null);
  }

  // Adjust state during render when abcRevision changes
  const [prevAbcRevision, setPrevAbcRevision] = useState(abcRevision);
  if (abcRevision !== prevAbcRevision) {
    setPrevAbcRevision(abcRevision);
    setPlaybackSourceRanges(null);
  }

  const liveMetadata = useMemo(() => parseAbcHeaderMetadata(displayAbc), [displayAbc]);
  const scoreTitle = activeImport?.title || liveMetadata.title || activeDocument?.scoreInfo.title || activeFileName || 'Untitled score';
  const scoreComposer = liveMetadata.composer || activeDocument?.scoreInfo.composer || 'Unknown composer';
  const scoreKey = liveMetadata.key || activeDocument?.scoreInfo.key || 'C';
  const scoreMeter = liveMetadata.meter || activeDocument?.scoreInfo.meter || '4/4';
  const scoreTempoText = liveMetadata.tempoText || activeDocument?.scoreInfo.tempoText || (tunes?.[0]?.getBpm?.() ? `♩ = ${tunes[0].getBpm()}` : '♩ = 120');
  const scoreTempoBpm = liveMetadata.tempoBpm || (tunes?.[0]?.getBpm?.() ?? undefined);

  const handleMetadataChange = useCallback((updates: Partial<ScoreMetadata>) => {
    const effectiveUpdates = updates.subtitle !== undefined && !liveMetadata.title
      ? { title: scoreTitle, ...updates }
      : updates;
    handleUpdateMetadata(effectiveUpdates);
  }, [handleUpdateMetadata, liveMetadata.title, scoreTitle]);

  const totalMeasures = useMemo(() => {
    try {
      return extractScore(prepareAbcForPlayback(abcCode)).measures.length;
    } catch {
      return 0;
    }
  }, [abcCode]);

  const handleSelectAnchor = useCallback((anchor: ScoreAnchor | null) => {
    setScoreNavigationAnchor(null);
    setActiveAnchor(anchor);
  }, [setActiveAnchor]);

  const handleNavigateMeasure = useCallback((anchor: ScoreAnchor) => {
    setScoreNavigationAnchor(anchor);
  }, []);

  const getPlaybackPosition = useCallback(() => playbackPositionRef.current, []);

  const handlePlaybackPositionChange = useCallback((position: PlaybackPosition) => {
    playbackPositionRef.current = position;
    setTransportPlaying(position.isPlaying);
  }, []);

  const { exportState: exportStatus, exportDocument, dismissStatus: dismissExportStatus } = useScoreExport();

  const handleExportDocument = (fileId: string, format: ScoreExportFormat = 'musicxml') => {
    if (format === 'video') {
      const targetDoc = documents.find((doc) => doc.id === fileId);
      if (targetDoc && targetDoc.id !== activeFileId) {
        handleSelectFile(targetDoc.id);
      }
      setVideoExportModalOpen(true);
      return;
    }
    const targetDoc = documents.find((doc) => doc.id === fileId);
    if (targetDoc) {
      void exportDocument(targetDoc, format);
    }
  };

  useEffect(() => {
    if (exportStatus.status !== 'success' && exportStatus.status !== 'error') return undefined;
    const timeout = window.setTimeout(() => dismissExportStatus(), 3500);
    return () => window.clearTimeout(timeout);
  }, [exportStatus.status, dismissExportStatus]);

  usePluginMcpBridge({
    enabled: !activeImport,
    hasUnsavedChanges: saveStatus !== 'saved',
    documentId: activeDocument?.id,
    title: scoreTitle,
    revision: abcRevision,
    abcSource: displayAbc,
    annotations: activeDocument?.annotations || [],
    selection: activeAnchor,
    activeTab: editorVisible && !sheetVisible ? 'abc-editor' : 'sheet',
    isEditorVisible: editorVisible,
    sheetVisible,
    onApplyAnnotations: handleAddAnnotations,
    onReplaceScore: handleWholeScoreReplacement,
    onSetAnnotations: handleSetAnnotations,
    onDeleteAnnotations: handleDeleteAnnotations,
    onRefreshDocuments: handleRefreshDocuments,
  });

  return (
    <div className="chorale-app-shell">
      <div
        className={`workspace-body ${railCollapsed ? 'rail-collapsed' : ''}`}
        style={{
          gridTemplateColumns: `${fittedPanelLayout.fileRailWidth}px minmax(0, 1fr)`,
          '--file-rail-width': `${fittedPanelLayout.fileRailWidth}px`,
        } as React.CSSProperties}
      >
        <FileRail
          documents={documents}
          activeFileId={activeImport?.id || activeFileId}
          imports={backgroundImports.jobs}
          onSelectImport={backgroundImports.select}
          onSelectDocument={handleSelectFile}
          onFileLoaded={handleProcessMusicXml}
          onScanScore={window.choraleScan ? () => setScanModalOpen(true) : undefined}
          onNewScore={() => setNewScoreModalOpen(true)}
          onDeleteDocument={handleDeleteDocument}
          onDuplicateDocument={handleDuplicateDocument}
          onExportDocument={handleExportDocument}
          onReorderDocument={handleReorderDocument}
          loading={loading}
          error={error}
          collapsed={railCollapsed}
          onToggleCollapse={() => setRailCollapsed((c) => !c)}
          activePanel={railActivePanel}
          onActivePanelChange={setRailActivePanel}
          onBeginResize={beginRailResize}
          onOpenSettings={openSettings}
          onOpenHistory={openHistoryModal}
          historyCount={editingHistory.length}
          analysisPanel={<AnalysisPanel analysis={scoreAnalysis} ai={aiProviders} hasScore={Boolean(activeDocument)} onSettings={openAnalysisSettings} />}
          playbackPanel={<PlaybackPanel hasScore={Boolean(activeDocument)} chordsEnabled={chordsEnabled} onChordsEnabledChange={setChordsEnabled} />}
          chatPanel={aiProviders.desktopAvailable ? (
            <AgentChatPanel
              // The rail hides the panel without unmounting its composer or cancelling a response.
              open
              onClose={() => {
                setRailCollapsed(true);
                handleExitScorePreview();
              }}
              fileId={activeFileId}
              abcCode={abcCode}
              activeFileName={scoreTitle}
              revision={abcRevision}
              annotations={activeDocument?.annotations || []}
              activeAnchor={activeAnchor}
              askSelectionRequest={askSelectionRequest}
              onClearAnchor={() => handleSelectAnchor(null)}
              totalMeasures={totalMeasures}
              scoreMeter={scoreMeter}
              ai={aiProviders}
              onOpenSettings={openSettings}
              onNavigateMeasure={handleNavigateMeasure}
              onApplyAnnotations={handleAddAnnotations}
              onPreviewScoreProposal={handlePreviewScoreProposal}
              onApplyScoreProposal={handleApplyScoreProposal}
              onDiscardScoreProposal={handleDiscardScoreProposal}
            />
          ) : undefined}
        />

        <div className="central-column">
          <Header
            sheetVisible={sheetVisible}
            editorVisible={editorVisible}
            onToggleSheet={() => setSheetVisible((visible) => !visible)}
            onToggleEditor={() => setEditorVisible((visible) => !visible)}
            waterfallVisible={waterfallVisible}
            onToggleWaterfall={() => setWaterfallVisible((visible) => !visible)}
            activeFileName={scoreTitle}
            saveStatus={activeDocument || saveStatus === 'error' ? saveStatus : undefined}
            saveError={saveError}
            onRetrySave={retrySave}
            onSaveDraft={() => saveTextFile({
              suggestedName: 'chorale-workspace-draft.json',
              contents: JSON.stringify({ documents }, null, 2),
            }, 'application/json')}
            canRenderScore={activeDocument ? canRenderScore : undefined}
            hasPlayback={activeDocument ? (buildResult?.hasPlayback || false) : undefined}
            canUndo={activeDocument ? canUndo : false}
            canRedo={activeDocument ? canRedo : false}
            onUndo={handleUndo}
            onRedo={handleRedo}
          />
          {activeImport ? <BackgroundImportStage key={activeImport.id} job={activeImport}
            onCancel={() => backgroundImports.cancel(activeImport.id)} onRemove={() => backgroundImports.remove(activeImport.id)}
            onImportAnother={() => setScanModalOpen(true)} /> : <main
            className={`central-workspace ${sheetVisible ? 'sheet-open' : 'sheet-hidden'} ${editorVisible ? 'editor-open' : 'editor-hidden'}`}
            style={{
              '--editor-panel-width': editorVisible ? `${horizontalEditorWidth}px` : '0px',
              '--editor-panel-height': editorVisible ? `${editorHeight}px` : '0px',
            } as React.CSSProperties}
          >
          <div ref={waterfallLayoutRef} className={`waterfall-workspace ${waterfallVisible ? 'waterfall-open' : ''}`} style={{ '--waterfall-width': `${waterfallWidth}px` } as React.CSSProperties}>
          <div
            ref={shellRef}
            className={`score-editor-shell ${waterfallVisible ? 'waterfall-open' : ''} layout-${paneOrientation} order-${paneOrder} ${!sheetVisible ? 'sheet-hidden' : ''} ${!editorVisible ? 'editor-hidden' : ''}`}
            style={splitStack.shellStyle}
          >
            {sheetVisible && (
              <section
                className={`workspace-pane score-pane ${sheetPaneOnRight ? 'sheet-pane-on-right' : ''}`}
                style={splitStack.active ? splitStack.paneStyle('sheet') : { ...paneStyle('sheet'), ...(paneOrientation === 'vertical' ? { width: '100%', flex: '1 1 0', height: visiblePanes.length > 1 ? 'auto' : '100%' } : { flex: 1 }) }}
              >
                <div className="pane-tab-strip">
                  <div
                    className={`pane-tab active ${draggingPane === 'sheet' ? 'is-dragging' : ''}`}
                    role="tab"
                    aria-selected="true"
                    onPointerDown={handleTabPointerDown('sheet')}
                  >
                    <span className="pane-tab-title">Sheet</span>
                    <button
                      type="button"
                      className="pane-tab-close"
                      onClick={closeSheetPane}
                      title="Close Sheet pane"
                      aria-label="Close Sheet pane"
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                  {!editorVisible && (
                    <div className="pane-tab-actions">
                      <button
                        type="button"
                        className="workspace-add-tab-btn"
                        onClick={togglePaneMenu}
                        title="Open pane"
                        aria-label="Open pane"
                        aria-haspopup="menu"
                        aria-expanded={paneMenuOpen}
                      >
                        <Plus size={14} aria-hidden="true" />
                      </button>
                      {paneMenuOpen && paneMenu}
                    </div>
                  )}
                </div>

                <div className="workspace-pane-card score-workspace-card">
                  <ScoreCardHeader
                    title={scoreTitle}
                    zoom={zoom}
                    onZoomIn={() => setZoom((z) => clampSheetZoom(z + 10))}
                    onZoomOut={() => setZoom((z) => clampSheetZoom(z - 10))}
                    onResetZoom={() => setZoom(DEFAULT_SHEET_ZOOM)}
                  />

                  {!activeDocument && (
                    <section className="empty-sheet-placeholder" aria-labelledby="empty-score-heading">
                      <h2 id="empty-score-heading">Start a score</h2>
                      <span>Create a blank piano score or import an existing file.</span>
                      <div className="empty-score-actions">
                        <button type="button" onClick={() => setNewScoreModalOpen(true)}>New Score</button>
                        <button type="button" onClick={() => document.querySelector<HTMLInputElement>('.file-rail input[type="file"]')?.click()}>Import Score</button>
                      </div>
                    </section>
                  )}
                  {activeDocument && <>
                  {scorePreview && (
                    <div className="score-preview-banner" role="status">
                      <span>Previewing {scorePreview.proposal.span.startMeasure === scorePreview.proposal.span.endMeasure
                        ? `measure ${scorePreview.proposal.span.startMeasure}`
                        : `measures ${scorePreview.proposal.span.startMeasure}–${scorePreview.proposal.span.endMeasure}`}</span>
                      <button type="button" onClick={handleExitScorePreview}>Back to current</button>
                    </div>
                  )}

                  {abcCode.includes('% Chorale scan source:') && <p className="scan-completed-notice" role="status">Imported from a scan. Check notes, rhythms and voice assignments against the original.</p>}
                  <div className="score-canvas chorale-sheet-scroll">
                    <div className="score-sheet">
                      {buildStatus === 'invalid' && (
                        <div className="workspace-status-row invalid" role="alert">
                          <span className="workspace-status-indicator invalid">Invalid ABC</span>
                          <span>{workspaceMessage}</span>
                        </div>
                      )}

                      <div className="score-view-wrapper">
                        <ErrorBoundary
                          resetKey={displayPlaybackSourceKey}
                          onError={() => handlePlaybackTuneRendered(null)}
                          fallback={(_error, retry) => (
                            <div className="workspace-status-row invalid" role="alert">
                              <span>This score could not be displayed.</span>
                              <span>Your source remains available. Edit it or open another score to continue.</span>
                              <button type="button" onClick={() => openEditorPane(setEditorVisible)}>Open ABC source</button>
                              <button type="button" onClick={retry}>Retry score</button>
                            </div>
                          )}
                        >
                        <SheetMusicView
                          header={(
                            <ScoreMetadataHeader
                              title={scoreTitle}
                              subtitle={liveMetadata.subtitle}
                              composer={scoreComposer}
                              author={liveMetadata.author}
                              rhythm={liveMetadata.rhythm}
                              origin={liveMetadata.origin}
                              keySignature={scoreKey}
                              meter={scoreMeter}
                              tempoText={scoreTempoText}
                              tempoBpm={scoreTempoBpm}
                              onUpdateMetadata={handleMetadataChange}
                              disabled={Boolean(scorePreview)}
                            />
                          )}
                          activeStaffSoundKey={staffSound?.documentId === activeDocument.id ? staffSound.target.entryKey : undefined}
                          onOpenStaffSound={(target) => setStaffSound({ documentId: activeDocument.id, target })}
                          soundEditingDisabled={Boolean(scorePreview || draftSheetSource || displayAbc !== abcCode || !canRenderScore)}
                          abcCode={canRenderScore ? (draftSheetSource ?? displayAbc) : ''}
                          annotations={activeDocument?.annotations || []}
                          automaticAnalysis={!scorePreview && !draftSheetSource && displayAbc === abcCode && scoreAnalysis.result ? {
                            findings: scoreAnalysis.findings, modelName: scoreAnalysis.result.modelName, providerName: scoreAnalysis.result.providerName, display: scoreAnalysis.display,
                          } : undefined}
                          activeAnchor={activeAnchor}
                          navigationAnchor={scoreNavigationAnchor}
                          editorFocusMeasure={editorVisible ? editorFocusMeasure : null}
                          onPlayFromMeasure={handlePlayFromMeasure}
                          onPlaySelection={handlePlaySelection}
                          onEditSelection={handleEditSelection}
                          onAskSelection={aiProviders.desktopAvailable ? handleAskSelection : undefined}
                          onSelectAnchor={handleSelectAnchor}
                          onTuneRendered={draftSheetSource ? undefined : handlePlaybackTuneRendered}
                          documentId={activeDocument.id}
                          revision={abcRevision}
                          getPlaybackPosition={getPlaybackPosition}
                          zoom={zoom}
                          interfaceZoom={interfaceZoom.zoom}
                          onZoomChange={(newZoom) => setZoom(clampSheetZoom(newZoom))}
                          meter={scoreMeter}
                          onCreateAnnotation={handleAddAnnotation}
                          onUpdateAnnotation={handleUpdateAnnotation}
                          onDeleteAnnotation={handleDeleteAnnotation}
                        />
                        </ErrorBoundary>
                      </div>
                    </div>
                  </div>
                  </>}
                </div>
              </section>
            )}

            {editorVisible && visiblePanes.length > 1 && !splitStack.active && (
              <button
                type="button"
                className={`editor-divider ${paneOrientation === 'vertical' ? 'divider-horizontal' : 'divider-vertical'} ${sheetPaneOnRight ? 'sheet-pane-on-right' : ''}`}
                style={dividerStyle('editor')}
                aria-label="Resize ABC editor"
                onPointerDown={handleEditorResize}
              />
            )}

            {editorVisible && (
              <section
                className="workspace-pane editor-pane"
                style={splitStack.active ? splitStack.paneStyle('editor') : { ...paneStyle('editor'), ...(
                  paneOrientation === 'vertical'
                    ? {
                        width: '100%',
                        height: visiblePanes.length > 1 ? `${editorHeight}px` : '100%',
                        flex: visiblePanes.length > 1 ? 'none' : '1',
                      }
                    : {
                        width: visiblePanes.length > 1 ? `${horizontalEditorWidth}px` : '100%',
                        flex: visiblePanes.length > 1 ? 'none' : '1',
                      }
                ) }}
              >
                <div className="pane-tab-strip">
                  <div
                    className={`pane-tab active ${draggingPane === 'editor' ? 'is-dragging' : ''}`}
                    role="tab"
                    aria-selected="true"
                    onPointerDown={handleTabPointerDown('editor')}
                  >
                    <span className="pane-tab-title">ABC code</span>
                    <button
                      type="button"
                      className="pane-tab-close"
                      onClick={() => setEditorVisible(false)}
                      title="Close ABC source pane"
                      aria-label="Close ABC source pane"
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                  <div className="pane-tab-actions">
                    <button
                      type="button"
                      className="workspace-add-tab-btn"
                      onClick={togglePaneMenu}
                      title="Open pane"
                      aria-label="Open pane"
                      aria-haspopup="menu"
                      aria-expanded={paneMenuOpen}
                    >
                      <Plus size={14} aria-hidden="true" />
                    </button>
                    {paneMenuOpen && paneMenu}
                  </div>
                </div>

                <div
                  className="workspace-pane-card editor-workspace-card"
                  style={
                    splitStack.active || paneOrientation === 'vertical'
                      ? { width: '100%', height: '100%' }
                      : { width: visiblePanes.length > 1 ? `${horizontalEditorWidth}px` : '100%' }
                  }
                >
                  <AbcEditor
                    abcCode={abcCode}
                    onAbcChange={handleAbcChange}
                    documentId={activeDocument?.id}
                    revision={abcRevision}
                    activeAnchor={activeAnchor}
                    focusSelectionRequest={editorSelectionRequest}
                    onSelectAnchor={handleSelectAnchor}
                    onNavigateMeasure={handleNavigateMeasure}
                    onMeasureMutation={handleMeasureMutation}
                    playbackSourceRanges={playbackSourceRanges}
                    onPreviewMeasure={handlePreviewMeasure}
                    onDraftPreview={handleDraftSheetPreview}
                    onFocusMeasure={setEditorFocusMeasure}
                    validationState={buildStatus}
                    validationMessage={workspaceMessage}
                    visible={editorVisible}
                  />
                </div>
              </section>
            )}

            {visiblePanes.length === 0 && (
              <div className="workspace-empty-panes" role="status">
                <div className="workspace-empty-panes-card">
                  <div className="workspace-empty-icon">
                    <FileMusic size={32} aria-hidden="true" />
                  </div>
                  <h3>No panes open</h3>
                  <p>Open Sheet, ABC source, or Waterfall to view score content.</p>
                  <div className="workspace-empty-actions">
                    <button
                      type="button"
                      className="workspace-add-tab-btn empty-state-btn"
                      onClick={togglePaneMenu}
                      aria-haspopup="menu"
                      aria-expanded={paneMenuOpen}
                    >
                      <Plus size={15} aria-hidden="true" />
                      <span>Open Pane</span>
                    </button>
                    {paneMenuOpen && paneMenu}
                  </div>
                </div>
              </div>
            )}
            {waterfallVisible && <>
              {sheetVisible && !splitStack.active && <button
                type="button"
                className={`waterfall-divider ${paneOrientation === 'vertical' ? 'divider-horizontal' : ''}`}
                style={dividerStyle('waterfall')}
                aria-label="Resize Waterfall pane"
                onPointerDown={beginWaterfallResize}
                onKeyDown={(event) => {
                  const vertical = paneOrientation === 'vertical';
                  const shrinkKey = vertical ? 'ArrowUp' : 'ArrowLeft';
                  const growKey = vertical ? 'ArrowDown' : 'ArrowRight';
                  if (event.key !== shrinkKey && event.key !== growKey) return;
                  event.preventDefault();
                  const delta = (event.key === growKey ? 24 : -24) * (waterfallResizeFromEnd ? 1 : -1);
                  if (vertical) setWaterfallHeight((height) => clampWaterfallHeight(height + delta));
                  else setWaterfallWidth((width) => clampWaterfallWidth(width + delta));
                }}
              ><span /></button>}
              <WaterfallPane
                playback={canRenderScore ? waterfallPlayback : null}
                onClose={() => setWaterfallVisible(false)}
                onTabPointerDown={handleTabPointerDown('waterfall')}
                dragging={draggingPane === 'waterfall'}
                style={splitStack.active ? splitStack.paneStyle('waterfall') : { ...paneStyle('waterfall'), ...(paneOrientation === 'vertical'
                  ? { width: '100%', height: visiblePanes.length > 1 ? `${waterfallHeight}px` : '100%', flex: sheetVisible ? '0 0 auto' : '1 1 0' }
                  : { flex: sheetVisible ? '0 1 var(--waterfall-width)' : '1 1 0' }) }}
                actions={!sheetVisible && !editorVisible ? <div className="pane-tab-actions">
                  <button type="button" className="workspace-add-tab-btn" onClick={togglePaneMenu} title="Open pane" aria-label="Open pane" aria-haspopup="menu" aria-expanded={paneMenuOpen}><Plus size={14} aria-hidden="true" /></button>
                  {paneMenuOpen && paneMenu}
                </div> : null}
              />
            </>}
            {splitStack.active && splitStack.hasColumns && <button
              type="button" role="separator" aria-label="Resize split columns" aria-orientation="vertical"
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(splitStack.columns * 100)}
              className="stack-divider stack-column-divider chorale-pane-divider" style={{ gridColumn: 2, gridRow: '1 / -1' }}
              onPointerDown={splitStack.beginColumnResize} onKeyDown={splitStack.onColumnKeyDown}
            ><span /></button>}
            {splitStack.active && splitStack.hasRows && <button
              type="button" role="separator" aria-label="Resize stacked panes" aria-orientation="horizontal"
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(splitStack.rows * 100)}
              className="stack-divider stack-row-divider chorale-pane-divider" style={{ gridColumn: splitStack.stackColumn, gridRow: 2 }}
              onPointerDown={splitStack.beginRowResize} onKeyDown={splitStack.onRowKeyDown}
            ><span /></button>}
            {draggingPane && <PaneSnapOverlay activeSnapTarget={activeSnapTarget} paneCount={visiblePanes.length} />}
          </div>
          </div>

          {activeDocument && (
            <div className="playback-dock-container">
              <AudioPlayer
                staffSoundTarget={staffSound?.documentId === activeDocument.id ? staffSound.target : null}
                onCloseStaffSound={() => setStaffSound(null)}
                soundEditingDisabled={Boolean(scorePreview || draftSheetSource || displayAbc !== abcCode || !canRenderScore)}
                onStaffInstrumentChange={(staff, program) => {
                  if (!scorePreview && !draftSheetSource && displayAbc === abcCode && canRenderScore) {
                    handleAbcChange(setStaffInstrument(abcCode, staff, program));
                  }
                }}
                onWaterfallPlaybackChange={setWaterfallPlayback}
                documentId={activeDocument.id}
                abcCode={displayAbc}
                tunes={canRenderScore ? tunes : null}
                sourceKey={renderedPlaybackSourceKey}
                totalMeasures={totalMeasures}
                activeAnchor={activeAnchor}
                measurePreviewRequest={measurePreviewRequest}
                chordsEnabled={chordsEnabled}
                onPlaybackPositionChange={handlePlaybackPositionChange}
                onPlaybackSourceRangesChange={setPlaybackSourceRanges}
              />
            </div>
          )}

          </main>}
        </div>
      </div>
      {scanModalOpen && <ScoreScanModal onClose={() => setScanModalOpen(false)} onImport={backgroundImports.start} />}
      {backgroundImports.connectionError && <div className="export-status-toast" role="alert">{backgroundImports.connectionError}</div>}
      {mcpSetupDeferred && <div className="export-status-toast" role="status">You can set up MCP integration later in Settings → Integration.</div>}
      <WorkspaceModals
        aiProviders={aiProviders}
        settingsOpen={settingsOpen}
        settingsInitialTab={settingsInitialTab}
        settingsRequestId={settingsRequestId}
        onCloseSettings={closeSettings}
        interfaceZoom={interfaceZoom.zoom}
        onInterfaceZoomChange={interfaceZoom.setZoom}
        historyModalOpen={historyModalOpen}
        onCloseHistoryModal={closeHistoryModal}
        scoreTitle={scoreTitle}
        scoreComposer={scoreComposer}
        scoreKey={scoreKey}
        scoreMeter={scoreMeter}
        scoreTempoBpm={scoreTempoBpm}
        editingHistory={editingHistory}
        activeHistoryIndex={activeHistoryIndex}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onRevertTo={handleRevertTo}
        newScoreModalOpen={newScoreModalOpen}
        onCloseNewScoreModal={closeNewScoreModal}
        onCreateDocument={handleCreateDocument}
        videoExportModalOpen={videoExportModalOpen}
        onCloseVideoExportModal={closeVideoExportModal}
        exportStatus={exportStatus}
        abcSource={displayAbc}
      />
    </div>
  );
};

export default App;
