import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  Annotation,
  AnnotationId,
  EditHistoryEntry,
  FileDocument,
  ScoreAnchor,
  ScoreInfo,
  ScoreVersion,
} from '../types/document';
import type { MusicSample } from '../types/music';
import { PRESET_SAMPLES } from '../data/samples';
import { extractMusicXml, parseMusicXmlToAbc } from '../utils/xmlParser';
import {
  createDocumentFromAbc,
  duplicateDocument,
  limitScoreVersions,
  parseAbcMetadata,
  sampleToDocument,
  updateDocumentAbc,
} from '../utils/fileSession';
import {
  createAnnotationHistoryEntry,
  createBatchAnnotationsHistoryEntry,
  createBodyHistoryEntry,
  createMetadataHistoryEntry,
  limitHistoryEntries,
  MAX_HISTORY_ENTRIES,
  synthesizeInitialHistory,
} from '../utils/fileHistory';
import { parseAbcHeaderMetadata, updateAbcHeaderMetadata, type ScoreMetadata } from '../utils/abcMetadata';

import { storageAdapter } from '../utils/storageAdapter';
import {
  appendDocumentAnnotations,
  deleteDocumentAnnotation,
  isDuplicateAnnotation,
  updateDocumentAnnotation,
} from '../music/annotationMutations';
import {
  normalizeAnnotation,
  validateAnnotation,
} from '../music/documentSchema';
import {
  applyMeasureMutation,
  applyWholeScoreReplacement,
  rebaseAnnotationsForMutation,
  retainAnnotationsForWholeScoreReplacement,
  type MeasureMutation,
  type MeasureMutationResult,
} from '../music/scoreDrafting';
import { extractScore } from '../music/scoreSnapshot';

const ACTIVE_FILE_KEY = 'chorale.workspace.activeFileId';
const AUTOSAVE_DELAY_MS = 400;
const sameDocuments = (current: FileDocument[], saved: FileDocument[] | null) =>
  saved !== null && current.length === saved.length && current.every((doc, index) => doc === saved[index]);

export type HydrationStatus = 'hydrating' | 'ready' | 'error';
export type SaveStatus = 'saved' | 'saving' | 'error';
export type AbcChangeOptions = {
  preserveSelection?: boolean;
  scoreInfoOverrides?: Partial<ScoreInfo>;
};

const readStoredActiveFileId = (): string => {
  if (typeof window === 'undefined') return '';
  const searchFile = new URLSearchParams(window.location.search).get('file');
  if (searchFile) return searchFile;
  const sessionFile = window.sessionStorage ? window.sessionStorage.getItem(ACTIVE_FILE_KEY) : null;
  if (sessionFile) return sessionFile;
  return window.localStorage.getItem(ACTIVE_FILE_KEY) || '';
};

export const useDocumentStore = () => {
  const [documents, setDocuments] = useState<FileDocument[]>([]);
  const [hydrationStatus, setHydrationStatus] = useState<HydrationStatus>('hydrating');
  const [activeFileId, setActiveFileId] = useState<string>(() => readStoredActiveFileId());
  const [activeAnchor, setActiveAnchor] = useState<ScoreAnchor | null>(null);
  const [savedDocuments, setSavedDocuments] = useState<FileDocument[] | null>(null);
  const [saveFailure, setSaveFailure] = useState<{ documents: FileDocument[]; message: string } | null>(null);
  const [saveAttempt, setSaveAttempt] = useState(0);
  const savedDocumentsRef = useRef<FileDocument[] | null>(null);
  const latestDocumentsRef = useRef(documents);
  useLayoutEffect(() => { latestDocumentsRef.current = documents; }, [documents]);
  const markSaved = useCallback((snapshot: FileDocument[]) => {
    savedDocumentsRef.current = snapshot;
    setSavedDocuments(snapshot);
  }, []);
  const persistedDocumentIds = useMemo(() => new Set(savedDocuments?.map(({ id }) => id)), [savedDocuments]);
  const inFlightSaveRef = useRef<Promise<void> | null>(null);
  const saveError = saveFailure?.documents === documents ? saveFailure.message : null;
  const saveStatus: SaveStatus = hydrationStatus !== 'ready' || sameDocuments(documents, savedDocuments)
    ? 'saved' : saveError ? 'error' : 'saving';
  const retrySave = useCallback(() => {
    setSaveFailure(null);
    setSaveAttempt((attempt) => attempt + 1);
  }, []);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadRequestRef = useRef(0);
  const workspaceInitializedRef = useRef(false);

  const activeDocument = documents.find((doc) => doc.id === activeFileId);
  const activeFileName = activeDocument?.name || '';
  const abcCode = activeDocument?.abcSource || '';
  const abcRevision = activeDocument?.revision || 0;

  const editingHistory = useMemo((): EditHistoryEntry[] => {
    if (!activeDocument) return [];
    return synthesizeInitialHistory(activeDocument);
  }, [activeDocument]);

  const activeHistoryIndex = useMemo(() => {
    if (!activeDocument || editingHistory.length === 0) return 0;
    if (
      activeDocument.historyIndex !== undefined &&
      activeDocument.historyIndex >= 0 &&
      activeDocument.historyIndex < editingHistory.length
    ) {
      return activeDocument.historyIndex;
    }
    return editingHistory.length - 1;
  }, [activeDocument, editingHistory]);

  const canUndo = activeHistoryIndex > 0;
  const canRedo = activeHistoryIndex < editingHistory.length - 1;

  // Hydrate documents from the shared SQLite service on mount
  useEffect(() => {
    let cancelled = false;
    async function hydrate() {
      try {
        const docs = await storageAdapter.getDocuments();
        if (!cancelled) {
          markSaved(docs);
          setDocuments(docs);
          const searchFile = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('file') : null;
          const sessionFile = typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage.getItem(ACTIVE_FILE_KEY) : null;
          const localActiveFile = typeof window !== 'undefined' ? window.localStorage.getItem(ACTIVE_FILE_KEY) : null;
          if (searchFile && docs.some((d) => d.id === searchFile)) {
            setActiveFileId(searchFile);
          } else if (sessionFile && docs.some((d) => d.id === sessionFile)) {
            setActiveFileId(sessionFile);
          } else if (localActiveFile && docs.some((d) => d.id === localActiveFile)) {
            setActiveFileId(localActiveFile);
          } else if (docs.length > 0 && !docs.some((d) => d.id === activeFileId)) {
            setActiveFileId(docs[0].id);
          }
          setHydrationStatus('ready');
        }
      } catch (err) {
        if (!cancelled) {
          setHydrationStatus('error');
          setError(err instanceof Error ? err.message : 'Failed to hydrate documents.');
        }
      }
    }
    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [markSaved]);

  const handleRefreshDocuments = useCallback(async () => {
    try {
      const startingDocuments = latestDocumentsRef.current;
      const canRefresh = () => latestDocumentsRef.current === startingDocuments
        && sameDocuments(startingDocuments, savedDocumentsRef.current);
      if (!canRefresh()) return;

      const remote = await storageAdapter.getDocuments(canRefresh);
      if (!canRefresh()) return;
      const next = JSON.stringify(startingDocuments) === JSON.stringify(remote) ? startingDocuments : remote;
      markSaved(next);
      setDocuments(next);
      setActiveFileId((currentActive) => {
        if (currentActive && !remote.some((d) => d.id === currentActive)) {
          return remote[0]?.id || '';
        }
        return currentActive;
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Scores could not be refreshed.');
    }
  }, [markSaved]);

  useEffect(() => {
    if (hydrationStatus !== 'ready' || sameDocuments(documents, savedDocumentsRef.current)) return;
    let cancelled = false;
    const timeout = window.setTimeout(async () => {
      while (inFlightSaveRef.current) await inFlightSaveRef.current;
      if (cancelled || sameDocuments(documents, savedDocumentsRef.current)) return;

      const save = storageAdapter.saveDocuments(documents)
        .then(() => {
          markSaved(documents);
          setSaveFailure(null);
        })
        .catch((caught: unknown) => {
          console.error('Failed to auto-save documents:', caught);
          setSaveFailure({
            documents,
            message: caught instanceof Error ? caught.message : 'Changes could not be saved.',
          });
        })
        .finally(() => { inFlightSaveRef.current = null; });
      inFlightSaveRef.current = save;
    }, AUTOSAVE_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [documents, hydrationStatus, markSaved, saveAttempt]);

  useEffect(() => {
    if (activeFileId) {
      try {
        window.sessionStorage?.setItem(ACTIVE_FILE_KEY, activeFileId);
      } catch { /* ignore */ }
      window.localStorage.setItem(ACTIVE_FILE_KEY, activeFileId);
      if (typeof window !== 'undefined' && window.location && window.history?.replaceState) {
        try {
          const url = new URL(window.location.href);
          if (url.searchParams.get('file') !== activeFileId) {
            url.searchParams.set('file', activeFileId);
            window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`);
          }
        } catch { /* ignore invalid url environments */ }
      }
    } else {
      try {
        window.sessionStorage?.removeItem(ACTIVE_FILE_KEY);
      } catch { /* ignore */ }
      window.localStorage.removeItem(ACTIVE_FILE_KEY);
      if (typeof window !== 'undefined' && window.location && window.history?.replaceState) {
        try {
          const url = new URL(window.location.href);
          if (url.searchParams.has('file')) {
            url.searchParams.delete('file');
            window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`);
          }
        } catch { /* ignore invalid url environments */ }
      }
    }
  }, [activeFileId]);

  const handleSelectFile = useCallback((fileId: string) => {
    if (fileId !== activeFileId) {
      setActiveFileId(fileId);
      setActiveAnchor(null);
      setError(null);
    }
  }, [activeFileId]);

  const handleAbcChange = useCallback((newAbc: string, options?: AbcChangeOptions) => {
    if (!activeFileId) return;
    if (!options?.preserveSelection) setActiveAnchor(null);
    const scoreInfoOverrides = options?.scoreInfoOverrides;
    const hasScoreInfoOverrides = scoreInfoOverrides !== undefined && Object.keys(scoreInfoOverrides).length > 0;
    setDocuments((docs) =>
      docs.map((doc) => {
        if (doc.id !== activeFileId) return doc;
        if (doc.abcSource === newAbc) {
          if (!hasScoreInfoOverrides) return doc;
          return {
            ...doc,
            scoreInfo: { ...doc.scoreInfo, ...scoreInfoOverrides },
            updatedAt: new Date().toISOString(),
          };
        }

        const currentHistory = synthesizeInitialHistory(doc);
        const currentIndex = doc.historyIndex !== undefined && doc.historyIndex >= 0 && doc.historyIndex < currentHistory.length
          ? doc.historyIndex
          : currentHistory.length - 1;
        const trimmedHistory = currentHistory.slice(0, currentIndex + 1);
        const newHistoryEntry = createBodyHistoryEntry(doc, newAbc);
        const nextHistory = limitHistoryEntries([...trimmedHistory, newHistoryEntry], MAX_HISTORY_ENTRIES);

        const now = new Date().toISOString();
        const nextRevision = doc.revision + 1;
        const newVersion: ScoreVersion = {
          revision: nextRevision,
          abcSource: newAbc,
          createdAt: now,
          reason: 'manual-edit',
        };

        const parsedMeta = parseAbcMetadata(newAbc);

        return {
          ...doc,
          abcSource: newAbc,
          revision: nextRevision,
          scoreInfo: {
            ...doc.scoreInfo,
            title: parsedMeta.title || doc.scoreInfo.title,
            subtitle: parsedMeta.subtitle,
            composer: parsedMeta.composer || doc.scoreInfo.composer,
            key: parsedMeta.key || doc.scoreInfo.key,
            meter: parsedMeta.meter || doc.scoreInfo.meter,
            tempoText: parsedMeta.tempoText || doc.scoreInfo.tempoText,
            ...scoreInfoOverrides,
          },
          versions: limitScoreVersions([...doc.versions, newVersion]),
          history: nextHistory,
          historyIndex: nextHistory.length - 1,
          updatedAt: now,
        };
      })
    );
  }, [activeFileId]);

  const handleUpdateMetadata = useCallback((updates: Partial<ScoreMetadata>) => {
    if (!activeFileId) return;
    setDocuments((docs) =>
      docs.map((doc) => {
        if (doc.id !== activeFileId) return doc;
        const newAbc = updateAbcHeaderMetadata(doc.abcSource, updates);
        if (newAbc === doc.abcSource) return doc;

        const currentHistory = synthesizeInitialHistory(doc);
        const currentIndex = doc.historyIndex !== undefined && doc.historyIndex >= 0 && doc.historyIndex < currentHistory.length
          ? doc.historyIndex
          : currentHistory.length - 1;
        const trimmedHistory = currentHistory.slice(0, currentIndex + 1);
        const newHistoryEntry = createMetadataHistoryEntry(doc, newAbc, updates);
        const nextHistory = limitHistoryEntries([...trimmedHistory, newHistoryEntry], MAX_HISTORY_ENTRIES);

        const now = new Date().toISOString();
        const nextRevision = doc.revision + 1;
        const newVersion: ScoreVersion = {
          revision: nextRevision,
          abcSource: newAbc,
          createdAt: now,
          reason: 'manual-edit',
        };

        const parsedMeta = parseAbcHeaderMetadata(newAbc);

        return {
          ...doc,
          abcSource: newAbc,
          revision: nextRevision,
          scoreInfo: {
            ...doc.scoreInfo,
            title: parsedMeta.title || doc.scoreInfo.title,
            subtitle: parsedMeta.subtitle,
            composer: parsedMeta.composer || doc.scoreInfo.composer,
            key: parsedMeta.key || doc.scoreInfo.key,
            meter: parsedMeta.meter || doc.scoreInfo.meter,
            tempoText: parsedMeta.tempoText || doc.scoreInfo.tempoText,
          },
          versions: limitScoreVersions([...doc.versions, newVersion]),
          history: nextHistory,
          historyIndex: nextHistory.length - 1,
          updatedAt: now,
        };
      })
    );
  }, [activeFileId]);

  const handleProcessMusicXml = useCallback(async (fileData: ArrayBuffer | string, fileName: string) => {
    workspaceInitializedRef.current = true;
    const requestId = ++loadRequestRef.current;
    try {
      setLoading(true);
      setError(null);

      let abc = '';
      if (typeof fileData === 'string' && (fileName.endsWith('.abc') || fileData.startsWith('X:'))) {
        abc = fileData;
      } else {
        const xmlText = await extractMusicXml(fileData);
        abc = parseMusicXmlToAbc(xmlText);
      }

      if (requestId !== loadRequestRef.current) return;

      const sourceType = fileName.endsWith('.mxl') ? 'mxl' : fileName.endsWith('.abc') ? 'abc' : 'musicxml';
      const newDoc = createDocumentFromAbc(fileName, sourceType, abc);

      setDocuments((prevDocs) => [newDoc, ...prevDocs.filter((doc) => doc.name !== fileName)]);
      setActiveFileId(newDoc.id);
      setActiveAnchor(null);
    } catch (caught) {
      if (requestId !== loadRequestRef.current) return;
      setError(caught instanceof Error ? caught.message : 'Failed to parse file.');
    } finally {
      if (requestId === loadRequestRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const handleCreateDocument = useCallback((abcSource: string, title: string, options?: { id?: string; activate?: boolean }) => {
    workspaceInitializedRef.current = true;
    // Creating a score wins over any first-run sample fetch still in flight.
    // Only foreground creation interrupts a pending open; background completion
    // must leave the user's current import/sample request and its status intact.
    if (options?.activate !== false) loadRequestRef.current += 1;
    const safeFileName = `${title.trim() || 'Untitled score'}.abc`;
    const newDocument = createDocumentFromAbc(safeFileName, 'abc', abcSource, title);
    if (options?.id) newDocument.id = options.id;
    setDocuments((current) => current.some((document) => document.id === newDocument.id) ? current : [newDocument, ...current]);
    if (options?.activate !== false) {
      setActiveFileId(newDocument.id); setActiveAnchor(null);
      setLoading(false); setError(null);
    }
    return newDocument.id;
  }, []);

  const handleMeasureMutation = useCallback((
    mutation: MeasureMutation,
    reason: ScoreVersion['reason'] = 'manual-edit',
  ): MeasureMutationResult => {
    if (!activeDocument) return { status: 'invalid', errors: ['Open a score before editing measures.'] };
    const result = applyMeasureMutation(activeDocument.abcSource, mutation);
    if (result.status !== 'valid') return result;
    const annotations = rebaseAnnotationsForMutation(activeDocument.annotations, mutation);
    const documentWithRebasedAnnotations = {
      ...activeDocument,
      annotations,
      // Seed history from the pre-mutation document before the new body entry
      // captures rebased annotations, so Undo restores both score and overlays.
      history: synthesizeInitialHistory(activeDocument),
    };
    const updatedDocument = updateDocumentAbc(
      documentWithRebasedAnnotations,
      result.abcSource,
      reason,
      { measures: (() => {
        try { return extractScore(result.abcSource).measures.length; } catch { return activeDocument.scoreInfo.measures; }
      })() },
    );
    setDocuments((current) => current.map((document) => (
      document.id === activeDocument.id ? updatedDocument : document
    )));
    setActiveAnchor(result.affectedSpan);
    setError(null);
    return result;
  }, [activeDocument]);

  const handleWholeScoreReplacement = useCallback((
    replacementAbc: string,
    reason: ScoreVersion['reason'] = 'tool-apply',
  ): MeasureMutationResult => {
    if (!activeDocument) return { status: 'invalid', errors: ['Open a score before editing it.'] };
    const result = applyWholeScoreReplacement(activeDocument.abcSource, replacementAbc);
    if (result.status !== 'valid') return result;
    const retainedAnnotations = retainAnnotationsForWholeScoreReplacement(
      activeDocument.annotations,
      activeDocument.abcSource,
      result.abcSource,
    );
    const documentWithRetainedAnnotations = {
      ...activeDocument,
      annotations: retainedAnnotations,
      history: synthesizeInitialHistory(activeDocument),
    };
    const updatedDocument = updateDocumentAbc(
      documentWithRetainedAnnotations,
      result.abcSource,
      reason,
      { measures: result.affectedSpan.endMeasure },
    );
    setDocuments((current) => current.map((document) => (
      document.id === activeDocument.id ? updatedDocument : document
    )));
    setActiveAnchor(result.affectedSpan);
    setError(null);
    return result;
  }, [activeDocument]);

  const loadSample = useCallback(async (sample: MusicSample) => {
    const sampleName = `${sample.title} (${sample.type.toUpperCase()})`;
    const existingDoc = documents.find((doc) => doc.name === sampleName);
    if (existingDoc) {
      setActiveFileId(existingDoc.id);
      setActiveAnchor(null);
      return;
    }

    const requestId = ++loadRequestRef.current;
    try {
      setLoading(true);
      setError(null);

      const response = await fetch(sample.filename);
      if (!response.ok) {
        throw new Error(`Failed to fetch sample file: ${response.statusText}`);
      }

      let abc = '';
      if (sample.type === 'mxl') {
        const buffer = await response.arrayBuffer();
        const xmlText = await extractMusicXml(buffer);
        abc = parseMusicXmlToAbc(xmlText);
      } else if (sample.type === 'abc') {
        abc = await response.text();
      } else {
        const text = await response.text();
        abc = parseMusicXmlToAbc(text);
      }

      if (requestId !== loadRequestRef.current) return;

      const newDoc = sampleToDocument(sample, abc);
      setDocuments((prevDocs) => [...prevDocs, newDoc]);
      setActiveFileId(newDoc.id);
      setActiveAnchor(null);
    } catch (caught) {
      if (requestId !== loadRequestRef.current) return;
      setError(caught instanceof Error ? caught.message : 'Failed to load sample track.');
    } finally {
      if (requestId === loadRequestRef.current) {
        setLoading(false);
      }
    }
  }, [documents]);

  // Initial setup: ONLY run after hydration has finished
  useEffect(() => {
    if (hydrationStatus !== 'ready') return;
    if (workspaceInitializedRef.current) return;
    workspaceInitializedRef.current = true;

    if (documents.length === 0 && PRESET_SAMPLES.length > 0) {
      void loadSample(PRESET_SAMPLES[0]);
    } else if (!activeFileId && documents.length > 0) {
      setActiveFileId(documents[0].id);
    }
  }, [hydrationStatus, activeFileId, documents, loadSample]);

  const handleDeleteDocument = useCallback((fileId: string) => {
    void window.choraleAI?.removeAnalysis?.(fileId).catch(() => {});
    setDocuments((prevDocs) => {
      const nextDocs = prevDocs.filter((doc) => doc.id !== fileId);
      if (activeFileId === fileId) {
        const remaining = nextDocs[0]?.id || '';
        setActiveFileId(remaining);
        setActiveAnchor(null);
      }
      return nextDocs;
    });
  }, [activeFileId]);

  const handleDuplicateDocument = useCallback((fileId: string) => {
    setDocuments((prevDocs) => {
      const sourceIndex = prevDocs.findIndex((doc) => doc.id === fileId);
      if (sourceIndex === -1) return prevDocs;
      const copy = duplicateDocument(prevDocs[sourceIndex]);
      const nextDocs = [...prevDocs];
      nextDocs.splice(sourceIndex + 1, 0, copy);
      return nextDocs;
    });
  }, []);

  const handleReorderDocument = useCallback((
    sourceFileId: string,
    targetFileId: string,
    placement: 'before' | 'after',
  ) => {
    setDocuments((prevDocs) => {
      const sourceIndex = prevDocs.findIndex((doc) => doc.id === sourceFileId);
      const targetIndex = prevDocs.findIndex((doc) => doc.id === targetFileId);
      if (sourceIndex === -1 || targetIndex === -1 || sourceIndex === targetIndex) {
        return prevDocs;
      }

      const nextDocs = [...prevDocs];
      const [moved] = nextDocs.splice(sourceIndex, 1);
      const adjustedTargetIndex = nextDocs.findIndex((doc) => doc.id === targetFileId);
      const insertionIndex = placement === 'after'
        ? adjustedTargetIndex + 1
        : adjustedTargetIndex;
      nextDocs.splice(insertionIndex, 0, moved);
      return nextDocs;
    });
  }, []);

  const handleAddAnnotations = useCallback((annotations: readonly Annotation[]) => {
    if (!activeFileId || annotations.length === 0) return;

    // Validate annotations and reject invalid ones
    const validAnnotations: Annotation[] = [];
    for (const raw of annotations) {
      const validated = validateAnnotation(raw) ?? normalizeAnnotation(raw);
      if (validated) {
        validAnnotations.push(validated);
      } else {
        console.warn('Rejected invalid annotation:', raw);
      }
    }
    if (validAnnotations.length === 0) return;

    setDocuments((current) => current.map((document) => {
      if (document.id !== activeFileId) return document;

      try {
        const existingIds = new Set(document.annotations.map(({ id }) => id));
        const seenBatchIds = new Set<string>();
        const nonDuplicateAnnotations: Annotation[] = [];
        for (const ann of validAnnotations) {
          if (!existingIds.has(ann.id) && !seenBatchIds.has(ann.id)
            && ![...document.annotations, ...nonDuplicateAnnotations].some(existing => isDuplicateAnnotation(existing, ann))) {
            seenBatchIds.add(ann.id);
            nonDuplicateAnnotations.push(ann);
          } else {
            console.warn(`Skipped duplicate annotation: ${ann.id}`);
          }
        }
        if (nonDuplicateAnnotations.length === 0) return document;

        const docWithNewAnnotations = appendDocumentAnnotations(document, nonDuplicateAnnotations);
        const currentHistory = synthesizeInitialHistory(document);
        const currentIndex = document.historyIndex !== undefined && document.historyIndex >= 0 && document.historyIndex < currentHistory.length
          ? document.historyIndex
          : currentHistory.length - 1;
        const trimmedHistory = currentHistory.slice(0, currentIndex + 1);

        const newHistoryEntry = nonDuplicateAnnotations.length === 1
          ? createAnnotationHistoryEntry(document, 'add', nonDuplicateAnnotations[0], docWithNewAnnotations.annotations)
          : createBatchAnnotationsHistoryEntry(document, 'add', nonDuplicateAnnotations, docWithNewAnnotations.annotations);

        const nextHistory = limitHistoryEntries([...trimmedHistory, newHistoryEntry], MAX_HISTORY_ENTRIES);

        return {
          ...docWithNewAnnotations,
          history: nextHistory,
          historyIndex: nextHistory.length - 1,
          updatedAt: newHistoryEntry.timestamp,
        };
      } catch (err) {
        console.warn('Failed to append annotations safely:', err);
        return document;
      }
    }));
  }, [activeFileId]);

  const handleAddAnnotation = useCallback((annotation: Annotation) => {
    handleAddAnnotations([annotation]);
  }, [handleAddAnnotations]);

  const handleUpdateAnnotation = useCallback((annotation: Annotation) => {
    if (!activeFileId) return;

    const validated = validateAnnotation(annotation) ?? normalizeAnnotation(annotation);
    if (!validated) {
      console.warn('Rejected invalid annotation update:', annotation);
      return;
    }

    setDocuments((current) => current.map((document) => {
      if (document.id !== activeFileId) return document;

      try {
        const docWithUpdatedAnnotations = updateDocumentAnnotation(document, validated);
        const currentHistory = synthesizeInitialHistory(document);
        const currentIndex = document.historyIndex !== undefined && document.historyIndex >= 0 && document.historyIndex < currentHistory.length
          ? document.historyIndex
          : currentHistory.length - 1;
        const trimmedHistory = currentHistory.slice(0, currentIndex + 1);

        const newHistoryEntry = createAnnotationHistoryEntry(
          document,
          'edit',
          validated,
          docWithUpdatedAnnotations.annotations
        );
        const nextHistory = limitHistoryEntries([...trimmedHistory, newHistoryEntry], MAX_HISTORY_ENTRIES);

        return {
          ...docWithUpdatedAnnotations,
          history: nextHistory,
          historyIndex: nextHistory.length - 1,
          updatedAt: newHistoryEntry.timestamp,
        };
      } catch (err) {
        console.warn('Failed to update annotation safely:', err);
        return document;
      }
    }));
  }, [activeFileId]);

  const handleDeleteAnnotation = useCallback((annotationId: AnnotationId) => {
    if (!activeFileId) return;
    setDocuments((current) => current.map((document) => {
      if (document.id !== activeFileId) return document;

      try {
        const deletedAnnotation = document.annotations.find((a) => a.id === annotationId);
        const docWithDeletedAnnotations = deleteDocumentAnnotation(document, annotationId);
        const currentHistory = synthesizeInitialHistory(document);
        const currentIndex = document.historyIndex !== undefined && document.historyIndex >= 0 && document.historyIndex < currentHistory.length
          ? document.historyIndex
          : currentHistory.length - 1;
        const trimmedHistory = currentHistory.slice(0, currentIndex + 1);

        const newHistoryEntry = deletedAnnotation
          ? createAnnotationHistoryEntry(
              document,
              'delete',
              deletedAnnotation,
              docWithDeletedAnnotations.annotations
            )
          : createBodyHistoryEntry(document, document.abcSource, 'Deleted annotation');

        const nextHistory = limitHistoryEntries([...trimmedHistory, newHistoryEntry], MAX_HISTORY_ENTRIES);

        return {
          ...docWithDeletedAnnotations,
          history: nextHistory,
          historyIndex: nextHistory.length - 1,
          updatedAt: newHistoryEntry.timestamp,
        };
      } catch (err) {
        console.warn('Failed to delete annotation safely:', err);
        return document;
      }
    }));
  }, [activeFileId]);

  const handleSetAnnotations = useCallback((annotations: readonly Annotation[]) => {
    if (!activeFileId) return;

    const seenIds = new Set<string>();
    const validAnnotations: Annotation[] = [];
    for (const ann of annotations) {
      const validated = validateAnnotation(ann) ?? normalizeAnnotation(ann);
      if (validated && !seenIds.has(validated.id)) {
        seenIds.add(validated.id);
        validAnnotations.push(validated);
      } else if (!validated) {
        console.warn('Rejected invalid annotation in setAnnotations:', ann);
      }
    }

    setDocuments((current) => current.map((document) => {
      if (document.id !== activeFileId) return document;
      return {
        ...document,
        annotations: validAnnotations,
        updatedAt: new Date().toISOString(),
      };
    }));
  }, [activeFileId]);

  const handleDeleteAnnotations = useCallback((annotationIds: readonly string[]) => {
    if (!activeFileId || annotationIds.length === 0) return;
    const toDelete = new Set(annotationIds);
    setDocuments((current) => current.map((document) => {
      if (document.id !== activeFileId) return document;
      return {
        ...document,
        annotations: document.annotations.filter((a) => !toDelete.has(a.id)),
        updatedAt: new Date().toISOString(),
      };
    }));
  }, [activeFileId]);

  const handleRevertTo = useCallback((target: string | number) => {
    if (!activeFileId || editingHistory.length === 0) return;

    let targetIndex = -1;
    if (typeof target === 'number') {
      targetIndex = target;
    } else {
      targetIndex = editingHistory.findIndex((entry) => entry.id === target);
    }

    if (targetIndex < 0 || targetIndex >= editingHistory.length) return;
    const targetEntry = editingHistory[targetIndex];

    setDocuments((docs) =>
      docs.map((doc) => {
        if (doc.id !== activeFileId) return doc;
        return {
          ...doc,
          abcSource: targetEntry.abcSource,
          revision: targetEntry.revision,
          scoreInfo: { ...targetEntry.scoreInfo },
          annotations: [...targetEntry.annotations],
          historyIndex: targetIndex,
          updatedAt: new Date().toISOString(),
        };
      })
    );
  }, [activeFileId, editingHistory]);

  const handleUndo = useCallback(() => {
    if (!canUndo) return;
    handleRevertTo(activeHistoryIndex - 1);
  }, [canUndo, activeHistoryIndex, handleRevertTo]);

  const handleRedo = useCallback(() => {
    if (!canRedo) return;
    handleRevertTo(activeHistoryIndex + 1);
  }, [canRedo, activeHistoryIndex, handleRevertTo]);

  return {
    documents,
    hydrationStatus,
    persistedDocumentIds,
    activeFileId,
    activeDocument,
    activeFileName,
    abcCode,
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
    canUndo,
    canRedo,
    handleUndo,
    handleRedo,
    handleRevertTo,
    handleSelectFile,
    handleAbcChange,
    handleUpdateMetadata,
    handleCreateDocument,
    handleMeasureMutation,
    handleWholeScoreReplacement,
    handleProcessMusicXml,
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
  };
};
