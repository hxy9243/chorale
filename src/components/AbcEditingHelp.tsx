import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ABC_MEASURE_SHORTCUTS } from '../music/abcEditorShortcuts';

export const ABC_EDITING_HELP_HIDDEN_KEY = 'chorale.workspace.hideAbcEditingHelp';

export function AbcEditingHelp({ editorRef }: { editorRef: RefObject<HTMLElement | null> }) {
  const id = useId();
  const popupRef = useRef<HTMLDivElement>(null);
  const focusedCellRef = useRef<HTMLElement | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const [hidden, setHidden] = useState(() => {
    try { return window.localStorage.getItem(ABC_EDITING_HELP_HIDDEN_KEY) === 'true'; }
    catch { return false; }
  });

  useEffect(() => {
    if (hidden) return;
    let tabFocus = false;
    const onKeyDown = (event: KeyboardEvent) => {
      tabFocus = event.key === 'Tab';
      if (event.key === 'F1' && popupRef.current) {
        event.preventDefault();
        popupRef.current.querySelector<HTMLButtonElement>('button')?.focus();
      }
      if (event.key === 'Escape') {
        if (popupRef.current?.contains(document.activeElement)) {
          const cell = focusedCellRef.current;
          (cell?.querySelector<HTMLInputElement>('input') ?? cell)?.focus({ preventScroll: true });
        }
        setAnchor(null);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      tabFocus = false;
      if (!popupRef.current?.contains(event.target as Node)) setAnchor(null);
    };
    const onFocus = (event: FocusEvent) => {
      const fromTab = tabFocus;
      tabFocus = false;
      const target = event.target;
      if (!(target instanceof HTMLElement) || popupRef.current?.contains(target)) return;
      const cell = target.closest<HTMLElement>('[data-cell-text]');
      if (!cell || !editorRef.current?.contains(cell)) {
        setAnchor(null);
      } else if (fromTab) {
        setAnchor(cell);
      } else {
        // Keep help while the same cell switches from display to text input.
        setAnchor((current) => current === cell ? current : null);
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('focusin', onFocus);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('focusin', onFocus);
    };
  }, [editorRef, hidden]);

  useLayoutEffect(() => {
    if (!anchor) return;
    focusedCellRef.current = anchor;
    const measure = anchor.closest<HTMLElement>('[data-timeline-measure]') ?? anchor;
    const updatePosition = () => {
      const popup = popupRef.current;
      if (!popup || !anchor.isConnected) { setAnchor(null); return; }
      const bounds = measure.getBoundingClientRect();
      const { width, height } = popup.getBoundingClientRect();
      const preferredTop = bounds.top >= height + 16 ? bounds.top - height - 8 : bounds.bottom + 8;
      setPosition({
        left: Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(preferredTop, window.innerHeight - height - 8)),
      });
    };
    const previousDescription = anchor.getAttribute('aria-describedby');
    anchor.setAttribute('aria-describedby', [previousDescription, id].filter(Boolean).join(' '));
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePosition);
    observer?.observe(measure);
    if (popupRef.current) observer?.observe(popupRef.current);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      observer?.disconnect();
      focusedCellRef.current = null;
      if (previousDescription === null) anchor.removeAttribute('aria-describedby');
      else anchor.setAttribute('aria-describedby', previousDescription);
    };
  }, [anchor, id]);

  const dismiss = (remember: boolean) => {
    if (remember) {
      try { window.localStorage.setItem(ABC_EDITING_HELP_HIDDEN_KEY, 'true'); } catch { /* Keep the choice for this session. */ }
      setHidden(true);
    }
    const target = anchor?.querySelector<HTMLInputElement>('input') ?? anchor;
    setAnchor(null);
    target?.focus({ preventScroll: true });
  };

  if (!anchor || hidden) return null;
  const measureNumber = anchor.closest<HTMLElement>('[data-timeline-measure]')?.dataset.timelineMeasure;
  return createPortal(
    <div ref={popupRef} id={id} className="abc-editing-help" role="dialog" aria-label="ABC editing help"
      style={{ left: position?.left ?? 8, top: position?.top ?? 8, visibility: position ? undefined : 'hidden' }}
      onMouseDown={(event) => event.preventDefault()}>
      <strong>Editing measure {measureNumber}</strong>
      <dl>
        {[['Tab / Shift+Tab', 'next / previous cell'], ...ABC_MEASURE_SHORTCUTS, ['Esc', 'cancel editing'], ['F1', 'help options']].map(([keys, action]) => (
          <div key={keys}><dt><kbd>{keys}</kbd></dt><dd>{action}</dd></div>
        ))}
      </dl>
      <footer>
        <button type="button" onClick={() => dismiss(true)}>Don't display next time</button>
        <button type="button" onClick={() => dismiss(false)}>Got it</button>
      </footer>
    </div>, document.body,
  );
}
