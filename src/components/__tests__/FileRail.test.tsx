import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { FileRail } from '../FileRail';
import { createDocumentFromAbc } from '../../utils/fileSession';

describe('FileRail Component', () => {
  const doc1 = createDocumentFromAbc('Bach Minuet.xml', 'musicxml', 'X:1\nK:G\nGAB');
  const doc2 = createDocumentFromAbc('Beethoven Ode.xml', 'musicxml', 'X:1\nK:C\nEDCD');

  const defaultProps = {
    documents: [doc1, doc2],
    activeFileId: doc1.id,
    onSelectDocument: vi.fn(),
    onFileLoaded: vi.fn(),
    loading: false,
    error: null,
  };
  const getFirstFileButton = () => screen.getByRole('button', { name: 'Open Bach Minuet' });

  const setVerticalFileGeometry = (container: HTMLElement) => {
    const fileList = container.querySelector<HTMLElement>('.file-list')!;
    const rowHeight = 44;
    const rowGap = 2;
    const listTop = 100;
    const rows = [...fileList.querySelectorAll<HTMLElement>('.file-item')];
    rows.forEach((row) => {
      row.getBoundingClientRect = () => {
        const currentRows = [...fileList.querySelectorAll<HTMLElement>('.file-item')];
        const index = currentRows.indexOf(row);
        const top = listTop + index * (rowHeight + rowGap);
        return {
          top,
          bottom: top + rowHeight,
          left: 0,
          right: 240,
          width: 240,
          height: rowHeight,
          x: 0,
          y: top,
        } as DOMRect;
      };
    });
    fileList.getBoundingClientRect = () => ({
      top: listTop,
      bottom: listTop + rows.length * (rowHeight + rowGap) + 24,
      left: 0,
      right: 240,
      width: 240,
      height: rows.length * (rowHeight + rowGap) + 24,
      x: 0,
      y: listTop,
    } as DOMRect);
    return { fileList, listTop, rowHeight, rowGap };
  };

  it('keeps pending and failed imports selectable alongside scores and filters both by search', () => {
    const onSelectImport = vi.fn();
    const imports = [
      { id: 'scan-1', title: 'Scanned Bach', sourceName: 'bach.pdf', engine: 'copisteria' as const,
        pages: [1], state: 'queued' as const, createdAt: '2026-10-27', sourceAvailable: true },
      { id: 'scan-2', title: 'Scanned Mozart', sourceName: 'mozart.pdf', engine: 'copisteria' as const,
        pages: [1], state: 'failed' as const, createdAt: '2026-10-27', sourceAvailable: true, error: 'Recognition failed' },
    ];
    render(<FileRail {...defaultProps} imports={imports} activeFileId="scan-1" onSelectImport={onSelectImport} />);
    const pending = screen.getByRole('button', { name: 'Open import Scanned Bach' });
    expect(pending.getAttribute('aria-current')).toBe('true');
    expect(pending.textContent).toContain('Queued');
    fireEvent.click(pending);
    expect(onSelectImport).toHaveBeenCalledWith('scan-1');
    expect(screen.getByText('Recognition failed')).toBeDefined();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search scores' }), { target: { value: 'Scanned Bach' } });
    expect(screen.getByRole('button', { name: 'Open import Scanned Bach' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Open import Scanned Mozart' })).toBeNull();
    expect(screen.queryByText(/No scores match/)).toBeNull();
  });

  it('renders labeled work tabs and opens settings directly', () => {
    const onOpenSettings = vi.fn();
    render(<FileRail {...defaultProps} onOpenSettings={onOpenSettings} />);

    const filesTab = screen.getByRole('tab', { name: 'Files' });
    const toolsTab = screen.getByRole('tab', { name: 'Analysis' });
    const settingsButton = screen.getByRole('button', { name: 'Settings' });

    expect(filesTab.textContent).toBe('Files');
    expect(toolsTab.textContent).toBe('Analysis');
    expect(settingsButton.textContent).toBe('');
    expect(filesTab.getAttribute('title')).toBe('Files');
    expect(toolsTab.getAttribute('title')).toBe('Analysis');
    expect(settingsButton.getAttribute('title')).toBe('Settings');
    expect(screen.getByText('Import score')).toBeDefined();
    expect(screen.getByRole('tabpanel', { name: 'Files' })).toBeDefined();

    fireEvent.click(toolsTab);
    expect(screen.getByRole('tabpanel', { name: 'Analysis' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'ABC display' })).toBeNull();

    fireEvent.click(settingsButton);
    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(screen.queryByRole('tabpanel', { name: 'Settings' })).toBeNull();
    expect(screen.queryByText('LIBRARY')).toBeNull();
    expect(screen.queryByText('PROJECTS')).toBeNull();
  });

  it('omits the redundant ABC display toggle from the left rail and owns the settings entry point', () => {
    const onOpenSettings = vi.fn();
    render(
      <FileRail
        {...defaultProps}
        onOpenSettings={onOpenSettings}
      />,
    );

    expect(screen.queryByRole('button', { name: 'ABC display' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it('switches Chat into the shared panel stack and keeps its contents mounted while hidden', () => {
    const onToggleCollapse = vi.fn();
    const props = { ...defaultProps, onToggleCollapse, chatPanel: <textarea aria-label="Chat draft" defaultValue="Keep this idea" /> };
    const { rerender } = render(<FileRail {...props} />);
    const draft = screen.getByLabelText('Chat draft');
    const chat = screen.getByRole('tab', { name: 'Chat' });
    expect(chat.getAttribute('aria-controls')).toBe('chat-panel');
    fireEvent.click(chat);
    expect(screen.getByRole('tabpanel', { name: 'Chat' }).contains(draft)).toBe(true);
    expect(screen.queryByRole('tabpanel', { name: 'Files' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Analysis' }));
    expect(screen.queryByRole('tabpanel', { name: 'Chat' })).toBeNull();
    expect(screen.getByLabelText('Chat draft')).toBe(draft);
    fireEvent.click(chat);
    fireEvent.click(chat);
    expect(onToggleCollapse).toHaveBeenCalledOnce();
    rerender(<FileRail {...props} collapsed activePanel="chat" />);
    expect(screen.queryByRole('tabpanel', { name: 'Chat' })).toBeNull();
    expect(screen.getByLabelText('Chat draft')).toBe(draft);
    fireEvent.click(chat);
    expect(onToggleCollapse).toHaveBeenCalledTimes(2);
  });

  it('renders active document names', () => {
    render(<FileRail {...defaultProps} />);

    expect(screen.getByText('Bach Minuet')).toBeDefined();
    expect(screen.getByText('Beethoven Ode')).toBeDefined();
  });

  it('calls onSelectDocument when an active file item is clicked', () => {
    render(<FileRail {...defaultProps} />);

    const doc2Button = screen.getByText('Beethoven Ode');
    fireEvent.click(doc2Button);

    expect(defaultProps.onSelectDocument).toHaveBeenCalledWith(doc2.id);
  });

  it('does not render inline delete buttons in the file list', () => {
    const onDeleteDocument = vi.fn();
    const { container } = render(
      <FileRail {...defaultProps} onDeleteDocument={onDeleteDocument} />,
    );

    expect(screen.queryByLabelText(`Delete ${doc1.name}`)).toBeNull();
    expect(container.querySelector('.file-item-actions')).toBeNull();
    expect(container.querySelector('.file-action-btn')).toBeNull();
  });

  it('opens a right-click context menu and opens the chosen file', () => {
    const onDuplicateDocument = vi.fn();
    const onDeleteDocument = vi.fn();
    render(
      <FileRail
        {...defaultProps}
        onDuplicateDocument={onDuplicateDocument}
        onDeleteDocument={onDeleteDocument}
      />,
    );

    const doc2Button = screen.getByText('Beethoven Ode');
    fireEvent.contextMenu(doc2Button);

    expect(screen.getByRole('menu')).toBeDefined();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Open' }));
    expect(defaultProps.onSelectDocument).toHaveBeenCalledWith(doc2.id);
  });

  it('converts right-click screen coordinates by interface zoom for menu placement', () => {
    document.documentElement.style.setProperty('--ui-zoom', '1.5');
    try {
      render(<FileRail {...defaultProps} />);

      fireEvent.contextMenu(getFirstFileButton(), { clientX: 300, clientY: 240 });

      const menu = screen.getByRole('menu') as HTMLElement;
      expect(menu.style.left).toBe(`${300 / 1.5}px`);
      expect(menu.style.top).toBe(`${240 / 1.5}px`);
    } finally {
      document.documentElement.style.removeProperty('--ui-zoom');
    }
  });

  it('keeps Open inert for the already-opened file', () => {
    render(<FileRail {...defaultProps} />);

    fireEvent.contextMenu(getFirstFileButton());
    const openItem = screen.getByRole('menuitem', { name: 'Open' });
    expect(openItem.hasAttribute('disabled')).toBe(true);

    fireEvent.click(openItem);
    expect(defaultProps.onSelectDocument).not.toHaveBeenCalledWith(doc1.id);
  });

  it('duplicates a file from the context menu', () => {
    const onDuplicateDocument = vi.fn();
    render(<FileRail {...defaultProps} onDuplicateDocument={onDuplicateDocument} />);

    fireEvent.contextMenu(getFirstFileButton());
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }));

    expect(onDuplicateDocument).toHaveBeenCalledWith(doc1.id);
  });

  it('renders context menu with Open, Duplicate, Export, and Delete items', () => {
    render(<FileRail {...defaultProps} />);

    fireEvent.contextMenu(getFirstFileButton());

    expect(screen.getByRole('menu', { name: `Actions for ${doc1.scoreInfo.title}` })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Open' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Duplicate' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: /Export/ })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeDefined();
  });

  it('opens the Export submenu with ABC, MusicXML, PDF, Audio, and Video active', () => {
    render(<FileRail {...defaultProps} />);

    fireEvent.contextMenu(getFirstFileButton());
    expect(screen.queryByRole('menu', { name: 'Export options' })).toBeNull();

    fireEvent.click(screen.getByRole('menuitem', { name: /Export/ }));
    expect(screen.getByRole('menu', { name: 'Export options' })).toBeDefined();

    for (const pattern of [/ABC/, /MusicXML/, /PDF/, /Audio/, /Video/]) {
      const item = screen.getByRole('menuitem', { name: pattern });
      expect(item).toBeDefined();
      expect((item as HTMLButtonElement).disabled).toBe(false);
    }
  });

  it('triggers ABC and Audio export and closes the menu', () => {
    const onExportDocument = vi.fn();
    render(<FileRail {...defaultProps} onExportDocument={onExportDocument} />);

    fireEvent.contextMenu(getFirstFileButton());
    fireEvent.click(screen.getByRole('menuitem', { name: /Export/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /ABC/ }));
    expect(onExportDocument).toHaveBeenCalledWith(doc1.id, 'abc');
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.contextMenu(getFirstFileButton());
    fireEvent.click(screen.getByRole('menuitem', { name: /Export/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Audio/ }));
    expect(onExportDocument).toHaveBeenCalledWith(doc1.id, 'audio');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('triggers MusicXML export and closes the menu', () => {
    const onExportDocument = vi.fn();
    render(<FileRail {...defaultProps} onExportDocument={onExportDocument} />);

    fireEvent.contextMenu(getFirstFileButton());
    fireEvent.click(screen.getByRole('menuitem', { name: /Export/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /MusicXML/ }));

    expect(onExportDocument).toHaveBeenCalledWith(doc1.id, 'musicxml');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('triggers PDF export and closes the menu', () => {
    const onExportDocument = vi.fn();
    render(<FileRail {...defaultProps} onExportDocument={onExportDocument} />);

    fireEvent.contextMenu(getFirstFileButton());
    fireEvent.click(screen.getByRole('menuitem', { name: /Export/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /PDF/ }));

    expect(onExportDocument).toHaveBeenCalledWith(doc1.id, 'pdf');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('triggers Video export and closes the menu', () => {
    const onExportDocument = vi.fn();
    render(<FileRail {...defaultProps} onExportDocument={onExportDocument} />);

    fireEvent.contextMenu(getFirstFileButton());
    fireEvent.click(screen.getByRole('menuitem', { name: /Export/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Video$/ }));

    expect(onExportDocument).toHaveBeenCalledWith(doc1.id, 'video');
    expect(screen.queryByRole('menu')).toBeNull();
  });


  it('confirms deletion through a centered dialog before deleting', () => {
    const onDeleteDocument = vi.fn();
    render(<FileRail {...defaultProps} onDeleteDocument={onDeleteDocument} />);

    fireEvent.contextMenu(getFirstFileButton());
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));

    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toBeDefined();
    expect(onDeleteDocument).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onDeleteDocument).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();

    fireEvent.contextMenu(getFirstFileButton());
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onDeleteDocument).toHaveBeenCalledWith(doc1.id);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('moves focus into file actions and navigates export without reordering the file', () => {
    const onReorderDocument = vi.fn();
    const onExportDocument = vi.fn();
    render(<FileRail {...defaultProps} onReorderDocument={onReorderDocument} onExportDocument={onExportDocument} />);
    const row = getFirstFileButton();
    row.focus();
    fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
    const duplicate = screen.getByRole('menuitem', { name: 'Duplicate' });
    expect(document.activeElement).toBe(duplicate);
    fireEvent.keyDown(duplicate, { key: 'ArrowDown' });
    const exportItem = screen.getByRole('menuitem', { name: 'Export' });
    expect(document.activeElement).toBe(exportItem);
    fireEvent.keyDown(exportItem, { key: 'ArrowRight' });
    const abc = screen.getByRole('menuitem', { name: /ABC/ });
    expect(document.activeElement).toBe(abc);
    fireEvent.keyDown(abc, { key: 'ArrowDown' });
    const musicXml = screen.getByRole('menuitem', { name: /MusicXML/ });
    expect(document.activeElement).toBe(musicXml);
    fireEvent.keyDown(musicXml, { key: 'ArrowDown' });
    const pdf = screen.getByRole('menuitem', { name: /PDF/ });
    expect(document.activeElement).toBe(pdf);
    fireEvent.keyDown(pdf, { key: 'ArrowDown' });
    const audio = screen.getByRole('menuitem', { name: /Audio/ });
    expect(document.activeElement).toBe(audio);
    fireEvent.click(pdf);
    expect(onExportDocument).toHaveBeenCalledWith(doc1.id, 'pdf');
    expect(onReorderDocument).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(row);

    const trigger = screen.getByRole('button', { name: 'Actions for Bach Minuet' });
    fireEvent.click(trigger);
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Duplicate' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
  });

  it('closes the context menu on Escape', () => {
    render(<FileRail {...defaultProps} />);

    fireEvent.contextMenu(getFirstFileButton());
    expect(screen.getByRole('menu')).toBeDefined();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('removes the leading file icon and avoids native draggable rows', () => {
    const { container } = render(
      <FileRail {...defaultProps} onReorderDocument={vi.fn()} />,
    );

    expect(container.querySelector('.file-icon')).toBeNull();
    expect(container.querySelector('.file-drag-handle')).toBeNull();
    expect([...container.querySelectorAll<HTMLElement>('.file-item')]
      .every((row) => !row.draggable)).toBe(true);
    expect(getFirstFileButton().firstElementChild?.className).toBe('file-item-info');
  });

  it('keeps arrow-key reordering on the focused file name', () => {
    const onReorderDocument = vi.fn();
    const { container } = render(
      <FileRail {...defaultProps} onReorderDocument={onReorderDocument} />,
    );
    const fileList = container.querySelector<HTMLElement>('.file-list')!;

    fireEvent.keyDown(getFirstFileButton(), { key: 'ArrowDown' });

    expect([...fileList.querySelectorAll('.file-item-name')].map((element) => element.textContent))
      .toEqual(['Beethoven Ode', 'Bach Minuet']);
    expect(onReorderDocument).toHaveBeenCalledWith(doc1.id, doc2.id, 'after');
  });

  it('keeps a visible source row and overlay through a pointer drag', async () => {
    const { container } = render(
      <FileRail {...defaultProps} onReorderDocument={vi.fn()} />,
    );
    const { fileList, listTop, rowHeight, rowGap } = setVerticalFileGeometry(container);
    const sourceRow = getFirstFileButton().closest<HTMLElement>('.file-item')!;
    const sourceCenterY = listTop + rowHeight / 2;
    const targetCenterY = listTop + rowHeight + rowGap + rowHeight / 2;

    fireEvent.pointerDown(sourceRow, {
      button: 0,
      buttons: 1,
      clientX: 20,
      clientY: sourceCenterY,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerMove(document, {
      buttons: 1,
      clientX: 20,
      clientY: targetCenterY + 8,
      isPrimary: true,
      pointerId: 1,
    });

    await waitFor(() => expect(sourceRow.className).toContain('dragging'));
    expect(sourceRow.className).not.toContain('drag-source-placeholder');
    expect(fileList.contains(sourceRow)).toBe(true);
    const overlay = document.querySelector('.file-item-drag-overlay');
    expect(overlay).not.toBeNull();
    expect(overlay?.parentElement?.classList.contains('file-drag-overlay-layer')).toBe(true);

    fireEvent.pointerUp(document, {
      button: 0,
      buttons: 0,
      clientX: 20,
      clientY: targetCenterY + 8,
      isPrimary: true,
      pointerId: 1,
    });

    await waitFor(() => {
      expect(document.querySelector('.file-item-drag-overlay')).toBeNull();
    });
    expect(sourceRow.className).not.toContain('dragging');
    expect(fileList.contains(sourceRow)).toBe(true);
    await new Promise((resolve) => window.setTimeout(resolve, 60));
  });

  it('collapses the sidebar when clicking the currently active tab icon', () => {
    const onToggleCollapse = vi.fn();
    render(<FileRail {...defaultProps} onToggleCollapse={onToggleCollapse} onBeginResize={vi.fn()} />);

    const filesTab = screen.getByRole('tab', { name: 'Files' });
    const toolsTab = screen.getByRole('tab', { name: 'Analysis' });

    expect(filesTab.getAttribute('aria-selected')).toBe('true');
    expect(filesTab.classList.contains('active')).toBe(true);
    expect(document.querySelector('.file-rail-resize-handle')).not.toBeNull();

    // Files tab is active by default. Clicking it again should trigger toggle collapse.
    fireEvent.click(filesTab);
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);

    // Switching to Tools tab should not toggle collapse if sidebar is open.
    fireEvent.click(toolsTab);
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('tabpanel', { name: 'Analysis' })).toBeDefined();

    // Clicking active Tools tab should trigger toggle collapse.
    fireEvent.click(toolsTab);
    expect(onToggleCollapse).toHaveBeenCalledTimes(2);
  });

  it('keeps icon rail visible but hides content panel and resize handle while collapsed', () => {
    const onToggleCollapse = vi.fn();
    render(
      <FileRail
        {...defaultProps}
        collapsed
        onToggleCollapse={onToggleCollapse}
        onBeginResize={vi.fn()}
      />,
    );

    const filesTab = screen.getByRole('tab', { name: 'Files' });
    const toolsTab = screen.getByRole('tab', { name: 'Analysis' });
    const settingsButton = screen.getByRole('button', { name: 'Settings' });

    // Tabs remain accessible in DOM
    expect(filesTab).toBeDefined();
    expect(toolsTab).toBeDefined();
    expect(settingsButton).toBeDefined();

    // No tab shows active state when panel is collapsed
    expect(filesTab.getAttribute('aria-selected')).toBe('false');
    expect(toolsTab.getAttribute('aria-selected')).toBe('false');
    expect(filesTab.classList.contains('active')).toBe(false);
    expect(toolsTab.classList.contains('active')).toBe(false);

    // Content panel stack is hidden and resize handle is not present
    const panelStack = document.querySelector('.file-rail-panel-stack');
    expect(panelStack?.hasAttribute('hidden')).toBe(true);
    expect(document.querySelector('.file-rail-resize-handle')).toBeNull();

    // Clicking active tab while collapsed triggers expand (toggle collapse).
    fireEvent.click(filesTab);
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);

    // Clicking different tab while collapsed switches tab and triggers expand.
    fireEvent.click(toolsTab);
    expect(onToggleCollapse).toHaveBeenCalledTimes(2);
  });

  it('renders a top-anchored toggle icon that toggles the rail', () => {
    const onToggleCollapse = vi.fn();
    const { rerender } = render(
      <FileRail
        {...defaultProps}
        onToggleCollapse={onToggleCollapse}
        activePanel="analysis"
        onActivePanelChange={vi.fn()}
      />,
    );

    const toggle = screen.getByRole('button', { name: 'Collapse sidebar' });
    expect(toggle.classList.contains('rail-toggle')).toBe(true);

    // Toggle icon sits at the top of the selection bar.
    const tabsNav = document.querySelector('.file-rail-tabs')!;
    expect(tabsNav.firstElementChild).toBe(toggle);

    fireEvent.click(toggle);
    expect(onToggleCollapse).toHaveBeenCalledOnce();

    // Collapsed rail keeps the toggle icon visible for re-expansion.
    rerender(
      <FileRail
        {...defaultProps}
        collapsed
        onToggleCollapse={onToggleCollapse}
        activePanel="analysis"
        onActivePanelChange={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeDefined();
  });

  it('restores the last focused panel when re-expanded via the toggle icon', () => {
    const onToggleCollapse = vi.fn();
    const onActivePanelChange = vi.fn();
    const { rerender } = render(
      <FileRail
        {...defaultProps}
        collapsed
        onToggleCollapse={onToggleCollapse}
        activePanel="analysis"
        onActivePanelChange={onActivePanelChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(onToggleCollapse).toHaveBeenCalledOnce();
    expect(onActivePanelChange).not.toHaveBeenCalled();

    rerender(
      <FileRail
        {...defaultProps}
        onToggleCollapse={onToggleCollapse}
        activePanel="analysis"
        onActivePanelChange={onActivePanelChange}
      />
    );
    expect(screen.getByRole('tabpanel', { name: 'Analysis' })).toBeDefined();
  });

  it('renders vertically stacked New Score and Import score actions with search bar below', () => {
    const { container } = render(<FileRail {...defaultProps} />);

    const actions = container.querySelector('.file-create-actions');
    expect(actions).toBeDefined();

    const buttons = actions?.querySelectorAll('button');
    expect(buttons?.length).toBe(2);
    expect(buttons?.[0].textContent).toContain('New Score');
    expect(buttons?.[0].classList.contains('file-action-row')).toBe(true);
    expect(buttons?.[1].textContent).toContain('Import score');
    expect(buttons?.[1].classList.contains('file-action-row')).toBe(true);

    const searchInput = screen.getByRole('textbox', { name: 'Search scores' });
    expect(searchInput).toBeDefined();
    expect(searchInput.getAttribute('placeholder')).toBe('Search scores…');
  });

  it('filters scores in real time by title or filename and clears with clear button or Escape', () => {
    render(<FileRail {...defaultProps} />);

    expect(screen.getByText('Bach Minuet')).toBeDefined();
    expect(screen.getByText('Beethoven Ode')).toBeDefined();

    const searchInput = screen.getByRole('textbox', { name: 'Search scores' });

    // Filter by "Bach"
    fireEvent.change(searchInput, { target: { value: 'Bach' } });
    expect(screen.getByText('Bach Minuet')).toBeDefined();
    expect(screen.queryByText('Beethoven Ode')).toBeNull();

    // Clear button appears
    const clearBtn = screen.getByRole('button', { name: 'Clear search' });
    expect(clearBtn).toBeDefined();

    // Click clear button
    fireEvent.click(clearBtn);
    expect(screen.getByText('Bach Minuet')).toBeDefined();
    expect(screen.getByText('Beethoven Ode')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();

    // Filter by "Ode" and clear with Escape key
    fireEvent.change(searchInput, { target: { value: 'Ode' } });
    expect(screen.queryByText('Bach Minuet')).toBeNull();
    expect(screen.getByText('Beethoven Ode')).toBeDefined();

    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(screen.getByText('Bach Minuet')).toBeDefined();
    expect(screen.getByText('Beethoven Ode')).toBeDefined();
  });

  it('displays empty state message when no scores match search query', () => {
    render(<FileRail {...defaultProps} />);

    const searchInput = screen.getByRole('textbox', { name: 'Search scores' });
    fireEvent.change(searchInput, { target: { value: 'Chopin' } });

    expect(screen.queryByText('Bach Minuet')).toBeNull();
    expect(screen.queryByText('Beethoven Ode')).toBeNull();
    expect(screen.getByText('No scores match “Chopin”')).toBeDefined();
  });

  it('displays newly created or imported scores at the top of the file list', () => {
    const { container, rerender } = render(<FileRail {...defaultProps} />);
    const initialList = container.querySelector<HTMLElement>('.file-list')!;
    expect([...initialList.querySelectorAll('.file-item-name')].map((el) => el.textContent))
      .toEqual(['Bach Minuet', 'Beethoven Ode']);

    const newDoc = createDocumentFromAbc('Chopin Nocturne.abc', 'abc', 'X:1\nT:Chopin Nocturne\nK:C\nC');
    rerender(<FileRail {...defaultProps} documents={[newDoc, ...defaultProps.documents]} />);

    const updatedList = container.querySelector<HTMLElement>('.file-list')!;
    expect([...updatedList.querySelectorAll('.file-item-name')].map((el) => el.textContent))
      .toEqual(['Chopin Nocturne', 'Bach Minuet', 'Beethoven Ode']);
  });
});

