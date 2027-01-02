import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
  type DropAnimation,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  AlertCircle,
  ChevronRight,
  Copy,
  Download,
  FileAudio,
  FileCode,
  FileMusic,
  FileText,
  Film,
  FolderOpen,
  History,
  MessageSquare,
  MoreHorizontal,
  PanelLeft,
  PanelLeftClose,
  Plus,
  Search,
  ScanLine,
  Settings,
  SlidersHorizontal,
  Trash2,
  ScanSearch,
  X,
} from 'lucide-react';
import type { FileDocument } from '../types/document';
import type { ScoreImportJob } from '../types/scoreScan';
import type { ScoreExportFormat } from '../hooks/useScoreExport';
import { DeleteFileConfirmModal } from './DeleteFileConfirmModal';


type RailPanel = 'files' | 'analysis' | 'playback' | 'chat';
type DropPlacement = 'before' | 'after';

const fileOrdersMatch = (first: string[], second: string[]) => (
  first.length === second.length
  && first.every((fileId, index) => fileId === second[index])
);

type SortableTransform = {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
};

const normalizeSortableTransform = (
  transform: SortableTransform | null,
  interfaceZoom: number,
) => {
  if (!transform) return null;
  const scale = Number.isFinite(interfaceZoom) && interfaceZoom > 0 ? interfaceZoom : 1;
  return {
    ...transform,
    x: transform.x / scale,
    y: transform.y / scale,
  };
};

interface ContextMenuState {
  fileId: string;
  x: number;
  y: number;
}

interface FileRailProps {

  documents: FileDocument[];
  imports?: ScoreImportJob[];
  onSelectImport?: (jobId: string) => void;
  activeFileId: string;
  onSelectDocument: (fileId: string) => void;
  onFileLoaded: (fileData: ArrayBuffer | string, fileName: string) => void;
  onNewScore?: () => void;
  onScanScore?: () => void;
  onDeleteDocument?: (fileId: string) => void;
  onDuplicateDocument?: (fileId: string) => void;
  onExportDocument?: (fileId: string, format: ScoreExportFormat) => void;
  onReorderDocument?: (
    sourceFileId: string,
    targetFileId: string,
    placement: DropPlacement,
  ) => void;
  loading?: boolean;
  error?: string | null;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  activePanel?: RailPanel;
  onActivePanelChange?: (panel: RailPanel) => void;
  onBeginResize?: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onOpenSettings?: () => void;
  onOpenHistory?: () => void;
  historyCount?: number;
  chatPanel?: React.ReactNode;
  analysisPanel?: React.ReactNode;
  playbackPanel?: React.ReactNode;
}

interface FileItemTextProps {
  document: FileDocument;
}

const FileItemText: React.FC<FileItemTextProps> = ({ document }) => {
  const lastReason = document.versions?.[document.versions.length - 1]?.reason;
  const fileState = lastReason === 'manual-edit' ? 'edited' : 'original';

  return (
    <span className="file-item-info">
      <span className="file-item-name">{document.scoreInfo.title || document.name}</span>
      <span className="file-item-meta">
        {document.sourceType === 'mxl'
          ? 'MXL'
          : document.sourceType === 'abc'
            ? 'ABC'
            : 'MusicXML'} · {fileState}
      </span>
    </span>
  );
};

interface SortableFileItemProps {
  document: FileDocument;
  active: boolean;
  index: number;
  documentCount: number;
  canReorder: boolean;
  interfaceZoom: number;
  reducedMotion: boolean;
  onSelectDocument: (fileId: string) => void;
  menuOpen: boolean;
  onContextMenu: (fileId: string, point: { clientX: number; clientY: number }, trigger: HTMLElement) => void;
  onKeyboardReorder: (fileId: string, direction: -1 | 1) => void;
}

const SortableFileItem: React.FC<SortableFileItemProps> = ({
  document,
  active,
  index,
  documentCount,
  canReorder,
  interfaceZoom,
  reducedMotion,
  onSelectDocument,
  menuOpen,
  onContextMenu,
  onKeyboardReorder,
}) => {
  const {
    isDragging,
    listeners,
    setNodeRef,
    transform,
    transition,
  } = useSortable({
    id: document.id,
    disabled: !canReorder,
    transition: reducedMotion
      ? null
      : {
          duration: 180,
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        },
  });
  const normalizedTransform = normalizeSortableTransform(transform, interfaceZoom);

  const selectRef = useRef<HTMLButtonElement>(null);
  const title = document.scoreInfo.title || document.name;

  const handleContextMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    if (selectRef.current) onContextMenu(document.id, event, selectRef.current);
  };

  const handleSelectKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowUp' && index > 0) {
      event.preventDefault();
      onKeyboardReorder(document.id, -1);
    }
    if (event.key === 'ArrowDown' && index < documentCount - 1) {
      event.preventDefault();
      onKeyboardReorder(document.id, 1);
    }
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      onContextMenu(document.id, { clientX: rect.left, clientY: rect.bottom }, event.currentTarget);
    }
  };

  return (
    <div
      ref={setNodeRef}
      data-file-id={document.id}
      className={`file-item ${active ? 'active' : ''} ${canReorder ? 'reorderable' : ''} ${isDragging ? 'dragging' : ''}`}
      style={{
        transform: CSS.Transform.toString(normalizedTransform),
        transition,
      }}
      onContextMenu={handleContextMenu}
      {...listeners}
    >
      <button
        type="button"
        ref={selectRef}
        className={`file-item-select file-row ${active ? 'active' : ''}`}
        aria-current={active ? 'page' : undefined}
        onClick={() => onSelectDocument(document.id)}
        aria-label={`Open ${title}`}
        aria-describedby={canReorder ? 'file-reorder-help' : undefined}
        onKeyDown={handleSelectKeyDown}
      >
        <FileItemText document={document} />
      </button>
      <button
        type="button"
        className="file-item-menu-trigger"
        aria-label={`Actions for ${title}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          onContextMenu(document.id, { clientX: rect.left, clientY: rect.bottom }, event.currentTarget);
        }}
      >
        <MoreHorizontal size={16} aria-hidden="true" />
      </button>
    </div>
  );
};

interface FileItemContextMenuProps {
  fileId: string;
  x: number;
  y: number;
  interfaceZoom: number;
  documents: FileDocument[];
  activeFileId: string;
  onOpen: () => void;
  onDuplicate: () => void;
  onExport: (format: ScoreExportFormat) => void;
  onDelete: () => void;
  onClose: (restoreFocus?: boolean) => void;
}


const CONTEXT_MENU_WIDTH = 208;
const CONTEXT_MENU_HEIGHT_ESTIMATE = 208;

const FileItemContextMenu: React.FC<FileItemContextMenuProps> = ({
  fileId,
  x,
  y,
  interfaceZoom,
  documents,
  activeFileId,
  onOpen,
  onDuplicate,
  onExport,
  onDelete,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const exportTriggerRef = useRef<HTMLButtonElement>(null);
  const focusExportOption = useRef(false);
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const document = documents.find((doc) => doc.id === fileId);
  const isActive = fileId === activeFileId;

  useLayoutEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [fileId]);

  useLayoutEffect(() => {
    if (submenuOpen && focusExportOption.current) {
      submenuRef.current?.querySelector('button')?.focus({ preventScroll: true });
      focusExportOption.current = false;
    }
  }, [submenuOpen]);

  const openExportFromKeyboard = () => {
    if (submenuOpen) submenuRef.current?.querySelector('button')?.focus();
    else {
      focusExportOption.current = true;
      setSubmenuOpen(true);
    }
  };

  useEffect(() => {
    if (!menuRef.current) return undefined;

    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const handleScroll = () => onClose();

    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [onClose]);

  if (!document) return null;

  // Pointer coordinates are screen-space pixels, but the menu is rendered inside
  // the body's interface zoom, which multiplies its fixed-position coordinates.
  const uiZoom = Number.isFinite(interfaceZoom) && interfaceZoom > 0 ? interfaceZoom : 1;
  const viewportWidth = window.innerWidth / uiZoom;
  const viewportHeight = window.innerHeight / uiZoom;
  const left = Math.max(8, Math.min(x / uiZoom, viewportWidth - CONTEXT_MENU_WIDTH - 8));
  const top = Math.max(8, Math.min(y / uiZoom, viewportHeight - CONTEXT_MENU_HEIGHT_ESTIMATE - 8));

  return (
    <div
      ref={menuRef}
      className="file-context-menu"
      style={{ left, top }}
      role="menu"
      aria-label={`Actions for ${document.scoreInfo.title || document.name}`}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        const target = event.target as HTMLElement;
        const withinExport = submenuRef.current?.contains(target);
        if (event.key === 'Tab' || event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (event.key === 'ArrowRight' && target === exportTriggerRef.current) {
          event.preventDefault();
          openExportFromKeyboard();
        } else if (event.key === 'ArrowLeft' && withinExport) {
          event.preventDefault();
          setSubmenuOpen(false);
          exportTriggerRef.current?.focus();
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          const scope = withinExport ? submenuRef.current : menuRef.current;
          const items = Array.from(scope?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
            .filter((button) => withinExport || !submenuRef.current?.contains(button));
          const index = items.indexOf(target as HTMLButtonElement);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
            : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          items[next]?.focus({ preventScroll: true });
        }
      }}
    >
      <div className="file-context-menu-heading">
        <span className="file-context-menu-title" title={document.scoreInfo.title || document.name}>
          {document.scoreInfo.title || document.name}
        </span>
      </div>
      <button
        type="button"
        role="menuitem"
        className="file-context-menu-item"
        onClick={() => {
          onOpen();
          onClose();
        }}
        disabled={isActive}
        title={isActive ? 'This file is already open' : undefined}
      >
        <FolderOpen size={15} aria-hidden="true" />
        <span>Open</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="file-context-menu-item"
        onClick={() => {
          onDuplicate();
          onClose();
        }}
      >
        <Copy size={15} aria-hidden="true" />
        <span>Duplicate</span>
      </button>
      <div
        className="file-context-menu-group"
        onMouseEnter={() => setSubmenuOpen(true)}
        onMouseLeave={() => {
          if (!submenuRef.current?.contains(menuRef.current?.ownerDocument.activeElement ?? null)) setSubmenuOpen(false);
        }}
      >
        <button
          type="button"
          role="menuitem"
          ref={exportTriggerRef}
          aria-haspopup="menu"
          aria-expanded={submenuOpen}
          className="file-context-menu-item file-context-menu-export"
          onClick={openExportFromKeyboard}
        >
          <Download size={15} aria-hidden="true" />
          <span>Export</span>
          <ChevronRight size={13} aria-hidden="true" className="file-context-menu-chevron" />
        </button>
        {submenuOpen && (
          <div ref={submenuRef} className="file-context-menu-submenu" role="menu" aria-label="Export options">
            <button
              type="button"
              role="menuitem"
              className="file-context-menu-item"
              onClick={() => {
                setSubmenuOpen(false);
                onExport('abc');
                onClose();
              }}
            >
              <FileCode size={15} aria-hidden="true" />
              <span>ABC (.abc)</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="file-context-menu-item"
              onClick={() => {
                setSubmenuOpen(false);
                onExport('musicxml');
                onClose();
              }}
            >
              <FileMusic size={15} aria-hidden="true" />
              <span>MusicXML (.musicxml)</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="file-context-menu-item"
              onClick={() => {
                setSubmenuOpen(false);
                onExport('pdf');
                onClose();
              }}
            >
              <FileText size={15} aria-hidden="true" />
              <span>PDF (.pdf)</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="file-context-menu-item"
              onClick={() => {
                setSubmenuOpen(false);
                onExport('audio');
                onClose();
              }}
            >
              <FileAudio size={15} aria-hidden="true" />
              <span>Audio (.wav)</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="file-context-menu-item"
              onClick={() => {
                setSubmenuOpen(false);
                onExport('video');
                onClose();
              }}
            >
              <Film size={15} aria-hidden="true" />
              <span>Video</span>
            </button>
          </div>

        )}
      </div>
      <button
        type="button"
        role="menuitem"
        className="file-context-menu-item danger"
        onClick={() => {
          onDelete();
        }}
      >
        <Trash2 size={15} aria-hidden="true" />
        <span>Delete</span>
      </button>
    </div>
  );
};

export const FileRail: React.FC<FileRailProps> = ({
  documents,
  imports = [],
  onSelectImport,
  activeFileId,
  onSelectDocument,
  onFileLoaded,
  onNewScore,
  onScanScore,
  onDeleteDocument,
  onDuplicateDocument,
  onExportDocument,
  onReorderDocument,
  loading = false,
  error = null,
  collapsed = false,
  onToggleCollapse,
  activePanel: activePanelProp,
  onActivePanelChange,
  onBeginResize,
  onOpenSettings,
  onOpenHistory,
  historyCount = 0,
  chatPanel,
  analysisPanel,
  playbackPanel,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [internalActivePanel, setInternalActivePanel] = useState<RailPanel>('files');
  const activePanel = activePanelProp ?? internalActivePanel;
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [documentOrder, setDocumentOrder] = useState<string[]>(() => (
    documents.map((document) => document.id)
  ));
  const [searchQuery, setSearchQuery] = useState('');
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const contextMenuTriggerRef = useRef<HTMLElement | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FileDocument | null>(null);
  const reducedMotion = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const interfaceZoom = typeof window !== 'undefined'
    ? Number.parseFloat(
        window.getComputedStyle(document.documentElement).getPropertyValue('--ui-zoom'),
      ) || 1
    : 1;
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
  );

  useEffect(() => {
    const nextOrder = documents.map((document) => document.id);
    setDocumentOrder((currentOrder) => (
      fileOrdersMatch(currentOrder, nextOrder) ? currentOrder : nextOrder
    ));
  }, [documents]);

  const orderedDocuments = useMemo(() => {
    const documentsById = new Map(documents.map((document) => [document.id, document]));
    const ordered = documentOrder
      .map((fileId) => documentsById.get(fileId))
      .filter((document): document is FileDocument => Boolean(document));
    const orderedIds = new Set(documentOrder);
    const newDocuments = documents.filter((document) => !orderedIds.has(document.id));
    return [
      ...newDocuments,
      ...ordered,
    ];
  }, [documentOrder, documents]);

  const filteredDocuments = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return orderedDocuments;
    return orderedDocuments.filter((doc) => {
      const title = (doc.scoreInfo.title || '').toLowerCase();
      const name = (doc.name || '').toLowerCase();
      const composer = (doc.scoreInfo.composer || '').toLowerCase();
      return title.includes(query) || name.includes(query) || composer.includes(query);
    });
  }, [orderedDocuments, searchQuery]);

  const activeDragDocument = activeDragId
    ? orderedDocuments.find((document) => document.id === activeDragId)
    : undefined;
  const dropAnimation: DropAnimation | null = reducedMotion
    ? null
    : {
        duration: 180,
        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
      };

  const setActivePanel = (panel: RailPanel) => {
    if (onActivePanelChange) {
      onActivePanelChange(panel);
    } else {
      setInternalActivePanel(panel);
    }
  };

  const handleTabClick = (panel: RailPanel) => {
    if (activePanel === panel) {
      onToggleCollapse?.();
    } else {
      setActivePanel(panel);
      if (collapsed) onToggleCollapse?.();
    }
  };

  const handleToggleExpand = () => {
    // Re-expanding restores the last focused panel tab, which stays tracked
    // (and persisted) even while the rail is collapsed.
    onToggleCollapse?.();
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (readerEvent) => {
      if (readerEvent.target?.result) {
        onFileLoaded(readerEvent.target.result, file.name);
      }
    };
    if (file.name.endsWith('.mxl')) {
      reader.readAsArrayBuffer(file);
    } else {
      reader.readAsText(file);
    }
  };

  const commitOrder = (sourceFileId: string, nextOrder: string[]) => {
    const sourceIndex = nextOrder.indexOf(sourceFileId);
    if (!onReorderDocument || sourceIndex === -1) return;

    if (sourceIndex === 0 && nextOrder.length > 1) {
      onReorderDocument(sourceFileId, nextOrder[1], 'before');
    } else if (sourceIndex > 0) {
      onReorderDocument(sourceFileId, nextOrder[sourceIndex - 1], 'after');
    }
  };

  const reorderByIndex = (sourceFileId: string, targetIndex: number) => {
    const sourceIndex = documentOrder.indexOf(sourceFileId);
    if (sourceIndex === -1 || targetIndex < 0 || targetIndex >= documentOrder.length) return;

    const nextOrder = arrayMove(documentOrder, sourceIndex, targetIndex);
    if (fileOrdersMatch(nextOrder, documentOrder)) return;
    setDocumentOrder(nextOrder);
    commitOrder(sourceFileId, nextOrder);
  };

  const handleDragStart = ({ active }: DragStartEvent) => {
    setActiveDragId(String(active.id));
    setContextMenu(null);
  };

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveDragId(null);
    if (!over || active.id === over.id) return;

    const sourceFileId = String(active.id);
    const targetIndex = documentOrder.indexOf(String(over.id));
    reorderByIndex(sourceFileId, targetIndex);
  };

  const openContextMenu = (fileId: string, point: { clientX: number; clientY: number }, trigger: HTMLElement) => {
    contextMenuTriggerRef.current = trigger;
    setContextMenu({ fileId, x: point.clientX, y: point.clientY });
  };

  const closeContextMenu = useCallback((restoreFocus = true) => {
    setContextMenu(null);
    if (restoreFocus) contextMenuTriggerRef.current?.focus({ preventScroll: true });
    contextMenuTriggerRef.current = null;
  }, []);

  const handleContextOpen = () => {
    if (!contextMenu) return;
    const fileId = contextMenu.fileId;
    if (fileId !== activeFileId) {
      onSelectDocument(fileId);
    }
  };

  const handleContextDuplicate = () => {
    if (contextMenu && onDuplicateDocument) {
      onDuplicateDocument(contextMenu.fileId);
    }
  };

  const handleContextExport = (format: ScoreExportFormat) => {
    if (!contextMenu) return;
    const fileId = contextMenu.fileId;
    if (onExportDocument) {
      onExportDocument(fileId, format);
    }
  };

  const handleContextDelete = () => {
    if (!contextMenu) return;
    const target = documents.find((doc) => doc.id === contextMenu.fileId);
    if (target) {
      setDeleteTarget(target);
    }
    closeContextMenu();
  };

  const handleConfirmDelete = () => {
    if (deleteTarget && onDeleteDocument) {
      onDeleteDocument(deleteTarget.id);
    }
    setDeleteTarget(null);
  };

  const canReorder = Boolean(onReorderDocument && documents.length > 1 && !searchQuery.trim());

  return (
    <aside className={`file-rail ${collapsed ? 'collapsed' : ''}`} aria-label="Workspace panels">
      <nav className="file-rail-tabs" aria-label="Workspace panels">
        <button
          type="button"
          className="file-rail-tab rail-toggle"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          onClick={handleToggleExpand}
        >
          {collapsed
            ? <PanelLeft size={18} aria-hidden="true" />
            : <PanelLeftClose size={18} aria-hidden="true" />}
        </button>
        <div className="file-rail-tablist" role="tablist" aria-label="Workspace panels">
          <button
            type="button"
            className={`file-rail-tab ${!collapsed && activePanel === 'files' ? 'active' : ''}`}
            role="tab"
            aria-selected={!collapsed && activePanel === 'files'}
            aria-controls="files-panel"
            aria-label="Files"
            title="Files"
            onClick={() => handleTabClick('files')}
          >
            <FolderOpen size={18} aria-hidden="true" />
            <span className="file-rail-tab-label">Files</span>
          </button>
          <button
            type="button"
            className={`file-rail-tab ${!collapsed && activePanel === 'analysis' ? 'active' : ''}`}
            role="tab"
            aria-selected={!collapsed && activePanel === 'analysis'}
            aria-controls="analysis-panel"
            aria-label="Analysis"
            title="Analysis"
            onClick={() => handleTabClick('analysis')}
          >
            <ScanSearch size={18} aria-hidden="true" />
            <span className="file-rail-tab-label">Analysis</span>
          </button>
          {playbackPanel && (
            <button
              type="button"
              className={`file-rail-tab ${!collapsed && activePanel === 'playback' ? 'active' : ''}`}
              role="tab"
              aria-selected={!collapsed && activePanel === 'playback'}
              aria-controls="playback-panel"
              aria-label="Playback"
              title="Playback"
              onClick={() => handleTabClick('playback')}
            >
              <SlidersHorizontal size={18} aria-hidden="true" />
              <span className="file-rail-tab-label">Playback</span>
            </button>
          )}
          {chatPanel && (
            <button
              type="button"
              id="chat-tab"
              className={`file-rail-tab ${!collapsed && activePanel === 'chat' ? 'active' : ''}`}
              role="tab"
              aria-selected={!collapsed && activePanel === 'chat'}
              aria-controls="chat-panel"
              aria-label="Chat"
              title="Chat"
              onClick={() => handleTabClick('chat')}
            >
              <MessageSquare size={18} aria-hidden="true" />
            <span className="file-rail-tab-label">Chat</span>
            </button>
          )}
        </div>
        <button type="button" className="file-rail-tab" aria-label="History" title="History" onClick={onOpenHistory} disabled={!onOpenHistory}>
          <History size={18} aria-hidden="true" /><span className="file-rail-tab-label">History</span>
          {historyCount > 0 && <span className="sr-only">{historyCount} revisions</span>}
        </button>
        <button
          type="button"
          className="file-rail-tab settings"
          aria-label="Settings"
          title="Settings"
          onClick={onOpenSettings}
        >
          <Settings size={18} aria-hidden="true" />
        </button>
      </nav>

      <div className="file-rail-panel-stack" hidden={collapsed}>
        <section
          className="file-rail-section"
          id="files-panel"
          role="tabpanel"
          aria-labelledby="files-tab-title"
          hidden={collapsed || activePanel !== 'files'}
        >
          <div className="rail-section-header">
            <h2 className="rail-section-title" id="files-tab-title">Files</h2>
          </div>
          <div className="file-create-actions">
            <button
              type="button"
              className="import-btn file-action-row"
              onClick={onNewScore}
              disabled={loading}
              title="Create a blank piano score"
            >
              <Plus size={15} aria-hidden="true" />
              <span>New Score</span>
            </button>
            <button
              type="button"
              className="import-btn file-action-row"
              onClick={() => fileInputRef.current?.click()}
              disabled={loading}
              title="Import an ABC, MusicXML, or MXL score"
            >
              <FileMusic size={15} aria-hidden="true" />
              <span>Import score</span>
            </button>
            {onScanScore && <button type="button" className="import-btn file-action-row" onClick={onScanScore} disabled={loading} title="Recognize printed sheet music locally">
              <ScanLine size={15} aria-hidden="true" /><span>Scan PDF / PNG</span>
            </button>}
          </div>
          <div className="file-search-container">
            <Search size={14} className="file-search-icon" aria-hidden="true" />
            <input
              type="text"
              className="file-search-input"
              placeholder="Search scores…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setSearchQuery('');
                }
              }}
              aria-label="Search scores"
              spellCheck={false}
            />
            {searchQuery && (
              <button
                type="button"
                className="file-search-clear"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                title="Clear search"
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileChange}
            accept=".xml,.musicxml,.mxl,.abc"
            hidden
          />
          <p className="sr-only" id="file-reorder-help">
            Drag a file row to reorder. Use Arrow Up or Arrow Down while its file
            name is focused for keyboard reordering.
          </p>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={handleDragStart}
            onDragCancel={() => setActiveDragId(null)}
            onDragEnd={handleDragEnd}
          >
            <SortableContext
              items={filteredDocuments.map((doc) => doc.id)}
              strategy={verticalListSortingStrategy}
            >
              <div className={`file-list ${activeDragId ? 'is-dragging' : ''}`}>
                {imports.filter((job) => job.title.toLowerCase().includes(searchQuery.trim().toLowerCase())).map((job) => (
                  <div key={job.id} data-import-id={job.id} className={`file-item ${job.id === activeFileId ? 'active' : ''}`}>
                    <button type="button" className="file-item-select" onClick={() => onSelectImport?.(job.id)}
                      aria-label={`Open import ${job.title}`} aria-current={job.id === activeFileId ? 'true' : undefined}>
                      <span className="file-item-info">
                        <span className="file-item-name">{job.title}
                          <span className={['queued', 'importing', 'recognized'].includes(job.state) ? 'scan-importing-label' : undefined}>
                            {job.state === 'failed' ? ' (failed)' : job.state === 'cancelled' ? ' (cancelled)' : ' (importing...)'}
                          </span>
                        </span>
                        <span className="file-item-meta">{job.error || (job.state === 'queued' ? 'Queued · recognition may take several minutes' : 'Recognition may take several minutes')}</span>
                      </span>
                    </button>
                  </div>
                ))}
                {filteredDocuments.map((document, index) => (
                  <SortableFileItem
                    key={document.id}
                    document={document}
                    active={document.id === activeFileId}
                    index={index}
                    documentCount={filteredDocuments.length}
                    canReorder={canReorder}
                    interfaceZoom={interfaceZoom}
                    reducedMotion={reducedMotion}
                    onSelectDocument={onSelectDocument}
                    menuOpen={contextMenu?.fileId === document.id}
                    onContextMenu={openContextMenu}
                    onKeyboardReorder={(fileId, direction) => {
                      reorderByIndex(fileId, index + direction);
                    }}
                  />
                ))}
                {filteredDocuments.length === 0 && !imports.some((job) => job.title.toLowerCase().includes(searchQuery.trim().toLowerCase())) && searchQuery.trim() && (
                  <div className="file-search-empty" role="status">
                    <span>No scores match &ldquo;{searchQuery}&rdquo;</span>
                  </div>
                )}
              </div>
            </SortableContext>
            <DragOverlay
              className="file-drag-overlay-layer"
              dropAnimation={dropAnimation}
              zIndex={400}
            >
              {activeDragDocument ? (
                <div className={`file-item file-item-drag-overlay ${activeDragDocument.id === activeFileId ? 'active' : ''}`}>
                  <div className="file-item-select" aria-hidden="true">
                    <FileItemText document={activeDragDocument} />
                  </div>
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>

          {error && (
            <div className="file-rail-error" role="alert">
              <AlertCircle size={14} aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}
        </section>

        <section
          className="file-rail-section"
          id="analysis-panel"
          role="tabpanel"
          aria-labelledby="analysis-tab-title"
          hidden={collapsed || activePanel !== 'analysis'}
        >
          <div className="rail-section-header">
            <h2 className="rail-section-title" id="analysis-tab-title">Analysis</h2>
          </div>
          {analysisPanel ?? <p className="analysis-status">Open a score to analyze.</p>}
        </section>
        {playbackPanel && (
          <section
            className="file-rail-section"
            id="playback-panel"
            role="tabpanel"
            aria-labelledby="playback-tab-title"
            hidden={collapsed || activePanel !== 'playback'}
          >
            <div className="rail-section-header">
              <h2 className="rail-section-title" id="playback-tab-title">Playback</h2>
            </div>
            {playbackPanel}
          </section>
        )}
        {chatPanel && (
          <section
            className="file-rail-chat-panel"
            id="chat-panel"
            role="tabpanel"
            aria-labelledby="chat-tab"
            hidden={collapsed || activePanel !== 'chat'}
          >
            {chatPanel}
          </section>
        )}
      </div>

      {onBeginResize && !collapsed && (
        <button
          type="button"
          className="file-rail-resize-handle"
          onPointerDown={onBeginResize}
          title="Drag to resize sidebar width"
          aria-label="Resize sidebar"
        />
      )}

      {contextMenu && (
        <FileItemContextMenu
          key={contextMenu.fileId}
          fileId={contextMenu.fileId}
          x={contextMenu.x}
          y={contextMenu.y}
          interfaceZoom={interfaceZoom}
          documents={documents}
          activeFileId={activeFileId}
          onOpen={handleContextOpen}
          onDuplicate={handleContextDuplicate}
          onExport={handleContextExport}
          onDelete={handleContextDelete}
          onClose={closeContextMenu}
        />
      )}

      <DeleteFileConfirmModal
        open={Boolean(deleteTarget)}
        fileTitle={deleteTarget?.scoreInfo.title || deleteTarget?.name || ''}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />
    </aside>
  );
};

export default FileRail;
