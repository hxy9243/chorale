import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getAbcCompletions, type AbcCompletionResult } from "../music/abcCompletions";
import { AlertTriangle, Check, Copy, LoaderCircle } from "lucide-react";

import type { ScoreAnchor } from "../types/document";
import {
  analyzeRawAbcLines,
  applyAbcMeasureEdits,
  buildAbcPresentation,
  resolvePlaybackMeasure,
  transposeAbcMeasureText,
  validateAbcHeaderEdit,
  validateAbcMeasureEdit,
  type AbcPresentation,
  type AbcHeaderLine,
  type AbcMeasureCell,
  type AbcTextRange,
  type PlaybackSourceRanges,
} from "../music/abcPresentation";
import { validateKeySignature } from "../utils/abcMetadata";
import {
  animateHorizontalScrollTo,
  calculateCenterScrollLeft,
  type SmoothScrollController,
} from "../utils/autoScroll";
import {
  type MeasureMutation,
  type MeasureMutationResult,
} from "../music/scoreDrafting";
import { MeasureDraftingToolbar } from "./MeasureDraftingToolbar";
import { AbcEditingHelp } from "./AbcEditingHelp";
import { MEASURE_SHORTCUTS } from "../music/abcEditorShortcuts";

interface AbcEditorProps {
  abcCode: string;
  onAbcChange: (newAbc: string, options?: { preserveSelection?: boolean }) => void;
  documentId?: string;
  revision?: number;
  activeAnchor?: ScoreAnchor | null;
  focusSelectionRequest?: { documentId: string; revision: number; anchor: ScoreAnchor } | null;
  onSelectAnchor?: (anchor: ScoreAnchor | null) => void;
  onNavigateMeasure?: (anchor: ScoreAnchor) => void;
  onMeasureMutation?: (mutation: MeasureMutation) => MeasureMutationResult;
  playbackSourceRanges?: PlaybackSourceRanges | null;
  onFocusMeasure?: (measure: number | null) => void;
  onDraftPreview?: (source: string | null) => void;
  onPreviewMeasure?: (measure: number, source: string) => void;
  validationState?: "idle" | "building" | "valid" | "invalid";
  validationMessage?: string | null;
  visible?: boolean;
}

type Draft = {
  cellId: string;
  value: string;
  baseDocumentId?: string;
  baseRevision: number;
  error: string | null;
};

type HeaderDraft = {
  range: AbcTextRange;
  tag: string;
  value: string;
  baseDocumentId?: string;
  baseRevision: number;
  error: string | null;
};

const findCell = (cells: readonly AbcMeasureCell[], cellId: string) =>
  cells.find(({ id }) => id === cellId);

const escapeSelector = (value: string) =>
  globalThis.CSS?.escape
    ? globalThis.CSS.escape(value)
    : value.replace(/[^a-zA-Z0-9_-]/g, "\\$&");

const alignMeasureSources = (cells: readonly AbcMeasureCell[]) => {
  // Use parsed timing, including tuplets, rather than stretching each voice to
  // the header meter. Near-equal floating point representations share a column.
  const sameOnset = (left: number, right: number) => Math.abs(left - right) < 1e-9;
  const onsets = [0, ...cells.flatMap((cell) => cell.events.map((event) => event.start))]
    .sort((left, right) => left - right)
    .filter((start, index, starts) => index === 0 || !sameOnset(start, starts[index - 1]));
  const sources = new Map(cells.map((cell) => {
    const columns = onsets.map(() => "");
    const bodyEnd = cell.closingBarRange?.start ?? cell.range.end;
    if (!cell.events.length) columns[0] = cell.text.slice(0, bodyEnd - cell.range.start);
    cell.events.forEach((event, index) => {
      const column = onsets.findIndex((start) => sameOnset(start, event.start));
      const start = index === 0 ? 0 : event.range.start - cell.range.start;
      const end = cell.events[index + 1]?.range.start ?? bodyEnd;
      // Keep source fragments intact; the closing boundary has its own column.
      columns[column] += cell.text.slice(start, end - cell.range.start);
    });
    return [cell.id, columns] as const;
  }));
  return { onsets, sources };
};

const fractionFromText = (value: string | undefined, fallback: [number, number]) => {
  const match = value?.trim().match(/^(\d+)\s*\/\s*(\d+)$/);
  if (!match || Number(match[1]) <= 0 || Number(match[2]) <= 0) return fallback;
  return [Number(match[1]), Number(match[2])] as [number, number];
};

const defaultAbcNoteLength = (meter: string | undefined): [number, number] => {
  if (meter === "C" || meter === "C|") return [1, 8];
  const [numerator, denominator] = fractionFromText(meter, [4, 4]);
  return numerator * 4 < denominator * 3 ? [1, 16] : [1, 8];
};

const gcd = (left: number, right: number) => {
  let a = Math.abs(left);
  let b = Math.abs(right);
  while (b) [a, b] = [b, a % b];
  return a || 1;
};

const noteToken = (defaultLength: readonly [number, number], duration: readonly [number, number]) => {
  const numerator = duration[0] * defaultLength[1];
  const denominator = duration[1] * defaultLength[0];
  const divisor = gcd(numerator, denominator);
  const whole = numerator / divisor;
  const fraction = denominator / divisor;
  const suffix = whole === 1 && fraction === 1
    ? ""
    : fraction === 1 ? String(whole) : whole === 1 ? `/${fraction}` : `${whole}/${fraction}`;
  return `C${suffix}`;
};

const TOOLBELT_HEIGHT_KEY = "chorale.workspace.toolbeltHeight";
const DEFAULT_TOOLBELT_HEIGHT = 328;
const MIN_TOOLBELT_HEIGHT = 80;
const MAX_TOOLBELT_HEIGHT = 640;

export const AbcEditor: React.FC<AbcEditorProps> = ({
  abcCode,
  onAbcChange,
  documentId,
  revision = 0,
  activeAnchor = null,
  focusSelectionRequest,
  onSelectAnchor,
  onNavigateMeasure,
  onMeasureMutation,
  playbackSourceRanges = null,
  onPreviewMeasure,
  onDraftPreview,
  onFocusMeasure,
  validationState = "idle",
  validationMessage,
  visible = true,
}) => {
  const [focusedMeasure, setFocusedMeasure] = useState<number | null>(null);
  const focusCallbackRef = useRef(onFocusMeasure);
  useEffect(() => { focusCallbackRef.current = onFocusMeasure; }, [onFocusMeasure]);
  const completionId = useId();
  const [completion, setCompletion] = useState<{ result: AbcCompletionResult; index: number; value: string; cellId: string; caret: number; left: number; top: number; above: boolean; maxHeight: number } | null>(null);
  const previewCallbackRef = useRef(onDraftPreview);
  useEffect(() => { previewCallbackRef.current = onDraftPreview; }, [onDraftPreview]);
  const [copied, setCopied] = useState(false);
  const [view, setView] = useState<"measures" | "raw">("measures");
  const [horizontalScrollProgress, setHorizontalScrollProgress] = useState(0);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [pendingNavigation, setPendingNavigation] = useState<{ cellId: string; source: string; caret: number; documentId?: string } | null>(null);
  const [headerDraft, setHeaderDraft] = useState<HeaderDraft | null>(null);
  const [toolbeltOpen, setToolbeltOpen] = useState(true);
  const [toolbeltHeight, setToolbeltHeight] = useState<number>(() => {
    if (typeof window === "undefined") return DEFAULT_TOOLBELT_HEIGHT;
    const stored = window.localStorage.getItem(TOOLBELT_HEIGHT_KEY);
    if (!stored) return DEFAULT_TOOLBELT_HEIGHT;
    const parsed = Number(stored);
    return Number.isFinite(parsed) && parsed >= MIN_TOOLBELT_HEIGHT && parsed <= MAX_TOOLBELT_HEIGHT
      ? parsed
      : DEFAULT_TOOLBELT_HEIGHT;
  });
  const [basicToolsOpen, setBasicToolsOpen] = useState(true);
  const [sheetInfoOpen, setSheetInfoOpen] = useState(false);
  const [transposeToolsOpen, setTransposeToolsOpen] = useState(false);
  const [structureToolsOpen, setStructureToolsOpen] = useState(true);
  const [keyDraft, setKeyDraft] = useState("C");
  const [measureToolErrors, setMeasureToolErrors] = useState<readonly string[]>([]);
  const selectionOriginRef = useRef<number | null>(null);
  const composingRef = useRef(false);
  const [compositionActive, setCompositionActive] = useState(false);
  const committingRef = useRef(false);
  const editorCardRef = useRef<HTMLElement>(null);
  const editorBodyRef = useRef<HTMLDivElement>(null);
  const measureTimelineRef = useRef<HTMLDivElement>(null);

  const beginToolbeltResize = (event: React.PointerEvent) => {
    const startY = event.clientY;
    const startHeight = toolbeltHeight;
    const target = event.currentTarget;
    try {
      target.setPointerCapture(event.pointerId);
    } catch {
      // safe fallback
    }

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const deltaY = moveEvent.clientY - startY;
      const nextHeight = Math.max(
        MIN_TOOLBELT_HEIGHT,
        Math.min(MAX_TOOLBELT_HEIGHT, Math.round(startHeight + deltaY)),
      );
      setToolbeltHeight(nextHeight);
      try {
        window.localStorage.setItem(TOOLBELT_HEIGHT_KEY, String(nextHeight));
      } catch {
        // safe fallback
      }
    };

    const handlePointerUp = (upEvent: PointerEvent) => {
      try {
        target.releasePointerCapture(upEvent.pointerId);
      } catch {
        // safe fallback
      }
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
  };

  const handleToolbeltReset = () => {
    setToolbeltHeight(DEFAULT_TOOLBELT_HEIGHT);
    try {
      window.localStorage.setItem(TOOLBELT_HEIGHT_KEY, String(DEFAULT_TOOLBELT_HEIGHT));
    } catch {
      // safe fallback
    }
  };

  const handleToolbeltKeyDown = (event: React.KeyboardEvent) => {
    let nextHeight = toolbeltHeight;
    const STEP = 16;
    switch (event.key) {
      case "ArrowUp":
        nextHeight = Math.max(MIN_TOOLBELT_HEIGHT, toolbeltHeight - STEP);
        break;
      case "ArrowDown":
        nextHeight = Math.min(MAX_TOOLBELT_HEIGHT, toolbeltHeight + STEP);
        break;
      case "Home":
        nextHeight = MIN_TOOLBELT_HEIGHT;
        break;
      case "End":
        nextHeight = MAX_TOOLBELT_HEIGHT;
        break;
      case "Enter":
      case " ":
        nextHeight = DEFAULT_TOOLBELT_HEIGHT;
        break;
      default:
        return;
    }
    event.preventDefault();
    setToolbeltHeight(nextHeight);
    try {
      window.localStorage.setItem(TOOLBELT_HEIGHT_KEY, String(nextHeight));
    } catch {
      // safe fallback
    }
  };
  const horizontalScrollControllerRef = useRef<SmoothScrollController | null>(
    null,
  );
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const measureInputRef = useRef<HTMLInputElement>(null);
  const draftSelectionRef = useRef({ start: 0, end: 0 });

  const handleTextareaScroll = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (backdropRef.current) {
      backdropRef.current.scrollTop = textarea.scrollTop;
      backdropRef.current.scrollLeft = textarea.scrollLeft;
    }
  };

  const presentationResult = useMemo(() => {
    try {
      return { presentation: buildAbcPresentation(abcCode), error: null };
    } catch (error) {
      return {
        presentation: null,
        error:
          error instanceof Error ? error.message : "ABC formatting failed.",
      };
    }
  }, [abcCode]);
  const presentation = presentationResult.presentation;
  const cells = useMemo(
    () =>
      presentation?.voices.flatMap(({ cells: voiceCells }) => voiceCells) || [],
    [presentation],
  );
  const handledFocusRequest = useRef<typeof focusSelectionRequest>(null);
  useEffect(() => {
    const request = focusSelectionRequest;
    if (!visible || !request || handledFocusRequest.current === request
      || request.documentId !== documentId || request.revision !== revision || !presentation) return;
    if (view !== 'measures') { setView('measures'); return; }
    handledFocusRequest.current = request;
    const cell = cells.find((candidate) => candidate.measureNumber === request.anchor.startMeasure
      && (!request.anchor.voiceId || candidate.voiceId === request.anchor.voiceId));
    if (!cell) return;
    setFocusedMeasure(cell.measureNumber);
    // Focus the existing source cell without replacing an in-progress draft.
    queueMicrotask(() => {
      const group = editorBodyRef.current?.querySelector<HTMLElement>(`[data-cell-text="${escapeSelector(cell.id)}"]`);
      group?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      (group?.querySelector<HTMLElement>('input') ?? group)?.focus({ preventScroll: true });
    });
  }, [focusSelectionRequest, documentId, revision, visible, presentation, cells, view]);
  const expectedMeasureDomain = useMemo(() => {
    if (!presentation) return [];
    const measureNumbers = new Set<number>();
    for (const voice of presentation.voices) {
      for (const cell of voice.cells) {
        measureNumbers.add(cell.measureNumber);
      }
    }
    return Array.from(measureNumbers).sort((a, b) => a - b);
  }, [presentation]);
  const playingMeasure =
    presentation && playbackSourceRanges
      ? resolvePlaybackMeasure(
          presentation,
          playbackSourceRanges.starts,
          playbackSourceRanges.ends,
        )
    : null;
  const rawLinesAnalysis = useMemo(
    () =>
      analyzeRawAbcLines(abcCode, presentation, activeAnchor, playingMeasure),
    [abcCode, presentation, activeAnchor, playingMeasure],
  );
  const completionOpen = completion !== null;
  const draftCellId = draft?.cellId;
  const draftValue = draft?.value;

  useEffect(() => {
    if (validationState === "invalid") setView("raw");
  }, [validationState]);

  useEffect(() => {
    if (!activeAnchor) {
      selectionOriginRef.current = null;
      return;
    }
    const origin = selectionOriginRef.current;
    if (
      origin === null ||
      origin < activeAnchor.startMeasure ||
      origin > activeAnchor.endMeasure
    ) {
      selectionOriginRef.current = activeAnchor.startMeasure;
    }
  }, [activeAnchor]);

  useEffect(() => {
    if (!draft) return;
    if (draft.baseDocumentId !== documentId) {
      setDraft(null);
      return;
    }
    if (draft.baseRevision !== revision) {
      if (committingRef.current) {
        setDraft((current) =>
          current ? { ...current, baseRevision: revision } : null,
        );
      } else {
        setDraft(null);
      }
    }
  }, [documentId, draft, revision]);

  useEffect(() => {
    if (!draftCellId || draftValue === undefined || !presentation || view !== "measures" || !visible) {
      previewCallbackRef.current?.(null);
      return;
    }
    if (compositionActive) return;
    const timeout = window.setTimeout(() => {
      const result = validateAbcMeasureEdit(
        presentation,
        draftCellId,
        draftValue,
      );
      if (result.ok && !composingRef.current) previewCallbackRef.current?.(result.abc === abcCode ? null : result.abc);
      setDraft((current) =>
        current?.cellId === draftCellId
        ? { ...current, error: result.ok || completionOpen ? null : result.error }
          : current,
      );
    }, 400);
    return () => window.clearTimeout(timeout);
  }, [draftCellId, draftValue, presentation, abcCode, view, visible, documentId, revision, compositionActive, completionOpen]);

  useEffect(() => () => { previewCallbackRef.current?.(null); }, []);
  useEffect(() => { setCompletion(null); }, [draftCellId, documentId, revision, view, visible]);

  useEffect(() => {
    setFocusedMeasure(null);
    focusCallbackRef.current?.(null);
  }, [documentId, view, visible]);
  useEffect(() => () => { focusCallbackRef.current?.(null); }, []);

  useEffect(() => {
    const destinationMeasure = focusedMeasure ?? activeAnchor?.startMeasure;
    if (view !== "measures" || destinationMeasure === undefined) return;
    const body = editorBodyRef.current;
    if (!body) return;
    const frame = window.requestAnimationFrame(() => {
      const target = body.querySelector<HTMLElement>(
        `[data-timeline-measure="${destinationMeasure}"]`,
      );
      if (target) {
        const targetScrollLeft = calculateCenterScrollLeft(body, target);
        horizontalScrollControllerRef.current?.cancel();
        horizontalScrollControllerRef.current = animateHorizontalScrollTo(
          body,
          targetScrollLeft,
          200,
        );
      }
    });
    return () => {
      window.cancelAnimationFrame(frame);
      horizontalScrollControllerRef.current?.cancel();
    };
  }, [focusedMeasure, activeAnchor?.startMeasure, view]);

  useEffect(() => {
    if (view !== "measures" || playingMeasure == null) return;
    const body = editorBodyRef.current;
    if (!body) return;
    const frame = window.requestAnimationFrame(() => {
      const target = body.querySelector<HTMLElement>(
        `[data-timeline-measure="${playingMeasure}"]`,
      );
      if (target) {
        const targetScrollLeft = calculateCenterScrollLeft(body, target);
        horizontalScrollControllerRef.current?.cancel();
        horizontalScrollControllerRef.current = animateHorizontalScrollTo(
          body,
          targetScrollLeft,
          200,
        );
      }
    });
    return () => {
      window.cancelAnimationFrame(frame);
      horizontalScrollControllerRef.current?.cancel();
    };
  }, [playingMeasure, view]);

  useEffect(() => {
    if (view !== "measures") return;
    const body = editorBodyRef.current;
    if (!body) return;
    const updateScrollProgress = () => {
      const maximum = Math.max(0, body.scrollWidth - body.clientWidth);
      setHorizontalScrollProgress(maximum > 0 ? body.scrollLeft / maximum : 0);
    };
    const handleWheel = (event: WheelEvent) => {
      const maximum = Math.max(0, body.scrollWidth - body.clientWidth);
      if (maximum <= 0 || Math.abs(event.deltaY) <= Math.abs(event.deltaX))
        return;
      body.scrollLeft = Math.max(
        0,
        Math.min(maximum, body.scrollLeft + event.deltaY),
      );
      updateScrollProgress();
      event.preventDefault();
    };
    updateScrollProgress();
    body.addEventListener("scroll", updateScrollProgress, { passive: true });
    body.addEventListener("wheel", handleWheel, { passive: false });
    window.addEventListener("resize", updateScrollProgress);
    return () => {
      body.removeEventListener("scroll", updateScrollProgress);
      body.removeEventListener("wheel", handleWheel);
      window.removeEventListener("resize", updateScrollProgress);
    };
  }, [presentation, view]);

  useEffect(() => {
    if (view !== "raw") return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    const syncScroll = () => {
      if (backdropRef.current && textarea) {
        backdropRef.current.scrollTop = textarea.scrollTop;
        backdropRef.current.scrollLeft = textarea.scrollLeft;
      }
    };
    syncScroll();
    window.addEventListener("resize", syncScroll);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(syncScroll);
      observer.observe(textarea);
    }
    return () => {
      window.removeEventListener("resize", syncScroll);
      observer?.disconnect();
    };
  }, [abcCode, view]);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(abcCode);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const statusLabel =
    validationState === "building"
      ? "Rebuilding"
      : validationState === "valid"
        ? `Valid · r${revision}`
        : validationState === "invalid"
          ? "Invalid ABC"
          : "Waiting for source";

  const selectMeasure = (measure: number, shiftKey: boolean, selectRange = false) => {
    const origin =
      shiftKey && selectionOriginRef.current !== null
        ? selectionOriginRef.current
        : measure;
    if (!shiftKey || selectionOriginRef.current === null)
      selectionOriginRef.current = measure;
    const startMeasure = Math.min(origin, measure);
    const endMeasure = Math.max(origin, measure);
    const anchor = {
      startMeasure,
      endMeasure,
      label:
        startMeasure === endMeasure
          ? `m. ${measure}`
          : `mm. ${startMeasure}–${endMeasure}`,
    };
    if (selectRange && onSelectAnchor) onSelectAnchor(anchor);
    else if (onNavigateMeasure) onNavigateMeasure(anchor);
    else onSelectAnchor?.(anchor);
  };

  const beginEdit = (cell: AbcMeasureCell) => {
    if (!cell.editable) return;
    if (draft?.cellId === cell.id) return;
    setDraft({
      cellId: cell.id,
      value: cell.text,
      baseDocumentId: documentId,
      baseRevision: revision,
      error: null,
    });
  };

  const beginHeaderEdit = (header: AbcHeaderLine) => {
    setHeaderDraft({
      range: header.range,
      tag: header.tag,
      value: header.text,
      baseDocumentId: documentId,
      baseRevision: revision,
      error: null,
    });
  };

  const commitHeaderDraft = (): boolean => {
    if (committingRef.current) return true;
    if (!headerDraft || !presentation) return false;
    const currentText = presentation.abc.slice(
      headerDraft.range.start,
      headerDraft.range.end,
    );
    if (headerDraft.value.trim() === currentText.trim() && !headerDraft.error) {
      setHeaderDraft(null);
      return true;
    }
    if (
      headerDraft.baseDocumentId !== documentId ||
      headerDraft.baseRevision !== revision
    ) {
      setHeaderDraft({
        ...headerDraft,
        error: "The source changed. Reopen this header before editing.",
      });
      return false;
    }
    const result = validateAbcHeaderEdit(
      presentation,
      headerDraft.range,
      headerDraft.value,
      headerDraft.tag,
    );
    if (!result.ok) {
      setHeaderDraft({ ...headerDraft, error: result.error });
      return false;
    }
    committingRef.current = true;
    try {
      setHeaderDraft(null);
      onAbcChange(result.abc);
    } finally {
      committingRef.current = false;
    }
    return true;
  };

  const updateDraft = (cell: AbcMeasureCell, value: string) => {
    setDraft({
      cellId: cell.id,
      value,
      baseDocumentId: documentId,
      baseRevision: revision,
      error: null,
    });
  };

  const focusCell = (cellId: string) => {
    window.requestAnimationFrame(() => {
      const group = editorBodyRef.current?.querySelector<HTMLElement>(
        `[data-cell-text="${escapeSelector(cellId)}"]`,
      );
      (group?.querySelector<HTMLElement>("input") || group)?.focus();
    });
  };

  const commitDraft = (refocus = false, preserveSelection = false): AbcPresentation | null => {
    if (committingRef.current || !draft || !presentation) return null;
    const target = findCell(cells, draft.cellId);
    if (!target) {
      setDraft(null);
      return null;
    }
    if (draft.baseDocumentId !== documentId || draft.baseRevision !== revision) {
      setDraft({ ...draft, error: "The source changed. Reopen this measure before editing." });
      return null;
    }
    if (draft.value === target.text && !draft.error) {
      setDraft(null);
      if (refocus) focusCell(draft.cellId);
      return presentation;
    }
    const result = validateAbcMeasureEdit(presentation, draft.cellId, draft.value);
    if (!result.ok) {
      setDraft({ ...draft, error: result.error });
      return null;
    }
    committingRef.current = true;
    try {
      setDraft(null);
      if (preserveSelection) onAbcChange(result.abc, { preserveSelection: true });
      else onAbcChange(result.abc);
      if (refocus) focusCell(draft.cellId);
    } finally {
      committingRef.current = false;
    }
    return result.presentation;
  };

  const restoreDraftSelection = (start: number, end = start) => {
    draftSelectionRef.current = { start, end };
    window.requestAnimationFrame(() => {
      const input = measureInputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(start, end);
    });
  };

  // Open the destination only after a committed source has reached this editor.
  // Its ranges and revision may have changed when the previous input was saved.
  useEffect(() => {
    if (pendingNavigation && pendingNavigation.documentId !== documentId) {
      setPendingNavigation(null);
      return;
    }
    if (!pendingNavigation || abcCode !== pendingNavigation.source || !presentation) return;
    const target = findCell(cells, pendingNavigation.cellId);
    setPendingNavigation(null);
    if (!target) return;
    if (target.editable) {
      setDraft({ cellId: target.id, value: target.text, baseDocumentId: documentId, baseRevision: revision, error: null });
      restoreDraftSelection(Math.min(pendingNavigation.caret, target.text.length));
    } else {
      focusCell(target.id);
    }
  }, [pendingNavigation, abcCode, presentation, cells, documentId, revision]);

  const handleMeasureKeyDown = (event: React.KeyboardEvent, cell: AbcMeasureCell) => {
    if (composingRef.current || event.nativeEvent.isComposing || event.altKey) return;
    const editing = draft?.cellId === cell.id;
    if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const committed = editing ? commitDraft(true) : presentation;
      if (committed) onPreviewMeasure?.(cell.measureNumber, committed.abc);
      return;
    }
    const acrossVoices = (event.key === "ArrowUp" || event.key === "ArrowDown")
      && !event.shiftKey && !event.ctrlKey && !event.metaKey;
    const acrossMeasures = (event.key === "ArrowLeft" || event.key === "ArrowRight") && event.shiftKey;
    if (!acrossVoices && !acrossMeasures) return;
    event.preventDefault();
    event.stopPropagation();
    if (!presentation) return;
    const direction = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
    let target: AbcMeasureCell | undefined;
    if (acrossVoices) {
      const voices = presentation.voices.filter((voice) => voice.cells.some((entry) => entry.measureNumber === cell.measureNumber));
      const index = voices.findIndex((voice) => voice.id === cell.voiceId);
      target = voices[index + direction]?.cells.find((entry) => entry.measureNumber === cell.measureNumber);
    } else {
      const voiceCells = presentation.voices.find((voice) => voice.id === cell.voiceId)?.cells || [];
      const index = voiceCells.findIndex((entry) => entry.id === cell.id);
      target = voiceCells[index + direction];
    }
    if (!target) return;
    const caret = editing ? measureInputRef.current?.selectionStart ?? 0 : 0;
    const committed = editing ? commitDraft(false, true) : presentation;
    if (!committed) return;
    // Ctrl/Cmd+Shift extends from the existing origin; a plain jump resets it.
    const extend = acrossMeasures && (event.ctrlKey || event.metaKey);
    if (extend && selectionOriginRef.current === null) selectionOriginRef.current = cell.measureNumber;
    selectMeasure(target.measureNumber, extend, extend);
    setPendingNavigation({ cellId: target.id, source: committed.abc, caret, documentId });
  };

  const applyToolDraft = (nextValue: string, selectionStart: number, selectionEnd = selectionStart) => {
    if (!draft || !presentation) return;
    if (draft.baseDocumentId !== documentId || draft.baseRevision !== revision) {
      setDraft({ ...draft, error: "The source changed. Reopen this measure before editing." });
      return;
    }
    const result = validateAbcMeasureEdit(presentation, draft.cellId, nextValue);
    if (!result.ok) {
      setDraft({ ...draft, error: result.error });
      return;
    }
    const normalized = result.presentation.voices.flatMap(({ cells: voiceCells }) => voiceCells)
      .find(({ id }) => id === draft.cellId);
    if (!normalized) {
      setDraft({ ...draft, error: "The edited measure is no longer available." });
      return;
    }
    const boundedStart = Math.min(selectionStart, normalized.text.length);
    const boundedEnd = Math.min(selectionEnd, normalized.text.length);
    setDraft({ ...draft, value: normalized.text, error: null });
    restoreDraftSelection(boundedStart, boundedEnd);
  };

  const insertToolSource = (source: string, selectInsertedPitch = false) => {
    if (!draft) return;
    const { start, end } = draftSelectionRef.current;
    const next = `${draft.value.slice(0, start)}${source}${draft.value.slice(end)}`;
    const nextStart = selectInsertedPitch ? start : start + source.length;
    const nextEnd = selectInsertedPitch ? start + 1 : nextStart;
    applyToolDraft(next, nextStart, nextEnd);
  };

  const insertInlineKey = () => {
    const validation = validateKeySignature(keyDraft);
    if (!validation.valid || !validation.value) {
      if (draft) setDraft({ ...draft, error: validation.error || "Key signature is invalid." });
      return;
    }
    insertToolSource(`[K:${validation.value}]`);
  };

  const transposeFromToolbelt = (semitones: number) => {
    if (!presentation) return;
    if (draft && draftSelectionRef.current.start !== draftSelectionRef.current.end) {
      const { start, end } = draftSelectionRef.current;
      const selected = draft.value.slice(start, end);
      if (/\||\r|\n/.test(selected) || !/[A-Ga-gzZ]/.test(selected)) {
        setDraft({ ...draft, error: "Select complete ABC notes without a barline to transpose." });
        return;
      }
      try {
        const transposed = transposeAbcMeasureText(presentation, draft.cellId, selected, semitones);
        applyToolDraft(`${draft.value.slice(0, start)}${transposed}${draft.value.slice(end)}`, start, start + transposed.length);
      } catch (error) {
        setDraft({ ...draft, error: error instanceof Error ? error.message : "Could not transpose the selection." });
      }
      return;
    }
    if (!activeAnchor) {
      setMeasureToolErrors(["Select a measure range or text selection to transpose."]);
      return;
    }
    try {
      const edits = cells
        .filter((cell) => cell.editable && cell.measureNumber >= activeAnchor.startMeasure && cell.measureNumber <= activeAnchor.endMeasure)
        .map((cell) => ({
          cellId: cell.id,
          replacement: transposeAbcMeasureText(presentation, cell.id, cell.text, semitones),
        }));
      const result = applyAbcMeasureEdits(presentation, edits);
      if (!result.ok) {
        setMeasureToolErrors([result.error]);
        return;
      }
      committingRef.current = true;
      setDraft(null);
      onAbcChange(result.abc, { preserveSelection: true });
      committingRef.current = false;
      setMeasureToolErrors([]);
    } catch (error) {
      setMeasureToolErrors([error instanceof Error ? error.message : "Could not transpose the selected measures."]);
    }
  };

  const defaultNoteLength = fractionFromText(
    presentation?.headers.find(({ tag }) => tag === "L")?.value,
    defaultAbcNoteLength(presentation?.headers.find(({ tag }) => tag === "M")?.value),
  );
  const errorMessage = draft?.error
    || headerDraft?.error
    || measureToolErrors[0]
    || (validationState === "invalid" ? validationMessage : null);

  const headerFields = presentation && (
    <div className="abc-header-source" aria-label="ABC header fields">
      {presentation.headers.map((header) => {
        const isEditingHeader = headerDraft?.range.start === header.range.start;
        const fieldDescription = header.label
          ? `${header.label}: ${header.value}`
          : header.text;
        const fieldWidth = Math.min(
          42,
          Math.max(12, Math.max(header.text.length, fieldDescription.length) + 2),
        );
        return (
          <div
            className={`abc-header-line${isEditingHeader ? " is-editing" : ""}`}
            key={header.range.start}
            style={{ "--abc-header-field-width": `${fieldWidth}ch` } as React.CSSProperties}
          >
            {isEditingHeader ? (
              <input
                type="text"
                className="abc-header-edit-input"
                aria-label={`Edit header ${header.tag}`}
                value={headerDraft.value}
                autoFocus
                onChange={(event) =>
                  setHeaderDraft({ ...headerDraft, value: event.target.value, error: null })
                }
                onCompositionStart={() => { composingRef.current = true; }}
                onCompositionEnd={() => { composingRef.current = false; }}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) commitHeaderDraft();
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setHeaderDraft(null);
                  } else if (event.key === "Enter" && !composingRef.current) {
                    event.preventDefault();
                    commitHeaderDraft();
                  }
                }}
              />
            ) : (
              <button
                type="button"
                className="abc-header-line-button"
                aria-label={`Edit ${header.label || header.tag}: ${header.text}`}
                onClick={() => beginHeaderEdit(header)}
              >
                <code>{header.text}</code>
                {header.label && <span>{header.label}: {header.value}</span>}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );

  const scrollTimeline = (progress: number) => {
    const body = editorBodyRef.current;
    if (!body) return;
    const maximum = Math.max(0, body.scrollWidth - body.clientWidth);
    body.scrollLeft = maximum * progress;
    setHorizontalScrollProgress(progress);
  };

  const updateCompletions = (input: HTMLInputElement, cellId: string, explicit = false) => {
    if (composingRef.current || input.selectionStart !== input.selectionEnd) {
      setCompletion(null);
      return;
    }
    const result = getAbcCompletions(input.value, input.selectionStart ?? input.value.length,
      presentation?.voices.map((voice) => voice.id), explicit);
    if (!result) { setCompletion(null); return; }
    const measure = input.closest<HTMLElement>(".abc-timeline-measure");
    const rect = (measure ?? input).getBoundingClientRect();
    const gap = 6;
    const roomAbove = rect.top - gap - 8;
    const roomBelow = window.innerHeight - rect.bottom - gap - 8;
    const above = roomAbove >= 96 || roomAbove >= roomBelow;
    setCompletion({ result, index: 0, value: input.value, cellId, caret: input.selectionStart ?? input.value.length,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 328)),
      // Anchor the bottom edge using CSS, rather than estimating menu height.
      top: above ? rect.top - gap : rect.bottom + gap,
      above,
      maxHeight: Math.max(48, Math.min(320, above ? roomAbove : roomBelow)),
    });
  };

  const acceptCompletion = (index: number) => {
    if (!completion || !draft || completion.cellId !== draft.cellId || completion.value !== draft.value) return;
    const item = completion.result.items[index];
    if (!item) return;
    const value = draft.value.slice(0, completion.result.from) + item.insert + draft.value.slice(completion.result.to);
    // Keep incomplete ABC local; validation and visual preview happen after idle.
    setDraft({ ...draft, value, error: null });
    setCompletion(null);
    restoreDraftSelection(completion.result.from + item.insert.length);
  };

  const renderTimelineCell = (
    cell: AbcMeasureCell,
    colorIndex: number,
    voiceLabel: string,
    onsets: readonly number[],
    sourceColumns: readonly string[],
  ) => {
    const editing = draft?.cellId === cell.id;
    const ghostText = editing
      ? `${draft.value.length >= cell.text.length ? draft.value : cell.text} `
      : "";
    return (
      <div
        className={`abc-timeline-voice${playingMeasure === cell.measureNumber ? " is-playing" : ""}${editing && draft.error ? " is-invalid" : ""}${editing ? " is-editing" : ""}`}
        data-voice={cell.voiceId}
        data-measure={cell.measureNumber}
        data-color={colorIndex % 6}
        key={cell.id}
      >
        <span className="abc-timeline-voice-label">{voiceLabel}</span>
        <div
          className={`abc-source-container${editing ? " is-editing" : ""}`}
          data-cell-text={cell.id}
          onFocus={() => {
            setFocusedMeasure(cell.measureNumber);
            onFocusMeasure?.(cell.measureNumber);
          }}
          onClick={(event) => {
            selectMeasure(cell.measureNumber, event.shiftKey);
            if (!editing && cell.editable) beginEdit(cell);
          }}
          title={MEASURE_SHORTCUTS}
          tabIndex={!editing ? 0 : undefined}
          role={!editing && cell.editable ? "button" : undefined}
          aria-label={
            !editing && cell.editable
              ? `Edit ${cell.voiceId}, measure ${cell.measureNumber}`
              : undefined
          }
          onKeyDown={(event) => {
            if (editing) return; // The input handles its own keys without bubbling twice.
            handleMeasureKeyDown(event, cell);
            if (!event.defaultPrevented && cell.editable && event.key === " ") {
              event.preventDefault();
              selectMeasure(cell.measureNumber, false);
              beginEdit(cell);
            }
          }}
        >
          <div className="abc-source-beats" aria-hidden={editing || undefined}>
            {sourceColumns.map((value, index) => (
              <span
                key={onsets[index]}
                className="abc-source-beat-display"
                data-onset={onsets[index]}
              >
                {value.trim()}
              </span>
            ))}
            <span className="abc-source-barline">
              {cell.closingBarRange
                ? cell.text.slice(cell.closingBarRange.start - cell.range.start).trim()
                : ""}
            </span>
          </div>
          {editing && (
            <div className="abc-measure-edit-wrapper" role="combobox" aria-label="ABC suggestions"
              aria-expanded={Boolean(completion && completion.cellId === cell.id)}
              aria-haspopup="listbox" aria-controls={completion ? completionId : undefined}>
              <span className="abc-measure-edit-ghost" aria-hidden="true">
                {ghostText || "\u00A0"}
              </span>
              <input
                ref={measureInputRef}
                type="text"
                className="abc-measure-edit-input"
                aria-label={`Edit ${cell.voiceId}, measure ${cell.measureNumber}`}
                value={draft.value}
                autoFocus
                size={Math.max(draft.value.length, cell.text.length, 1)}
                readOnly={!cell.editable}
                aria-autocomplete="list"
                aria-controls={completion ? completionId : undefined}
                aria-activedescendant={completion ? `${completionId}-${completion.index}` : undefined}
                onChange={(event) => {
                  updateDraft(cell, event.target.value);
                  updateCompletions(event.currentTarget, cell.id);
                }}
                onSelect={(event) => {
                  if (completion && (event.currentTarget.selectionStart !== completion.caret
                    || event.currentTarget.selectionStart !== event.currentTarget.selectionEnd)) setCompletion(null);
                  draftSelectionRef.current = {
                    start: event.currentTarget.selectionStart || 0,
                    end: event.currentTarget.selectionEnd || 0,
                  };
                }}
                onCompositionStart={() => {
                  composingRef.current = true;
                  setCompositionActive(true);
                  setCompletion(null);
                }}
                onCompositionEnd={(event) => {
                  composingRef.current = false;
                  setCompositionActive(false);
                  updateCompletions(event.currentTarget, cell.id);
                }}
                onBlur={(event) => {
                  if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.abc-editing-help')) return;
                  if (!event.currentTarget.contains(event.relatedTarget)) {
                    setCompletion(null);
                    commitDraft();
                  }
                }}
                onKeyDown={(event) => {
                  if (composingRef.current || event.nativeEvent.isComposing) return;
                  if ((event.ctrlKey || event.metaKey) && (event.code === "Space" || event.key === " ")) {
                    event.preventDefault();
                    event.stopPropagation();
                    updateCompletions(event.currentTarget, cell.id, true);
                    return;
                  }
                  if (completion && completion.cellId === cell.id) {
                    if (event.key === "Escape" || (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey) ||
                      (!event.shiftKey && !event.ctrlKey && !event.metaKey && (event.key === "ArrowUp" || event.key === "ArrowDown"))) {
                      event.preventDefault();
                      event.stopPropagation();
                      if (event.key === "Escape") setCompletion(null);
                      else if (event.key === "Tab") acceptCompletion(completion.index);
                      else setCompletion({ ...completion, index: (completion.index + (event.key === "ArrowDown" ? 1 : -1) + completion.result.items.length) % completion.result.items.length });
                      return;
                    }
                    setCompletion(null);
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setDraft(null);
                    focusCell(cell.id);
                  } else {
                    handleMeasureKeyDown(event, cell);
                  }
                }}
              />
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <section
      ref={editorCardRef}
      className={`abc-editor-card glass-panel ${visible ? "" : "is-collapsed"}`}
      aria-label="ABC editor pane"
      onBlur={(event) => {
        if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.abc-editing-help')) return;
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocusedMeasure(null);
          onFocusMeasure?.(null);
        }
      }}
    >
      {visible && view === "measures" && <AbcEditingHelp key={documentId} editorRef={editorCardRef} />}
      {completion && draft?.cellId === completion.cellId && createPortal(
        <div className="abc-completion-popup" style={{
          left: completion.left,
          top: completion.top,
          transform: completion.above ? "translateY(-100%)" : undefined,
          maxHeight: completion.maxHeight,
        }}
          onMouseDown={(event) => event.preventDefault()}>
          <div className="abc-completion-hint">Tab to insert · Esc to dismiss</div>
          <div id={completionId} role="listbox" aria-label="ABC completions">
            {completion.result.items.map((item, index) => (
              <div key={item.insert} id={`${completionId}-${index}`} role="option"
                aria-selected={index === completion.index} className="abc-completion-option"
                onMouseEnter={() => setCompletion({ ...completion, index })}
                onClick={() => acceptCompletion(index)}>
                <span><strong>{item.label}</strong><code>{item.insert}</code></span>
                <small>{item.detail}</small>
              </div>
            ))}
          </div>
        </div>, document.body,
      )}
      <div className="abc-editor-chrome">
        <div className="editor-header">
          <div
            className="abc-editor-tabs"
            role="tablist"
            aria-label="ABC editor view"
          >
            <button
              type="button"
              role="tab"
              aria-selected={view === "measures"}
              disabled={!presentation || validationState === "invalid"}
              onClick={() => setView("measures")}
            >
              Measure Source
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "raw"}
              onClick={() => setView("raw")}
            >
              Raw Source
            </button>
          </div>
          <div className="editor-actions">
            {draft && draft.value !== findCell(cells, draft.cellId)?.text && <span className="editor-draft-status">Draft · Enter to save & play</span>}
            <span className={`editor-status-pill ${validationState}`}>
              {validationState === "building" && (
                <LoaderCircle size={13} className="spin" />
              )}
              {validationState === "valid" && <Check size={13} />}
              {validationState === "invalid" && <AlertTriangle size={13} />}
              {statusLabel}
            </span>
            <button
              className="btn btn-sm btn-ghost editor-copy-btn"
              onClick={handleCopy}
              title="Copy ABC notation to clipboard"
              type="button"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>{copied ? "Copied" : "Copy"}</span>
            </button>
          </div>
        </div>
      </div>

      {visible && view === "measures" && presentation && (
        <section
          className={`abc-toolbelt${toolbeltOpen ? " is-open" : ""}`}
          aria-label="Measure Source tool belt"
          style={toolbeltOpen ? { height: `${toolbeltHeight}px` } : undefined}
        >
          <button
            type="button"
            className="abc-toolbelt-toggle"
            aria-expanded={toolbeltOpen}
            aria-controls="abc-measure-toolbelt-sections"
            onClick={() => setToolbeltOpen((open) => !open)}
          >
            Tool belt
          </button>
          {toolbeltOpen && (
            <div className="abc-toolbelt-sections" id="abc-measure-toolbelt-sections">
              <section className="abc-toolbelt-section">
                <button type="button" className="abc-toolbelt-section-toggle" aria-expanded={basicToolsOpen} onClick={() => setBasicToolsOpen((open) => !open)}>Basics</button>
                {basicToolsOpen && (
                  <div className="abc-toolbelt-actions" role="group" aria-label="Basic ABC notation">
                    {([
                      ["Quarter", "♩", [1, 4]],
                      ["Eighth", "♪", [1, 8]],
                      ["16th", "♫", [1, 16]],
                      ["32nd", "♬", [1, 32]],
                    ] as const).map(([label, icon, duration]) => {
                      const source = noteToken(defaultNoteLength, duration);
                      return <button key={label} type="button" aria-label={`${label} note`} title={source} disabled={!draft} onMouseDown={(event) => event.preventDefault()} onClick={() => insertToolSource(source, true)}><span aria-hidden="true" className="abc-toolbelt-note-icon">{icon}</span></button>;
                    })}
                    {["^", "_", "="].map((source) => <button key={source} type="button" title={source} disabled={!draft} onMouseDown={(event) => event.preventDefault()} onClick={() => insertToolSource(source)}>{source}</button>)}
                    <button type="button" title="(3C C C" disabled={!draft} onMouseDown={(event) => event.preventDefault()} onClick={() => insertToolSource("(3C C C")}>Triplet</button>
                    <label className="abc-toolbelt-key">Key <input aria-label="Inline key" value={keyDraft} onChange={(event) => setKeyDraft(event.target.value)} /></label>
                    <button type="button" title={`[K:${keyDraft.trim()}]`} disabled={!draft} onMouseDown={(event) => event.preventDefault()} onClick={insertInlineKey}>Insert key</button>
                  </div>
                )}
              </section>
              <section className="abc-toolbelt-section abc-toolbelt-sheet-info">
                <button type="button" className="abc-toolbelt-section-toggle" aria-expanded={sheetInfoOpen} onClick={() => setSheetInfoOpen((open) => !open)}>Sheet info</button>
                {sheetInfoOpen && headerFields}
              </section>
              <section className="abc-toolbelt-section">
                <button type="button" className="abc-toolbelt-section-toggle" aria-expanded={transposeToolsOpen} onClick={() => setTransposeToolsOpen((open) => !open)}>Transpose</button>
                {transposeToolsOpen && (
                  <div className="abc-toolbelt-actions" role="group" aria-label="Transpose ABC source">
                    <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => transposeFromToolbelt(-1)}>−1 semitone</button>
                    <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => transposeFromToolbelt(1)}>+1 semitone</button>
                    <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => transposeFromToolbelt(-12)}>−1 octave</button>
                    <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => transposeFromToolbelt(12)}>+1 octave</button>
                  </div>
                )}
              </section>
              {onMeasureMutation && (
                <section className="abc-toolbelt-section">
                  <button type="button" className="abc-toolbelt-section-toggle" aria-expanded={structureToolsOpen} onClick={() => setStructureToolsOpen((open) => !open)}>Measure structure</button>
                  {structureToolsOpen && (activeAnchor ? (
                    <MeasureDraftingToolbar span={activeAnchor} onMutate={onMeasureMutation} onError={setMeasureToolErrors} />
                  ) : (
                    <div className="measure-drafting-toolbar abc-toolbelt-actions is-unavailable" role="group" aria-label="Measure structure unavailable" aria-disabled="true">
                      <span className="measure-drafting-toolbar-label">Select a measure</span>
                      <button type="button" disabled>Add before</button>
                      <button type="button" disabled>Add after</button>
                      <button type="button" className="danger" disabled>Delete</button>
                    </div>
                  ))}
                </section>
              )}
            </div>
          )}
          {toolbeltOpen && (
            <div
              className="abc-toolbelt-resize-handle"
              role="separator"
              tabIndex={0}
              aria-orientation="horizontal"
              aria-label="Resize tool belt"
              aria-valuenow={toolbeltHeight}
              aria-valuemin={MIN_TOOLBELT_HEIGHT}
              aria-valuemax={MAX_TOOLBELT_HEIGHT}
              title="Drag or use arrow keys to resize tool belt, double-click or Enter to reset"
              onPointerDown={beginToolbeltResize}
              onDoubleClick={handleToolbeltReset}
              onKeyDown={handleToolbeltKeyDown}
            />
          )}
        </section>
      )}

      {visible && (
        <div
          className={`editor-body${view === "raw" ? " is-raw-view" : " is-measure-view"}`}
          ref={editorBodyRef}
          onScroll={() => setCompletion(null)}
        >
          {view === "raw" ? (
            <div className="abc-raw-editor">
              <div
                className="abc-raw-backdrop"
                ref={backdropRef}
                aria-hidden="true"
              >
                {rawLinesAnalysis.map((line) => (
                  <div
                    key={line.lineNumber}
                    className={`abc-raw-line-row${line.voice ? " has-voice" : ""}${line.isSelected ? " is-selected" : ""}${line.isPlaying ? " is-playing" : ""}`}
                    data-voice={line.voice?.id}
                    data-color={
                      line.voice ? line.voice.colorIndex % 6 : undefined
                    }
                    data-measure={line.measureNumbers.join(",")}
                  >
                    <span className="abc-raw-line-number">
                      {line.lineNumber}
                    </span>
                    <span className="abc-raw-ghost-text">
                      {line.segments.length > 0 &&
                      line.segments.some((seg) => seg.text.length > 0)
                        ? line.segments.map((seg, sIdx) => (
                          <span
                            key={sIdx}
                              className={`abc-raw-segment${seg.measureNumber ? " abc-raw-measure-seg" : ""}${seg.isSelected ? " is-selected" : ""}${seg.isPlaying ? " is-playing" : ""}`}
                            data-measure={seg.measureNumber}
                          >
                            {seg.text}
                          </span>
                        ))
                        : "\u00A0"}
                    </span>
                    {line.explanation && (
                      <span
                        className="abc-raw-explanation"
                        title={line.explanation}
                      >
                        {line.explanation}
                      </span>
                    )}
                  </div>
                ))}
              </div>
              <textarea
                ref={textareaRef}
                className="abc-textarea"
                value={abcCode}
                onChange={(event) => onAbcChange(event.target.value)}
                onScroll={handleTextareaScroll}
                placeholder="Parsed ABC code will appear here. Edit code directly to rebuild score output."
                rows={Math.max(rawLinesAnalysis.length, 16)}
                spellCheck={false}
              />
            </div>
          ) : !presentation ? (
            <div className="abc-formatting-status" role="status">
              {presentationResult.error}
            </div>
          ) : (
            <>
              <div className="abc-measure-view">
                {presentation.warnings.map((warning) => (
                  <div className="abc-raw-warning" key={warning}>
                    {warning}
                  </div>
                ))}
                <div
                  ref={measureTimelineRef}
                  className="abc-measure-timeline"
                  aria-label="ABC measures by voice"
                >
                {expectedMeasureDomain.map((measure) => {
                    const measureCells = presentation.voices.flatMap(
                      (voice) => {
                        const cell = findCell(
                          voice.cells,
                          `${voice.id}:${measure}`,
                        );
                    return cell ? [{ cell, voice }] : [];
                      },
                    );
                    const selected = Boolean(
                      activeAnchor &&
                      measure >= activeAnchor.startMeasure &&
                      measure <= activeAnchor.endMeasure,
                    );
                    const { onsets, sources } = alignMeasureSources(measureCells.map(({ cell }) => cell));
                  return (
                    <section
                        className={`abc-timeline-measure${focusedMeasure === measure ? " is-edit-focused" : ""}${selected ? " is-selected" : ""}${playingMeasure === measure ? " is-playing" : ""}`}
                      data-timeline-measure={measure}
                      key={measure}
                    >
                      <button
                        type="button"
                        className="abc-timeline-measure-number"
                        tabIndex={-1}
                        aria-label={`Select measure ${measure}`}
                        aria-pressed={selected}
                          onClick={(event) =>
                            selectMeasure(measure, event.shiftKey)
                          }
                      >
                        Measure {measure}
                      </button>
                      <div className="abc-timeline-voice-stack"
                        style={{ gridTemplateColumns: `4.5rem repeat(${onsets.length}, max-content) minmax(max-content, 1fr)` }}>
                          {measureCells.map(({ cell, voice }) =>
                            renderTimelineCell(
                              cell,
                              voice.colorIndex,
                              voice.label,
                              onsets,
                              sources.get(cell.id)!,
                            ),
                          )}
                      </div>
                    </section>
                  );
                })}
              </div>
            </div>
            </>
          )}
        </div>
      )}
      {visible && view === "measures" && presentation && (
        <div className="abc-horizontal-scrollbar">
          <input
            type="range"
            aria-label="Scroll ABC source horizontally"
            min="0"
            max="1000"
            value={Math.round(horizontalScrollProgress * 1000)}
            onChange={(event) => scrollTimeline(Number(event.target.value) / 1000)}
          />
        </div>
      )}
      {errorMessage && (
        <div className="abc-editor-error-toast" role="alert">
          {errorMessage}
        </div>
      )}
    </section>
  );
};
