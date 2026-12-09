import '../../test/mockSharedStorage';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useDocumentStore } from '../useDocumentStore';
import { storageAdapter } from '../../utils/storageAdapter';
import { createDocumentFromAbc, updateDocumentAbc } from '../../utils/fileSession';
import type { FileDocument } from '../../types/document';
import { extractScore } from '../../music/scoreSnapshot';
import * as xmlParser from '../../utils/xmlParser';

describe('useDocumentStore', () => {
  beforeEach(() => {
    localStorage.clear();
    storageAdapter.resetSession();
    vi.clearAllMocks();

    vi.spyOn(xmlParser, 'extractMusicXml').mockResolvedValue(`<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Test</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`);
  });

  const sampleDoc: FileDocument = {
    id: 'idb-doc-1',
    name: 'IDBScore.abc',
    sourceType: 'abc',
    abcSource: 'X:1\nT:IDB Score\nK:C\nCDEF|',
    revision: 1,
    annotations: [],
    chats: [],
    versions: [],
    scoreInfo: { title: 'IDB Score' },
    createdAt: '2026-08-03T00:00:00.000Z',
    updatedAt: '2026-08-03T00:00:00.000Z',
  };

  it('hydrates documents from the shared service and sets hydrationStatus to ready', async () => {
    vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([sampleDoc]);

    const { result } = renderHook(() => useDocumentStore());

    await waitFor(() => {
      expect(result.current.hydrationStatus).toBe('ready');
    });

    expect(result.current.documents).toHaveLength(1);
    expect(result.current.documents[0].name).toBe('IDBScore.abc');
  });
  it('does not append a fresh-ID copy or create a duplicate-only history entry', async () => {
    const saved = { id: 'saved', kind: 'explanation' as const, span: { startMeasure: 1, endMeasure: 1 },
      label: 'Opening', body: 'A saved observation.', source: 'user' as const, createdAt: sampleDoc.createdAt, updatedAt: sampleDoc.updatedAt };
    vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([{ ...sampleDoc, annotations: [saved] }]);
    const { result } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('ready'));
    const before = result.current.activeDocument!;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    act(() => result.current.handleAddAnnotations([{ ...saved, id: 'fresh', body: 'A new wording.', source: 'assistant' }]));
    expect(result.current.activeDocument).toBe(before);
    expect(result.current.activeDocument?.annotations).toEqual([saved]);
    warn.mockRestore();
  });

  it('surfaces a service outage on startup without saving an empty library', async () => {
    const read = vi.spyOn(storageAdapter, 'getDocuments').mockRejectedValue(new Error('Scores could not be loaded.'));
    const write = vi.spyOn(storageAdapter, 'saveDocuments');
    const { result, unmount } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('error'));
    expect(result.current.error).toBe('Scores could not be loaded.');
    expect(write).not.toHaveBeenCalled();
    unmount(); read.mockRestore(); write.mockRestore();
  });

  it('does not autosave a freshly loaded workspace', async () => {
    vi.useFakeTimers();
    const read = vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([sampleDoc]);
    const write = vi.spyOn(storageAdapter, 'saveDocuments');
    const { result, unmount } = renderHook(() => useDocumentStore());
    try {
      await act(async () => {});
      expect(result.current.hydrationStatus).toBe('ready');
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(result.current.saveStatus).toBe('saved');
      expect(write).not.toHaveBeenCalled();
    } finally {
      unmount(); read.mockRestore(); write.mockRestore(); vi.useRealTimers();
    }
  });

  it('reports a failed deletion of the last score', async () => {
    const read = vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([sampleDoc]);
    const write = vi.spyOn(storageAdapter, 'saveDocuments').mockRejectedValue(new Error('Service stopped'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result, unmount } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('ready'));
    act(() => result.current.handleDeleteDocument(sampleDoc.id));
    await waitFor(() => expect(result.current.saveStatus).toBe('error'));
    expect(write).toHaveBeenCalledWith([]);
    expect(result.current.saveError).toBe('Service stopped');
    unmount(); read.mockRestore(); write.mockRestore(); log.mockRestore();
  });

  it('retains unsaved edits across a refresh request and retries the same draft', async () => {
    const read = vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([sampleDoc]);
    const write = vi.spyOn(storageAdapter, 'saveDocuments')
      .mockRejectedValueOnce(new Error('Service stopped')).mockResolvedValueOnce(true);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result, unmount } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('ready'));
    act(() => result.current.handleAbcChange('X:1\nK:C\nD4|'));
    await waitFor(() => expect(result.current.saveStatus).toBe('error'));
    expect(result.current.saveError).toBe('Service stopped');
    await act(async () => result.current.handleRefreshDocuments());
    expect(read).toHaveBeenCalledOnce();
    expect(result.current.abcCode).toBe('X:1\nK:C\nD4|');
    act(() => result.current.retrySave());
    await waitFor(() => expect(result.current.saveStatus).toBe('saved'));
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1][0]).toEqual(write.mock.calls[0][0]);
    unmount(); read.mockRestore(); write.mockRestore(); log.mockRestore();
  });

  it('queues a newer edit behind the pending save and only then marks it saved', async () => {
    vi.useFakeTimers();
    const read = vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([sampleDoc]);
    let finishFirstSave: (result: boolean) => void = () => {};
    const write = vi.spyOn(storageAdapter, 'saveDocuments')
      .mockImplementationOnce(() => new Promise((resolve) => { finishFirstSave = resolve; }))
      .mockResolvedValueOnce(true);
    const { result, unmount } = renderHook(() => useDocumentStore());
    try {
      await act(async () => {});
      act(() => result.current.handleAbcChange('X:1\nK:C\nD4|'));
      await act(async () => vi.advanceTimersByTimeAsync(500));
      act(() => result.current.handleAbcChange('X:1\nK:C\nE4|'));
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(write).toHaveBeenCalledOnce();
      expect(result.current.saveStatus).toBe('saving');
      await act(async () => finishFirstSave(true));
      expect(write).toHaveBeenCalledTimes(2);
      expect(write.mock.calls[1][0][0].abcSource).toBe('X:1\nK:C\nE4|');
      expect(result.current.saveStatus).toBe('saved');
    } finally {
      unmount(); read.mockRestore(); write.mockRestore(); vi.useRealTimers();
    }
  });

  it('clears the active range only when switching to another file', async () => {
    const secondDoc: FileDocument = {
      ...sampleDoc,
      id: 'idb-doc-2',
      name: 'Second.abc',
    };
    localStorage.setItem('chorale.workspace.activeFileId', sampleDoc.id);
    vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([sampleDoc, secondDoc]);
    const { result } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('ready'));

    act(() => result.current.setActiveAnchor({ startMeasure: 2, endMeasure: 4 }));
    expect(result.current.activeAnchor).toEqual({ startMeasure: 2, endMeasure: 4 });

    act(() => result.current.handleSelectFile(secondDoc.id));
    expect(result.current.activeFileId).toBe(secondDoc.id);
    expect(result.current.activeAnchor).toBeNull();
  });

  it('preserves the active range only for an explicitly selection-safe source update', async () => {
    localStorage.setItem('chorale.workspace.activeFileId', sampleDoc.id);
    vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([sampleDoc]);
    const { result } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('ready'));

    const anchor = { startMeasure: 1, endMeasure: 1 };
    act(() => result.current.setActiveAnchor(anchor));
    act(() => result.current.handleAbcChange('X:1\nT:IDB Score\nK:C\nDEFG|', { preserveSelection: true }));
    expect(result.current.activeAnchor).toEqual(anchor);

    act(() => result.current.handleAbcChange('X:1\nT:IDB Score\nK:C\nEFGA|'));
    expect(result.current.activeAnchor).toBeNull();
  });

  it('duplicates only the current score state and preserves the copy title through undo', async () => {
    const source = updateDocumentAbc(
      createDocumentFromAbc('Song.abc', 'abc', 'X:1\nT:Song\nK:C\nC'),
      'X:1\nT:Song\nK:C\nC D E',
    );
    source.chats = [{
      id: 'source-thread',
      title: 'Source discussion',
      messageCount: 2,
      updatedAt: '2026-08-22T00:00:00.000Z',
    }];
    localStorage.setItem('chorale.workspace.activeFileId', source.id);
    vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([source]);

    const { result } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('ready'));

    act(() => result.current.handleDuplicateDocument(source.id));
    const copy = result.current.documents[1];
    expect(copy.scoreInfo.title).toBe('Song (Copy)');
    expect(copy.revision).toBe(1);
    expect(copy.history).toHaveLength(1);
    expect(copy.versions).toHaveLength(1);
    expect(copy.chats).toEqual([]);

    act(() => result.current.handleSelectFile(copy.id));
    act(() => result.current.handleAbcChange(`${copy.abcSource}\nD E F`));
    expect(result.current.canUndo).toBe(true);

    act(() => result.current.handleUndo());
    expect(result.current.activeDocument?.scoreInfo.title).toBe('Song (Copy)');
    expect(result.current.activeDocument?.abcSource).toBe(copy.abcSource);
  });

  it('loads sample track safely when the shared library is empty and hydration completes', async () => {
    vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([]);

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)),
      text: () => Promise.resolve(`<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Test</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>`),
    } as Response);

    const { result } = renderHook(() => useDocumentStore());

    await waitFor(() => {
      expect(result.current.hydrationStatus).toBe('ready');
    });

    await waitFor(() => {
      expect(result.current.documents.length).toBeGreaterThan(0);
    });
  });

  it('creates, updates, and deletes annotations without changing ABC revision or history', async () => {
    localStorage.setItem('chorale.workspace.activeFileId', sampleDoc.id);
    vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([sampleDoc]);
    const { result } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('ready'));
    const initialRevision = result.current.abcRevision;
    const initialVersions = result.current.activeDocument?.versions;
    const createdAt = '2026-08-05T00:00:00.000Z';

    act(() => result.current.handleAddAnnotation({
      id: 'annotation-hook',
      kind: 'explanation',
      span: { startMeasure: 1, endMeasure: 1 },
      label: 'Opening',
      body: 'Initial body.',
      source: 'user',
      createdAt,
      updatedAt: createdAt,
    }));
    expect(result.current.activeDocument?.annotations).toHaveLength(1);

    act(() => result.current.handleUpdateAnnotation({
      ...result.current.activeDocument!.annotations[0],
      body: 'Edited body.',
    }));
    expect(result.current.activeDocument?.annotations[0].body).toBe('Edited body.');

    act(() => result.current.handleDeleteAnnotation('annotation-hook'));
    expect(result.current.activeDocument?.annotations).toEqual([]);
    expect(result.current.abcRevision).toBe(initialRevision);
    expect(result.current.activeDocument?.versions).toBe(initialVersions);
  });

  it('applies a validated whole-score proposal through tool history', async () => {
    localStorage.setItem('chorale.workspace.activeFileId', sampleDoc.id);
    vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([sampleDoc]);
    const { result } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('ready'));
    const candidate = [
      'X:1', 'T:IDB Score', 'T:A new subtitle', 'M:4/4', 'L:1/4', 'Q:1/4=90',
      'V:melody', 'V:counter clef=bass', 'K:G',
      '[V:melody] G4 | A4 |]', '[V:counter] D,4 | E,4 |]',
    ].join('\n');

    let applyResult: ReturnType<typeof result.current.handleWholeScoreReplacement> | undefined;
    act(() => {
      applyResult = result.current.handleWholeScoreReplacement(candidate);
    });

    expect(applyResult?.status).toBe('valid');
    expect(result.current.abcCode).toBe(candidate);
    expect(result.current.abcRevision).toBe(2);
    expect(result.current.activeDocument?.versions.at(-1)?.reason).toBe('tool-apply');
    expect(result.current.activeDocument?.scoreInfo).toMatchObject({
      subtitle: 'A new subtitle', key: 'G', tempoText: '♩ = 90', measures: 2,
    });
    expect(result.current.activeDocument?.history?.at(-1)?.scoreInfo.subtitle).toBe('A new subtitle');
    expect(result.current.activeAnchor).toEqual({ startMeasure: 1, endMeasure: 2 });
  });

  it('drops annotations from shifted music on whole-score replacement and restores them on undo', async () => {
    const sourceAbc = ['X:1', 'T:Annotated', 'M:4/4', 'L:1/4', 'K:C', 'C4 | G4 |]'].join('\n');
    const annotatedDocument: FileDocument = {
      ...sampleDoc,
      abcSource: sourceAbc,
      scoreInfo: { title: 'Annotated', measures: 2 },
      annotations: [{
        id: 'shifted-annotation',
        kind: 'explanation',
        span: { startMeasure: 2, endMeasure: 2 },
        label: 'Second measure',
        body: 'Describes the G measure.',
        source: 'user',
        createdAt: '2026-08-05T00:00:00.000Z',
        updatedAt: '2026-08-05T00:00:00.000Z',
      }],
    };
    localStorage.setItem('chorale.workspace.activeFileId', annotatedDocument.id);
    vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([annotatedDocument]);
    const { result } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('ready'));

    act(() => {
      result.current.handleWholeScoreReplacement(
        ['X:1', 'T:Annotated', 'M:4/4', 'L:1/4', 'K:C', 'z4 | C4 | G4 |]'].join('\n'),
      );
    });

    expect(result.current.activeDocument?.annotations).toEqual([]);
    act(() => result.current.handleUndo());
    expect(result.current.abcCode).toBe(sourceAbc);
    expect(result.current.activeDocument?.annotations[0].span).toEqual({
      startMeasure: 2,
      endMeasure: 2,
    });
  });

  it('applies measure mutations through history, supports undo, and leaves invalid edits untouched', async () => {
    const sourceAbc = [
      'X:1', 'T:Measure draft', 'M:4/4', 'L:1/4', 'K:C',
      'C D E F | G A B c | c B A G |]',
    ].join('\n');
    const measureDocument: FileDocument = {
      ...sampleDoc,
      abcSource: sourceAbc,
      scoreInfo: { title: 'Measure draft', measures: 3 },
      annotations: [{
        id: 'later-annotation',
        kind: 'explanation',
        span: { startMeasure: 2, endMeasure: 2 },
        label: 'Later phrase',
        body: 'Moves with the original second measure.',
        source: 'user',
        createdAt: '2026-08-05T00:00:00.000Z',
        updatedAt: '2026-08-05T00:00:00.000Z',
      }],
    };
    localStorage.setItem('chorale.workspace.activeFileId', measureDocument.id);
    vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([measureDocument]);
    const { result } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('ready'));

    let mutationResult: ReturnType<typeof result.current.handleMeasureMutation> | undefined;
    act(() => {
      mutationResult = result.current.handleMeasureMutation({
        kind: 'insert',
        span: { startMeasure: 1, endMeasure: 1 },
        position: 'after',
        count: 1,
      });
    });

    expect(mutationResult?.status).toBe('valid');
    expect(extractScore(result.current.abcCode).measures).toHaveLength(4);
    expect(result.current.abcRevision).toBe(2);
    expect(result.current.activeDocument?.versions.at(-1)?.reason).toBe('manual-edit');
    expect(result.current.editingHistory).toHaveLength(2);
    expect(result.current.activeDocument?.annotations[0].span).toEqual({ startMeasure: 3, endMeasure: 3 });
    expect(result.current.activeAnchor).toEqual({ startMeasure: 2, endMeasure: 2 });
    expect(result.current.canUndo).toBe(true);

    act(() => result.current.handleUndo());
    expect(result.current.abcCode).toBe(sourceAbc);
    expect(result.current.abcRevision).toBe(1);
    expect(result.current.activeDocument?.annotations[0].span).toEqual({ startMeasure: 2, endMeasure: 2 });

    const documentBeforeInvalidEdit = result.current.activeDocument;
    let invalidResult: ReturnType<typeof result.current.handleMeasureMutation> | undefined;
    act(() => {
      invalidResult = result.current.handleMeasureMutation({
        kind: 'delete',
        span: { startMeasure: 1, endMeasure: 3 },
      });
    });
    expect(invalidResult?.status).toBe('invalid');
    expect(result.current.activeDocument).toBe(documentBeforeInvalidEdit);
    expect(result.current.abcCode).toBe(sourceAbc);
    expect(result.current.abcRevision).toBe(1);
  });

  it('keeps subtitle metadata synchronized when raw ABC or metadata edits remove it', async () => {
    const subtitleDocument: FileDocument = {
      ...sampleDoc,
      abcSource: 'X:1\nT:IDB Score\nT:Old subtitle\nK:C\nCDEF|',
      scoreInfo: { title: 'IDB Score', subtitle: 'Old subtitle' },
    };
    localStorage.setItem('chorale.workspace.activeFileId', subtitleDocument.id);
    vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([subtitleDocument]);
    const { result } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('ready'));

    act(() => result.current.handleAbcChange('X:1\nT:IDB Score\nT:Raw subtitle\nK:C\nCDEF|'));
    expect(result.current.activeDocument?.scoreInfo.subtitle).toBe('Raw subtitle');

    act(() => result.current.handleUpdateMetadata({ subtitle: '' }));
    expect(result.current.activeDocument?.scoreInfo.subtitle).toBeUndefined();
    expect(result.current.activeDocument?.history?.at(-1)?.scoreInfo.subtitle).toBeUndefined();
  });

  it('rehydrates accepted and manual annotations after an autosaved reload', async () => {
    vi.restoreAllMocks();
    localStorage.setItem('chorale.workspace.activeFileId', sampleDoc.id);
    await storageAdapter.saveDocuments([sampleDoc]);
    const first = renderHook(() => useDocumentStore());
    await waitFor(() => expect(first.result.current.hydrationStatus).toBe('ready'));

    act(() => first.result.current.handleAddAnnotations([
      {
        id: 'annotation-manual-persisted',
        kind: 'explanation',
        span: { startMeasure: 1, endMeasure: 1 },
        label: 'Manual note',
        body: 'Created directly by the user.',
        source: 'user',
        createdAt: '2026-08-05T00:00:00.000Z',
        updatedAt: '2026-08-05T00:00:00.000Z',
      },
      {
        id: 'annotation-accepted-persisted',
        kind: 'chord',
        span: { startMeasure: 1, endMeasure: 1 },
        position: { measure: 1, offset: { numerator: 1, denominator: 4 } },
        chordSymbol: 'G7',
        label: 'Accepted dominant',
        body: 'Accepted from an assistant proposal.',
        source: 'assistant',
        createdAt: '2026-08-05T00:00:00.000Z',
        updatedAt: '2026-08-05T00:00:00.000Z',
      },
    ]));
    await waitFor(() => expect(first.result.current.saveStatus).toBe('saved'), { timeout: 2_000 });
    expect((await storageAdapter.getDocuments())[0].annotations).toHaveLength(2);
    first.unmount();

    const reloaded = renderHook(() => useDocumentStore());
    await waitFor(() => expect(reloaded.result.current.hydrationStatus).toBe('ready'));
    expect(reloaded.result.current.activeDocument?.annotations.map(({ id }) => id)).toEqual([
      'annotation-manual-persisted',
      'annotation-accepted-persisted',
    ]);
    expect(reloaded.result.current.abcRevision).toBe(sampleDoc.revision);
    expect(reloaded.result.current.activeDocument?.versions).toEqual(sampleDoc.versions);
  });

  it('rejects invalid annotations and duplicate IDs without throwing or crashing', async () => {
    vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([sampleDoc]);
    const { result } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('ready'));

    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // 1. Completely invalid annotation (invalid span) should be rejected and NOT throw
    expect(() => {
      act(() => {
        result.current.handleAddAnnotation({
          id: 'invalid-ann-1',
          kind: 'explanation',
          span: { startMeasure: 0, endMeasure: 1 },
          label: 'Invalid measure span',
          body: 'Has startMeasure 0',
          source: 'user',
          createdAt: '2026-08-05T00:00:00.000Z',
          updatedAt: '2026-08-05T00:00:00.000Z',
        } as any);
      });
    }).not.toThrow();

    expect(result.current.activeDocument?.annotations).toHaveLength(0);

    // 2. Batch with one valid and one invalid annotation applies the valid one and rejects the invalid one
    expect(() => {
      act(() => {
        result.current.handleAddAnnotations([
          {
            id: 'valid-ann-1',
            kind: 'explanation',
            span: { startMeasure: 1, endMeasure: 1 },
            label: 'Valid Note',
            body: 'Valid annotation',
            source: 'user',
            createdAt: '2026-08-05T00:00:00.000Z',
            updatedAt: '2026-08-05T00:00:00.000Z',
          },
          {
            id: 'invalid-ann-2',
            kind: 'chord',
            span: { startMeasure: 1, endMeasure: 1 },
            position: { measure: 5, offset: { numerator: 0, denominator: 1 } }, // measure outside span!
            chordSymbol: 'C',
            label: 'Out of bounds chord',
            body: 'Invalid position',
            source: 'assistant',
            createdAt: '2026-08-05T00:00:00.000Z',
            updatedAt: '2026-08-05T00:00:00.000Z',
          } as any,
        ]);
      });
    }).not.toThrow();

    expect(result.current.activeDocument?.annotations).toHaveLength(1);
    expect(result.current.activeDocument?.annotations[0].id).toBe('valid-ann-1');

    // 3. Duplicate ID in handleAddAnnotation is rejected and does not throw
    expect(() => {
      act(() => {
        result.current.handleAddAnnotation({
          id: 'valid-ann-1', // Already exists!
          kind: 'explanation',
          span: { startMeasure: 1, endMeasure: 1 },
          label: 'Duplicate',
          body: 'Duplicate ID',
          source: 'user',
          createdAt: '2026-08-05T00:00:00.000Z',
          updatedAt: '2026-08-05T00:00:00.000Z',
        });
      });
    }).not.toThrow();

    expect(result.current.activeDocument?.annotations).toHaveLength(1);

    // 4. Updating with an invalid annotation is rejected and does not throw
    expect(() => {
      act(() => {
        result.current.handleUpdateAnnotation({
          id: 'valid-ann-1',
          kind: 'chord',
          span: { startMeasure: 1, endMeasure: 1 },
          position: { measure: 99, offset: { numerator: 0, denominator: 1 } }, // invalid measure
          chordSymbol: 'Am',
          label: 'Bad update',
          body: 'Bad',
          source: 'user',
          createdAt: '2026-08-05T00:00:00.000Z',
          updatedAt: '2026-08-05T00:00:00.000Z',
        } as any);
      });
    }).not.toThrow();

    expect(result.current.activeDocument?.annotations[0].label).toBe('Valid Note');

    // 5. handleSetAnnotations filters out invalid items and duplicates without throwing
    expect(() => {
      act(() => {
        result.current.handleSetAnnotations([
          {
            id: 'set-ann-1',
            kind: 'explanation',
            span: { startMeasure: 1, endMeasure: 1 },
            label: 'Set Note',
            body: 'Good note',
            source: 'user',
            createdAt: '2026-08-05T00:00:00.000Z',
            updatedAt: '2026-08-05T00:00:00.000Z',
          },
          {
            id: 'set-ann-1', // Duplicate ID in set!
            kind: 'explanation',
            span: { startMeasure: 1, endMeasure: 1 },
            label: 'Duplicate',
            body: 'Duplicate',
            source: 'user',
            createdAt: '2026-08-05T00:00:00.000Z',
            updatedAt: '2026-08-05T00:00:00.000Z',
          },
          {
            id: 'bad-ann',
            kind: 'chord',
            span: { startMeasure: -1, endMeasure: 0 }, // completely invalid span
            label: 'Bad',
            body: 'Bad',
          } as any,
        ]);
      });
    }).not.toThrow();

    expect(result.current.activeDocument?.annotations).toHaveLength(1);
    expect(result.current.activeDocument?.annotations[0].id).toBe('set-ann-1');

    consoleWarnSpy.mockRestore();
  });

  it('prepends newly created scores to the top of the file list', async () => {
    vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([sampleDoc]);
    const { result } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('ready'));

    expect(result.current.documents).toHaveLength(1);
    expect(result.current.documents[0].id).toBe(sampleDoc.id);

    act(() => {
      result.current.handleCreateDocument('X:1\nT:Newly Created Score\nK:C\nC4|', 'Newly Created Score');
    });

    expect(result.current.documents).toHaveLength(2);
    expect(result.current.documents[0].scoreInfo.title).toBe('Newly Created Score');
    expect(result.current.documents[1].id).toBe(sampleDoc.id);
    expect(result.current.activeFileId).toBe(result.current.documents[0].id);
  });

  it('prepends newly imported scores to the top of the file list', async () => {
    vi.spyOn(storageAdapter, 'getDocuments').mockResolvedValue([sampleDoc]);
    const { result } = renderHook(() => useDocumentStore());
    await waitFor(() => expect(result.current.hydrationStatus).toBe('ready'));

    expect(result.current.documents).toHaveLength(1);
    expect(result.current.documents[0].id).toBe(sampleDoc.id);

    await act(async () => {
      await result.current.handleProcessMusicXml('X:1\nT:Imported Song\nK:C\nC D E F|', 'Imported Song.abc');
    });

    expect(result.current.documents).toHaveLength(2);
    expect(result.current.documents[0].name).toBe('Imported Song.abc');
    expect(result.current.documents[1].id).toBe(sampleDoc.id);
    expect(result.current.activeFileId).toBe(result.current.documents[0].id);
  });
});
