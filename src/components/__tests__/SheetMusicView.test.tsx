import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SheetMusicView } from '../SheetMusicView';
import abcjs from 'abcjs';

vi.mock('abcjs', () => ({
  default: {
    parseOnly: vi.fn().mockReturnValue([{
      lines: [{ staff: [{ voices: [[
        { el_type: 'note', duration: 0.25, startChar: 30, endChar: 31, pitches: [{ pitch: 0 }] },
        { el_type: 'note', duration: 0.25, startChar: 32, endChar: 33, pitches: [{ pitch: 2 }] },
        { el_type: 'note', duration: 0.25, startChar: 34, endChar: 35, pitches: [{ pitch: 4 }] },
        { el_type: 'note', duration: 0.25, startChar: 36, endChar: 37, pitches: [{ pitch: 5 }] },
        { el_type: 'bar', startChar: 38, endChar: 39 },
      ]] }] }],
      getMeter: () => ({ value: [{ num: '4', den: '4' }] }),
      getKeySignature: () => ({ root: 'C' }),
    }]),
    renderAbc: vi.fn().mockImplementation((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = '<svg data-testid="mock-svg-paper"><path class="abcjs-note" /></svg>';
      }
      return [{ getBpm: () => 120 }] as any;
    }),
  },
}));

describe('SheetMusicView Component', () => {
  const sampleAbc = 'X:1\nT:Test Melody\nM:4/4\nL:1/4\nK:C\nC D E F |';
  const sceneRangeNote = {
    id: 'scene-range-note', kind: 'explanation' as const,
    span: { startMeasure: 1, endMeasure: 1 },
    label: 'Opening phrase', body: 'The phrase begins here.', source: 'user' as const,
    createdAt: '2026-10-26T00:00:00.000Z', updatedAt: '2026-10-26T00:00:00.000Z',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(abcjs.renderAbc).mockImplementation((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = '<svg data-testid="mock-svg-paper"><path class="abcjs-note" /></svg>';
      }
      return [{ getBpm: () => 120 }] as any;
    });
  });

  it('renders section title and sheet music SVG container', () => {
    render(<SheetMusicView abcCode={sampleAbc} />);

    expect(screen.getByText('Interactive Sheet Music')).toBeDefined();
    expect(screen.getByTestId('mock-svg-paper')).toBeDefined();
    expect(abcjs.renderAbc).toHaveBeenCalled();
  });
  it('shows a saved range note once when automatic analysis repeats it', () => {
    render(<SheetMusicView abcCode={sampleAbc} annotations={[sceneRangeNote]} automaticAnalysis={{
      modelName: 'Fixture', providerName: 'Fixture', findings: [{ lens: 'cadences',
        annotation: { ...sceneRangeNote, id: 'auto-copy', source: 'assistant' },
        evidence: [{ measure: 1, offset: { numerator: 0, denominator: 1 }, voiceId: 'voice-1' }],
      }],
    }} />);
    expect(document.querySelectorAll('[data-annotation-id="scene-range-note"]').length).toBeGreaterThan(0);
    expect(document.querySelector('[data-annotation-id="auto-copy"]')).toBeNull();
    expect(screen.getAllByText('Opening phrase')).toHaveLength(1);
  });

  function contextTarget(measure: number) {
    const target = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    target.classList.add('abcjs-measure-hit-area');
    target.dataset.measure = String(measure);
    screen.getByTestId('mock-svg-paper').append(target);
    return target;
  }

  it('preserves the entire selection on right-click inside it and forwards both chat destinations', () => {
    const anchor = { startMeasure: 2, endMeasure: 4, voiceId: 'S', abcOffset: 40, playbackSeconds: 2 };
    const onSelectAnchor = vi.fn();
    const onPlaySelection = vi.fn();
    const onEditSelection = vi.fn();
    const onAskSelection = vi.fn();
    render(<SheetMusicView abcCode={sampleAbc} activeAnchor={anchor} onSelectAnchor={onSelectAnchor}
      onPlaySelection={onPlaySelection} onEditSelection={onEditSelection} onAskSelection={onAskSelection} />);
    const target = contextTarget(3);
    for (const [name, callback, args] of [
      ['Play selection', onPlaySelection, [anchor, false]],
      ['Loop selection', onPlaySelection, [anchor, true]],
      ['Edit in ABC', onEditSelection, [anchor]],
      ['Ask about selection…', onAskSelection, [anchor, false]],
      ['Ask about selection in new chat…', onAskSelection, [anchor, true]],
    ] as const) {
      fireEvent.mouseDown(target, { button: 2 });
      fireEvent.mouseUp(target, { button: 2 });
      fireEvent.contextMenu(target, { clientX: 300, clientY: 200 });
      expect(screen.getByRole('menu').textContent).toContain('m. 2–4');
      fireEvent.click(screen.getByRole('menuitem', { name }));
      expect(callback).toHaveBeenLastCalledWith(...args);
      expect(screen.queryByRole('menu')).toBeNull();
    }
    expect(onSelectAnchor).not.toHaveBeenCalled();
  });

  it('targets an outside measure, supports keyboard dismissal, and ignores blank sheet space', () => {
    const onSelectAnchor = vi.fn();
    const view = render(<SheetMusicView abcCode={sampleAbc} documentId="one"
      activeAnchor={{ startMeasure: 2, endMeasure: 4 }} onSelectAnchor={onSelectAnchor} onEditSelection={vi.fn()} />);
    const target = contextTarget(6);
    fireEvent.contextMenu(target, { clientX: 300, clientY: 200 });
    expect(onSelectAnchor).toHaveBeenLastCalledWith(expect.objectContaining({ startMeasure: 6, endMeasure: 6 }));
    expect((screen.getByRole('menuitem', { name: 'Ask about selection…' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Sheet music'));
    fireEvent.contextMenu(screen.getByLabelText('Sheet music'), { clientX: 9999, clientY: 9999 });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.keyDown(screen.getByLabelText('Sheet music'), { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menu').textContent).toContain('m. 2–4');
    view.rerender(<SheetMusicView abcCode={sampleAbc} documentId="two" />);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it.each(['chord', 'annotation'])('creates a %s through the existing editor for the captured range', async (kind) => {
    const onCreateAnnotation = vi.fn();
    render(<SheetMusicView abcCode={sampleAbc} activeAnchor={{ startMeasure: 2, endMeasure: 4 }}
      onCreateAnnotation={onCreateAnnotation} />);
    fireEvent.contextMenu(contextTarget(3));
    fireEvent.click(screen.getByRole('menuitem', { name: kind === 'chord' ? 'Add chord symbol…' : 'Add annotation…' }));
    expect((screen.getByLabelText('Kind') as HTMLSelectElement).value).toBe(kind === 'chord' ? 'chord' : 'explanation');
    if (kind === 'chord') fireEvent.change(screen.getByLabelText('Chord symbol'), { target: { value: 'Dm7' } });
    else fireEvent.change(screen.getByLabelText('Explanation'), { target: { value: 'Try a softer entrance.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save annotation' }));
    await waitFor(() => expect(onCreateAnnotation).toHaveBeenCalledWith(expect.objectContaining({
      kind: kind === 'chord' ? 'chord' : 'explanation', span: { startMeasure: 2, endMeasure: 4 }, source: 'user',
      ...(kind === 'chord' ? { chordSymbol: 'Dm7', position: { measure: 2, offset: { numerator: 0, denominator: 1 } } } : {}),
    })));
  });

  it('ignores queued programmatic scrolling but dismisses when the user scrolls the sheet', () => {
    const { container } = render(<div data-testid="score-scroll"><SheetMusicView abcCode={sampleAbc}
      activeAnchor={{ startMeasure: 1, endMeasure: 2 }} onEditSelection={vi.fn()} /></div>);
    fireEvent.contextMenu(contextTarget(1));
    const otherPane = document.createElement('div');
    document.body.append(otherPane);
    fireEvent.scroll(otherPane);
    expect(screen.getByRole('menu')).toBeDefined();
    fireEvent.scroll(container.querySelector('.sheet-viewport')!);
    expect(screen.getByRole('menu')).toBeDefined();
    fireEvent.wheel(contextTarget(1));
    expect(screen.queryByRole('menu')).toBeNull();
    otherPane.remove();
  });

  it('clears partial notation and playback on a renderer exception and recovers after an edit', () => {
    const onTuneRendered = vi.fn();
    const onMeasureSystemsChange = vi.fn();
    const { container, rerender } = render(<SheetMusicView abcCode={sampleAbc} onTuneRendered={onTuneRendered} onMeasureSystemsChange={onMeasureSystemsChange} />);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      (element as HTMLElement).innerHTML = '<svg data-partial-score="true" />';
      throw new Error('Unsupported notation');
    });
    try {
      rerender(<SheetMusicView abcCode={sampleAbc + 'D4|'} onTuneRendered={onTuneRendered} onMeasureSystemsChange={onMeasureSystemsChange} />);
      expect(screen.getByRole('alert').textContent).toContain('source remains available');
      expect(container.querySelector('#paper svg')).toBeNull();
      expect(onTuneRendered).toHaveBeenLastCalledWith(null);
      expect(onMeasureSystemsChange).toHaveBeenLastCalledWith(null);
      rerender(<SheetMusicView abcCode={sampleAbc} onTuneRendered={onTuneRendered} onMeasureSystemsChange={onMeasureSystemsChange} />);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByTestId('mock-svg-paper')).toBeDefined();
      expect(onTuneRendered.mock.calls.at(-1)?.[0]).not.toBeNull();
    } finally { log.mockRestore(); }
  });

  it('renders from ABC without inline directives that shift visual and audio timing', () => {
    const abcWithTempoChange = sampleAbc.replace(
      'C D',
      'C [Q:1/4=60] !f![I:staff -1] (3x/D/E/[I:staff +1]',
    );

    render(<SheetMusicView abcCode={abcWithTempoChange} />);

    const renderedAbc = vi.mocked(abcjs.renderAbc).mock.calls.at(-1)?.[1] as string;
    expect(renderedAbc).not.toContain('[Q:1/4=60]');
    expect(renderedAbc).not.toContain('[I:staff -1]');
    expect(renderedAbc).not.toContain('[I:staff +1]');
    expect(renderedAbc).toContain('(3z/D/E/');
    expect(renderedAbc).toHaveLength(abcWithTempoChange.length);
    expect(renderedAbc.indexOf('E F')).toBe(abcWithTempoChange.indexOf('E F'));
  });

  it('handles transpose controls (+1, -1, reset)', () => {
    const { container } = render(<SheetMusicView abcCode={sampleAbc} />);

    const transposeUpBtn = screen.getByTitle('Transpose up 1 semitone');
    const transposeDownBtn = screen.getByTitle('Transpose down 1 semitone');
    const transposeValueEl = container.querySelector('.transpose-val');

    expect(transposeValueEl?.textContent).toBe('0');

    fireEvent.click(transposeUpBtn);
    expect(transposeValueEl?.textContent).toBe('+1');

    fireEvent.click(transposeDownBtn);
    expect(transposeValueEl?.textContent).toBe('0');

    fireEvent.click(transposeDownBtn);
    expect(transposeValueEl?.textContent).toBe('-1');

    const resetBtn = screen.getByTitle('Reset Transpose');
    fireEvent.click(resetBtn);
    expect(transposeValueEl?.textContent).toBe('0');
  });

  it('handles zoom scale controls (Zoom In, Zoom Out)', () => {
    render(<SheetMusicView abcCode={sampleAbc} />);

    const zoomInBtn = screen.getByTitle('Zoom In');
    const zoomOutBtn = screen.getByTitle('Zoom Out');

    expect(screen.getByText('100%')).toBeDefined();

    fireEvent.click(zoomInBtn);
    expect(screen.getByText('110%')).toBeDefined();

    fireEvent.click(zoomOutBtn);
    expect(screen.getByText('100%')).toBeDefined();
  });

  it('reserves a fixed chord band without rerendering abcjs when chord annotations change', () => {
    const chord = {
      id: 'stable-chord',
      kind: 'chord' as const,
      span: { startMeasure: 1, endMeasure: 1 },
      position: { measure: 1, offset: { numerator: 0, denominator: 1 } },
      chordSymbol: 'C',
      label: 'Tonic',
      body: 'Stable harmony.',
      source: 'assistant' as const,
      createdAt: '2026-08-12T00:00:00.000Z',
      updatedAt: '2026-08-12T00:00:00.000Z',
    };
    const { rerender } = render(<SheetMusicView abcCode={sampleAbc} annotations={[]} />);
    const renderCount = vi.mocked(abcjs.renderAbc).mock.calls.length;
    const afterParsing = vi.mocked(abcjs.renderAbc).mock.calls.at(-1)?.[2]?.afterParsing;
    expect(afterParsing).toEqual(expect.any(Function));
    const parsedTune = { formatting: {} } as abcjs.TuneObject;
    afterParsing?.(parsedTune, 0, sampleAbc);
    expect(parsedTune.formatting).toMatchObject({ musicspace: 62, staffsep: 132 });

    rerender(<SheetMusicView abcCode={sampleAbc} annotations={[chord]} />);

    expect(vi.mocked(abcjs.renderAbc)).toHaveBeenCalledTimes(renderCount);
  });

  it('invokes onTuneRendered callback when tunes are rendered', () => {
    const onTuneRendered = vi.fn();
    render(<SheetMusicView abcCode={sampleAbc} onTuneRendered={onTuneRendered} />);

    expect(onTuneRendered).toHaveBeenCalled();
  });

  it('reports renderer-owned measure systems with document revision identity', () => {
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = `<svg>
          <g class="abcjs-staff abcjs-l0"></g>
          <g class="abcjs-bar abcjs-l0 abcjs-mm0"></g>
          <g class="abcjs-bar abcjs-l0 abcjs-mm1"></g>
          <g class="abcjs-staff abcjs-l1"></g>
          <g class="abcjs-bar abcjs-l1 abcjs-mm2"></g>
          <g class="abcjs-bar abcjs-l1 abcjs-mm3"></g>
        </svg>`;
      }
      return [{ getBpm: () => 120 }] as any;
    });
    const onMeasureSystemsChange = vi.fn();
    render(
      <SheetMusicView
        abcCode={sampleAbc}
        documentId="score-1"
        revision={7}
        onMeasureSystemsChange={onMeasureSystemsChange}
      />,
    );
    expect(onMeasureSystemsChange).toHaveBeenCalledWith({
      documentId: 'score-1',
      revision: 7,
      measureCount: 4,
      systems: [[1, 2], [3, 4]],
    });
  });

  it('clears the rendered score and tune when ABC is emptied', () => {
    const onTuneRendered = vi.fn();
    const { rerender } = render(
      <SheetMusicView abcCode={sampleAbc} onTuneRendered={onTuneRendered} />,
    );

    expect(screen.getByTestId('mock-svg-paper')).toBeDefined();
    rerender(<SheetMusicView abcCode="" onTuneRendered={onTuneRendered} />);

    expect(screen.queryByTestId('mock-svg-paper')).toBeNull();
    expect(onTuneRendered).toHaveBeenLastCalledWith(null);
  });

  it('renders activeAnchor badge and clears selection on click', () => {
    const onSelectAnchor = vi.fn();
    render(
      <SheetMusicView
        abcCode={sampleAbc}
        activeAnchor={{ startMeasure: 5, endMeasure: 5, label: 'm. 5' }}
        onSelectAnchor={onSelectAnchor}
      />
    );

    expect(screen.getByText('Selected:')).toBeDefined();
    expect(screen.getByText('m. 5')).toBeDefined();

    const clearBtn = screen.getByTitle('Clear Selection');
    clearBtn.focus();
    fireEvent.click(clearBtn);
    expect(onSelectAnchor).toHaveBeenCalledWith(null);
    expect(document.activeElement).toBe(clearBtn);
  });

  it('does not expose annotation add or count controls for the active range', () => {
    const onCreateAnnotation = vi.fn();
    const { container } = render(
      <SheetMusicView
        abcCode={sampleAbc}
        activeAnchor={{ startMeasure: 2, endMeasure: 4 }}
        meter="4/4"
        onCreateAnnotation={onCreateAnnotation}
      />,
    );

    expect(screen.queryByRole('button', { name: /Add annotation/ })).toBeNull();
    expect(screen.queryByLabelText(/range annotations/)).toBeNull();
    expect(container.querySelector('.annotation-rail-create')).toBeNull();
    expect(container.querySelector('.annotation-rail-count')).toBeNull();
    expect(onCreateAnnotation).not.toHaveBeenCalled();
  });

  it('opens accepted annotations for explicit edit and delete actions', async () => {
    const accepted = {
      id: 'annotation-accepted',
      kind: 'explanation' as const,
      span: { startMeasure: 3, endMeasure: 5 },
      label: 'Cadence plan',
      body: 'The phrase moves toward closure.',
      source: 'assistant' as const,
      createdAt: '2026-08-05T00:00:00.000Z',
      updatedAt: '2026-08-05T00:00:00.000Z',
    };
    const onSelectAnchor = vi.fn();
    const onUpdateAnnotation = vi.fn();
    const onDeleteAnnotation = vi.fn();
    render(
      <SheetMusicView
        abcCode={sampleAbc}
        annotations={[accepted]}
        onSelectAnchor={onSelectAnchor}
        onUpdateAnnotation={onUpdateAnnotation}
        onDeleteAnnotation={onDeleteAnnotation}
      />,
    );

    let editButton = screen.getByRole('button', { name: 'Edit annotation' });
    fireEvent.click(editButton);
    expect(screen.getByRole('form', { name: 'Edit annotation' })
      .closest('.annotation-card-editor')).not.toBeNull();
    expect(onSelectAnchor).toHaveBeenCalledWith(expect.objectContaining({
      startMeasure: 3,
      endMeasure: 5,
    }));
    fireEvent.change(screen.getByLabelText('Explanation'), {
      target: { value: 'Edited accepted explanation.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save annotation' }));
    await waitFor(() => expect(onUpdateAnnotation).toHaveBeenCalledWith(expect.objectContaining({
      id: 'annotation-accepted',
      body: 'Edited accepted explanation.',
      source: 'assistant',
    })));
    editButton = screen.getByRole('button', { name: 'Edit annotation' });
    await waitFor(() => expect(document.activeElement).toBe(editButton));

    fireEvent.click(editButton);
    fireEvent.click(screen.getByRole('button', { name: 'Delete annotation' }));
    expect(onDeleteAnnotation).toHaveBeenCalledWith('annotation-accepted');
  });

  it('resets the compact editor when switching between chord annotations', async () => {
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      if (!element || typeof element === 'string') return [];
      element.innerHTML = `
        <svg viewBox="0 0 400 140">
          <g class="abcjs-note abcjs-mm0"></g>
          <g class="abcjs-bar abcjs-mm0"></g>
        </svg>
      `;
      const svg = element.querySelector<SVGSVGElement>('svg')!;
      const note = element.querySelector<SVGGraphicsElement>('.abcjs-note')!;
      const bar = element.querySelector<SVGGraphicsElement>('.abcjs-bar')!;
      Object.defineProperty(svg, 'getBoundingClientRect', {
        value: () => ({
          left: 0,
          top: 0,
          right: 400,
          bottom: 140,
          width: 400,
          height: 140,
        }),
      });
      Object.defineProperty(note, 'getBBox', {
        value: () => ({ x: 30, y: 55, width: 10, height: 12 }),
      });
      Object.defineProperty(bar, 'getBBox', {
        value: () => ({ x: 180, y: 40, width: 2, height: 50 }),
      });
      return [{ getBpm: () => 120 }] as any;
    });
    const firstChord = {
      id: 'switch-chord-first',
      kind: 'chord' as const,
      span: { startMeasure: 1, endMeasure: 1 },
      position: { measure: 1, offset: { numerator: 0, denominator: 1 } },
      chordSymbol: 'C',
      romanNumeral: 'I',
      label: 'Tonic',
      body: 'Establishes the home key.',
      source: 'assistant' as const,
      createdAt: '2026-08-05T00:00:00.000Z',
      updatedAt: '2026-08-05T00:00:00.000Z',
    };
    const secondChord = {
      id: 'switch-chord-second',
      kind: 'chord' as const,
      span: { startMeasure: 1, endMeasure: 1 },
      position: { measure: 1, offset: { numerator: 1, denominator: 4 } },
      chordSymbol: 'G7',
      romanNumeral: 'V7',
      label: 'Dominant',
      body: 'Prepares the return to tonic.',
      source: 'assistant' as const,
      createdAt: '2026-08-05T00:00:01.000Z',
      updatedAt: '2026-08-05T00:00:01.000Z',
    };
    const onUpdateAnnotation = vi.fn();
    render(
      <SheetMusicView
        abcCode={sampleAbc}
        annotations={[firstChord, secondChord]}
        onUpdateAnnotation={onUpdateAnnotation}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Edit Tonic annotation' }));
    expect(screen.getByRole('form', { name: 'Edit annotation' })
      .closest('.annotation-chord-inline-editor')).not.toBeNull();
    expect((screen.getByLabelText('Chord symbol') as HTMLInputElement).value).toBe('C');
    expect((screen.getByLabelText('Roman numeral (optional)') as HTMLInputElement).value).toBe('I');
    expect(screen.queryByLabelText('Label')).toBeNull();
    expect(screen.queryByLabelText('Explanation')).toBeNull();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit Dominant annotation' }));
    expect((screen.getByLabelText('Chord symbol') as HTMLInputElement).value).toBe('G7');
    expect((screen.getByLabelText('Roman numeral (optional)') as HTMLInputElement).value).toBe('V7');
    expect(screen.queryByLabelText('Label')).toBeNull();
    expect(screen.queryByLabelText('Explanation')).toBeNull();

    fireEvent.change(screen.getByLabelText('Chord symbol'), { target: { value: 'Unsaved chord' } });
    const outsideControl = screen.getByTitle('Zoom In');
    fireEvent.pointerDown(outsideControl);
    act(() => outsideControl.focus());
    expect(screen.queryByLabelText('Chord symbol')).toBeNull();
    await act(async () => {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    });
    expect(document.activeElement).toBe(outsideControl);
    expect(onUpdateAnnotation).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dominant annotation' }));
    expect((screen.getByLabelText('Chord symbol') as HTMLInputElement).value).toBe('G7');
    fireEvent.change(screen.getByLabelText('Chord symbol'), { target: { value: 'D7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save chord' }));
    await waitFor(() => expect(onUpdateAnnotation).toHaveBeenCalledWith(expect.objectContaining({
      id: 'switch-chord-second',
      chordSymbol: 'D7',
      romanNumeral: 'V7',
      label: 'Dominant',
      body: 'Prepares the return to tonic.',
      span: { startMeasure: 1, endMeasure: 1 },
      position: { measure: 1, offset: { numerator: 1, denominator: 4 } },
    })));
  });

  it('renders interactive annotations in a view-box-aligned React sibling overlay', async () => {
    const onSelectAnchor = vi.fn();
    let sourceWidth = 400;
    const sourceBounds = vi.fn(() => ({
      left: 0,
      top: 0,
      right: sourceWidth,
      bottom: 140,
      width: sourceWidth,
      height: 140,
    }));
    const resizeObservers: ResizeObserverCallback[] = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        resizeObservers.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    vi.mocked(abcjs.renderAbc).mockImplementation((element) => {
      if (!element || typeof element === 'string') return [];
      element.innerHTML = `
        <svg viewBox="0 0 400 140" data-testid="source-score-svg">
          <g class="abcjs-tempo abcjs-l0 abcjs-v0" data-testid="source-tempo"></g>
          <g class="abcjs-note abcjs-l0 abcjs-mm0"></g>
          <g class="abcjs-bar abcjs-l0 abcjs-mm0"></g>
        </svg>
      `;
      const svg = element.querySelector<SVGSVGElement>('svg')!;
      const tempo = element.querySelector<SVGGraphicsElement>('.abcjs-tempo')!;
      const note = element.querySelector<SVGGraphicsElement>('.abcjs-note')!;
      const bar = element.querySelector<SVGGraphicsElement>('.abcjs-bar')!;
      Object.defineProperty(svg, 'getBoundingClientRect', {
        value: sourceBounds,
      });
      Object.defineProperty(note, 'getBBox', {
        value: () => ({ x: 30, y: 55, width: 10, height: 12 }),
      });
      Object.defineProperty(tempo, 'getBoundingClientRect', {
        value: () => ({
          left: 20,
          top: -60,
          right: 120,
          bottom: -40,
          width: 100,
          height: 20,
        }),
      });
      Object.defineProperty(bar, 'getBBox', {
        value: () => ({ x: 180, y: 40, width: 2, height: 50 }),
      });
      return [{
        getBpm: () => 120,
        engraver: {
          selectables: [{ absEl: { abcelem: { startChar: 30 } }, svgEl: note }],
        },
      }] as any;
    });
    const chord = {
      id: 'overlay-chord',
      kind: 'chord' as const,
      span: { startMeasure: 1, endMeasure: 1 },
      position: { measure: 1, offset: { numerator: 0, denominator: 1 } },
      chordSymbol: 'C',
      romanNumeral: 'I',
      label: 'Tonic',
      body: 'The opening tonic.',
      source: 'assistant' as const,
      createdAt: '2026-08-05T00:00:00.000Z',
      updatedAt: '2026-08-05T00:00:00.000Z',
    };
    const rangeNote = {
      id: 'overlay-explanation',
      kind: 'explanation' as const,
      span: { startMeasure: 1, endMeasure: 1 },
      label: 'Phrase shape',
      body: 'The opening phrase establishes the score context.',
      source: 'assistant' as const,
      createdAt: '2026-08-05T00:00:01.000Z',
      updatedAt: '2026-08-05T00:00:01.000Z',
    };
    const props = {
      abcCode: sampleAbc,
      annotations: [chord, rangeNote],
      onSelectAnchor,
      onUpdateAnnotation: vi.fn(),
      onDeleteAnnotation: vi.fn(),
    };
    const { container, rerender, unmount } = render(
      <SheetMusicView
        {...props}
      />,
    );

    const overlayNode = await screen.findByRole('button', { name: 'Edit Tonic annotation' });
    const paper = container.querySelector('#paper')!;
    const layer = container.querySelector('.annotation-overlay-layer')!;
    expect(paper.contains(layer)).toBe(false);
    expect(paper.parentElement?.children).toContain(layer);
    expect(container.querySelector('.annotation-overlay-system')?.getAttribute('viewBox'))
      .toBe('0 0 400 140');
    expect(overlayNode.getAttribute('data-annotation-id')).toBe('overlay-chord');
    expect(container.querySelector('.sheet-annotation-layout')).not.toBeNull();
    expect(container.querySelector('.sheet-layout-balance')).not.toBeNull();
    const zoomScene = container.querySelector<HTMLElement>('.sheet-zoom-wrapper')!;
    expect(zoomScene.parentElement?.classList.contains('sheet-zoom-sizer')).toBe(true);
    expect(zoomScene.parentElement?.parentElement?.classList.contains('sheet-scene-positioner'))
      .toBe(true);
    expect(zoomScene.style.zoom).toBe('');
    expect(zoomScene.style.transform).toBe('scale(1)');
    expect(zoomScene.getAttribute('data-score-zoom')).toBe('100');
    expect(zoomScene.getAttribute('data-interface-zoom')).toBe('100');
    expect(zoomScene.contains(container.querySelector('.sheet-notation-column'))).toBe(true);
    expect(zoomScene.contains(container.querySelector('.annotation-rail'))).toBe(true);
    expect(container.querySelector('.annotation-rail-zoom')).toBeNull();
    expect(container.querySelector('.annotation-overlay-node.explanation')).toBeNull();
    expect(container.querySelector('.annotation-card-toggle')?.getAttribute('aria-expanded'))
      .toBe('false');
    await waitFor(() => expect(
      container.querySelector('[data-annotation-id="overlay-explanation"]')
        ?.getAttribute('data-annotation-anchor-y'),
    ).toBe('65'));
    expect(overlayNode.getAttribute('tabindex')).toBe('0');
    fireEvent.focus(overlayNode);
    expect(onSelectAnchor).not.toHaveBeenCalled();
    fireEvent.click(overlayNode);
    expect(onSelectAnchor).toHaveBeenCalledWith(expect.objectContaining({
      startMeasure: 1,
      endMeasure: 1,
    }));
    const chordEditor = screen.getByRole('form', { name: 'Edit annotation' });
    expect(chordEditor.closest('.annotation-chord-inline-editor')).not.toBeNull();
    expect(chordEditor.closest('.sheet-notation-column')).not.toBeNull();
    expect(screen.getByLabelText('Chord symbol')).toBeDefined();
    expect(screen.getByLabelText('Roman numeral (optional)')).toBeDefined();
    expect(screen.queryByLabelText('Kind')).toBeNull();
    expect(screen.queryByLabelText('Explanation')).toBeNull();
    expect(overlayNode.getAttribute('class')).toContain('active');
    expect(overlayNode.querySelector('.annotation-chord-symbol')?.textContent).toBe('C');
    expect(overlayNode.querySelector('.annotation-roman-numeral')?.textContent).toBe('I');
    expect(overlayNode.querySelector('.annotation-chord-background')?.getAttribute('y')).toBe('-22');
    expect(overlayNode.querySelector('.annotation-chord-edit-glyph')).toBeNull();
    expect(overlayNode.getAttribute('data-chord-lane')).toBe('0');
    await waitFor(() => expect(
      vi.mocked(abcjs.renderAbc).mock.calls.at(-1)?.[2]?.afterParsing,
    ).toEqual(expect.any(Function)));

    const rangeHitArea = container.querySelector<SVGElement>(
      '.abcjs-measure-hit-area[data-measure="1"]',
    )!;
    const scrollRangeIntoView = vi.fn();
    Object.defineProperty(rangeHitArea, 'scrollIntoView', { value: scrollRangeIntoView });
    const rangeCard = container.querySelector<HTMLButtonElement>('.annotation-card-toggle')!;
    fireEvent.click(rangeCard);
    expect(rangeCard.getAttribute('aria-expanded')).toBe('true');
    expect(onSelectAnchor).toHaveBeenLastCalledWith(expect.objectContaining({
      startMeasure: 1,
      endMeasure: 1,
    }));
    expect(scrollRangeIntoView).toHaveBeenCalledWith({
      behavior: 'smooth',
      block: 'center',
      inline: 'nearest',
    });

    await act(async () => {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    });
    const frameSpy = vi.spyOn(window, 'requestAnimationFrame');
    frameSpy.mockClear();
    sourceWidth = 500;
    act(() => {
      resizeObservers.forEach((observer) => {
        observer([], {} as ResizeObserver);
        observer([], {} as ResizeObserver);
      });
    });
    expect(frameSpy.mock.calls.length).toBeGreaterThan(0);
    expect(frameSpy.mock.calls.length).toBeLessThanOrEqual(resizeObservers.length);
    await waitFor(() => expect(
      container.querySelector<SVGSVGElement>('.annotation-overlay-system')?.style.width,
    ).toBe('500px'));

    sourceWidth = 1_000;
    const geometryReadsBeforeZoom = sourceBounds.mock.calls.length;
    rerender(<SheetMusicView {...props} zoom={200} />);
    await waitFor(() => expect(
      container.querySelector<SVGSVGElement>('.annotation-overlay-system')?.style.width,
    ).toBe('500px'));
    expect(sourceBounds).toHaveBeenCalledTimes(geometryReadsBeforeZoom);

    const relabeledChord = { ...chord, label: 'Relabeled tonic' };
    rerender(
      <SheetMusicView
        {...props}
        annotations={[relabeledChord, rangeNote]}
        zoom={200}
      />,
    );
    expect(await screen.findByRole('button', { name: 'Edit Relabeled tonic annotation' }))
      .toBeDefined();
    expect(sourceBounds).toHaveBeenCalledTimes(geometryReadsBeforeZoom);

    fireEvent.click(screen.getByTitle('Transpose up 1 semitone'));
    await screen.findByRole('button', { name: 'Edit Relabeled tonic annotation' });
    expect(vi.mocked(abcjs.renderAbc).mock.calls.at(-1)?.[2]).toMatchObject({ visualTranspose: 1 });

    const switched = { ...chord, id: 'overlay-switched', label: 'Switched tonic' };
    rerender(
      <SheetMusicView
        {...props}
        abcCode={`${sampleAbc}\nG A B c |`}
        annotations={[switched]}
        zoom={200}
      />,
    );
    expect(await screen.findByRole('button', { name: 'Edit Switched tonic annotation' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Edit Tonic annotation' })).toBeNull();

    unmount();
    frameSpy.mockRestore();
    globalThis.ResizeObserver = OriginalResizeObserver;
  });

  it('anchors and packs chord labels by rendered staff line inside one abcjs SVG', async () => {
    const originalParseImplementation = vi.mocked(abcjs.parseOnly).getMockImplementation();
    vi.mocked(abcjs.parseOnly).mockImplementation(() => ([{
      lines: [
        { staff: [{ voices: [[
          { el_type: 'note', duration: 1.0, startChar: 40, endChar: 41, pitches: [{ pitch: 0 }] },
          { el_type: 'bar', startChar: 50, endChar: 51 },
        ]] }] },
        { staff: [{ voices: [[
          { el_type: 'note', duration: 1.0, startChar: 60, endChar: 61, pitches: [{ pitch: 1 }] },
          { el_type: 'bar', startChar: 70, endChar: 71 },
        ]] }] },
      ],
      getMeter: () => ({ value: [{ num: '4', den: '4' }] }),
      getKeySignature: () => ({ root: 'C' }),
    }] as any));
    vi.mocked(abcjs.renderAbc).mockImplementation((element) => {
      if (!element || typeof element === 'string') return [];
      element.innerHTML = `
        <svg viewBox="0 0 400 420">
          <g class="abcjs-staff abcjs-l0"></g>
          <g class="abcjs-note abcjs-l0 abcjs-mm0"></g>
          <g class="abcjs-bar abcjs-l0 abcjs-mm0"></g>
          <g class="abcjs-dynamics abcjs-l0 abcjs-mm1"></g>
          <g class="abcjs-staff abcjs-l1"></g>
          <g class="abcjs-note abcjs-l1 abcjs-mm1"></g>
          <g class="abcjs-bar abcjs-l1 abcjs-mm1"></g>
        </svg>
      `;
      const svg = element.querySelector<SVGSVGElement>('svg')!;
      const boxes = new Map<string, DOMRect>([
        ['.abcjs-staff.abcjs-l0', { x: 20, y: 80, width: 360, height: 50 } as DOMRect],
        ['.abcjs-note.abcjs-l0', { x: 100, y: 95, width: 10, height: 12 } as DOMRect],
        ['.abcjs-bar.abcjs-l0', { x: 180, y: 80, width: 2, height: 50 } as DOMRect],
        ['.abcjs-dynamics', { x: 350, y: 170, width: 20, height: 10 } as DOMRect],
        ['.abcjs-staff.abcjs-l1', { x: 20, y: 280, width: 360, height: 50 } as DOMRect],
        ['.abcjs-note.abcjs-l1', { x: 100, y: 295, width: 10, height: 12 } as DOMRect],
        ['.abcjs-bar.abcjs-l1', { x: 180, y: 280, width: 2, height: 50 } as DOMRect],
      ]);
      Object.defineProperty(svg, 'getBoundingClientRect', {
        value: () => ({
          left: 0,
          top: 0,
          right: 400,
          bottom: 420,
          width: 400,
          height: 420,
        }),
      });
      for (const [selector, bounds] of boxes) {
        Object.defineProperty(element.querySelector(selector), 'getBBox', {
          value: () => bounds,
        });
      }
      const firstNote = element.querySelector<SVGGraphicsElement>('.abcjs-note.abcjs-l0')!;
      const secondNote = element.querySelector<SVGGraphicsElement>('.abcjs-note.abcjs-l1')!;
      return [{
        getBpm: () => 120,
        engraver: {
          selectables: [
            { absEl: { abcelem: { startChar: 40 } }, svgEl: firstNote },
            { absEl: { abcelem: { startChar: 60 } }, svgEl: secondNote },
          ],
        },
      }] as any;
    });
    const timestamp = '2026-08-13T00:00:00.000Z';
    const annotations = [1, 2].map((measure) => ({
      id: `line-chord-${measure}`,
      kind: 'chord' as const,
      span: { startMeasure: measure, endMeasure: measure },
      position: { measure, offset: { numerator: 0, denominator: 1 } },
      chordSymbol: measure === 1 ? 'Cmaj7' : 'G7',
      label: `Line chord ${measure}`,
      body: 'A staff-line geometry regression fixture.',
      source: 'assistant' as const,
      createdAt: timestamp,
      updatedAt: timestamp,
    }));

    const { container, unmount } = render(
      <SheetMusicView abcCode={sampleAbc} annotations={annotations} />,
    );
    try {
      await screen.findByRole('button', { name: 'Edit Line chord 1 annotation' });
      await screen.findByRole('button', { name: 'Edit Line chord 2 annotation' });
      await waitFor(() => expect(
        container.querySelectorAll('.annotation-chord-background'),
      ).toHaveLength(2));

      const badgeBounds = (annotationId: string) => {
        const rect = container.querySelector<SVGRectElement>(
          `[data-annotation-id="${annotationId}"] .annotation-chord-background`,
        )!;
        const x = Number(rect.getAttribute('x'));
        const y = Number(rect.getAttribute('y'));
        const width = Number(rect.getAttribute('width'));
        return { x, centerX: x + width / 2, y };
      };
      expect(badgeBounds('line-chord-1')).toEqual({ x: 20, centerX: 56, y: 18 });
      expect(badgeBounds('line-chord-2')).toEqual({ x: 20, centerX: 47, y: 218 });
    } finally {
      unmount();
      vi.mocked(abcjs.parseOnly).mockImplementation(originalParseImplementation!);
    }
  });

  it('resolves the global measure class instead of falling back to measure one', () => {
    const onSelectAnchor = vi.fn();
    let capturedOptions: any = null;
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((_element, _code, options) => {
      capturedOptions = options;
      return [{ getBpm: () => 120 }] as any;
    });


    render(<SheetMusicView abcCode={sampleAbc} onSelectAnchor={onSelectAnchor} />);

    expect(capturedOptions?.clickListener).toBeDefined();
    capturedOptions.clickListener(
      { startChar: 24 },
      0,
      'abcjs-note abcjs-l1 abcjs-m0 abcjs-mm3',
      { measure: 0 },
    );

    expect(onSelectAnchor).toHaveBeenCalledWith({
      startMeasure: 4,
      endMeasure: 4,
      abcOffset: 24,
      label: 'm. 4',
      playbackFraction: 1,
    });
  });

  it('keeps the selection highlight inside the measure barlines', () => {
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = `
          <svg data-testid="highlight-svg">
            <g class="abcjs-staff abcjs-l0"></g>
            <g class="abcjs-bar abcjs-l0 abcjs-mm1"></g>
            <g class="abcjs-note abcjs-mm2"></g>
            <g class="abcjs-bar abcjs-l0 abcjs-mm2"></g>
          </svg>
        `;
        const staff = element.querySelector<SVGGraphicsElement>('.abcjs-staff')!;
        const previousBar = element.querySelector<SVGGraphicsElement>('.abcjs-mm1')!;
        const measureElements = element.querySelectorAll<SVGGraphicsElement>('.abcjs-mm2');
        Object.defineProperty(staff, 'getBBox', {
          value: () => ({ x: 10, y: 20, width: 200, height: 40 }),
        });
        Object.defineProperty(previousBar, 'getBBox', {
          value: () => ({ x: 60, y: 20, width: 2, height: 40 }),
        });
        Object.defineProperty(measureElements[0], 'getBBox', {
          value: () => ({ x: 80, y: 25, width: 50, height: 20 }),
        });
        Object.defineProperty(measureElements[1], 'getBBox', {
          value: () => ({ x: 160, y: 20, width: 2, height: 40 }),
        });
      }
      return [{ getBpm: () => 120 }] as any;
    });

    const { container } = render(
      <SheetMusicView abcCode={sampleAbc} activeAnchor={{ startMeasure: 3, endMeasure: 3 }} />,
    );

    const highlight = container.querySelector('.abcjs-measure-highlight');
    expect(highlight?.getAttribute('x')).toBe('62');
    expect(highlight?.getAttribute('y')).toBe('20');
    expect(highlight?.getAttribute('width')).toBe('98');
    expect(highlight?.getAttribute('height')).toBe('40');
  });

  it('highlights an opening-repeat measure between its repeat and ending bar', () => {
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = `
          <svg>
            <g class="abcjs-staff abcjs-l0"></g>
            <g class="abcjs-staff-extra abcjs-l0 abcjs-mm0"></g>
            <g class="abcjs-bar abcjs-l0 abcjs-mm0"></g>
            <g class="abcjs-note abcjs-l0 abcjs-mm0"></g>
            <g class="abcjs-bar abcjs-l0 abcjs-mm0"></g>
          </svg>
        `;
        const staff = element.querySelector<SVGGraphicsElement>('.abcjs-staff')!;
        const measureElements = element.querySelectorAll<SVGGraphicsElement>('.abcjs-mm0');
        const bounds = [
          { x: 15, y: 20, width: 20, height: 40 },
          { x: 50, y: 20, width: 12, height: 40 },
          { x: 70, y: 25, width: 40, height: 20 },
          { x: 160, y: 20, width: 2, height: 40 },
        ];
        Object.defineProperty(staff, 'getBBox', {
          value: () => ({ x: 10, y: 20, width: 200, height: 40 }),
        });
        measureElements.forEach((node, index) => {
          Object.defineProperty(node, 'getBBox', {
            value: () => bounds[index],
          });
        });
      }
      return [{ getBpm: () => 120 }] as any;
    });

    const { container } = render(
      <SheetMusicView abcCode={sampleAbc} activeAnchor={{ startMeasure: 1, endMeasure: 1 }} />,
    );

    const highlight = container.querySelector('.abcjs-measure-highlight');
    expect(highlight?.getAttribute('x')).toBe('62');
    expect(highlight?.getAttribute('y')).toBe('20');
    expect(highlight?.getAttribute('width')).toBe('98');
    expect(highlight?.getAttribute('height')).toBe('40');
  });

  it('starts the selection highlight at the staff edge after a line wrap', () => {
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = `
          <svg>
            <g class="abcjs-bar abcjs-l0 abcjs-mm1"></g>
            <g class="abcjs-staff abcjs-l1"></g>
            <g class="abcjs-note abcjs-l1 abcjs-mm2"></g>
            <g class="abcjs-bar abcjs-l1 abcjs-mm2"></g>
          </svg>
        `;
        const previousLineBar = element.querySelector<SVGGraphicsElement>('.abcjs-mm1')!;
        const staff = element.querySelector<SVGGraphicsElement>('.abcjs-staff')!;
        const measureElements = element.querySelectorAll<SVGGraphicsElement>('.abcjs-mm2');
        Object.defineProperty(previousLineBar, 'getBBox', {
          value: () => ({ x: 300, y: 20, width: 2, height: 40 }),
        });
        Object.defineProperty(staff, 'getBBox', {
          value: () => ({ x: 15, y: 100, width: 280, height: 40 }),
        });
        Object.defineProperty(measureElements[0], 'getBBox', {
          value: () => ({ x: 40, y: 105, width: 50, height: 20 }),
        });
        Object.defineProperty(measureElements[1], 'getBBox', {
          value: () => ({ x: 160, y: 100, width: 2, height: 40 }),
        });
      }
      return [{ getBpm: () => 120 }] as any;
    });

    const { container } = render(
      <SheetMusicView abcCode={sampleAbc} activeAnchor={{ startMeasure: 3, endMeasure: 3 }} />,
    );

    const highlight = container.querySelector('.abcjs-measure-highlight');
    expect(highlight?.getAttribute('x')).toBe('15');
    expect(highlight?.getAttribute('y')).toBe('100');
    expect(highlight?.getAttribute('width')).toBe('145');
    expect(highlight?.getAttribute('height')).toBe('40');
  });

  it('isolates hairpins and ABC annotations from distorting measure selection highlights and hit areas', () => {
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = `
          <svg>
            <g class="abcjs-staff abcjs-l0"></g>
            <g class="abcjs-note abcjs-l0 abcjs-mm0"></g>
            <text class="abcjs-annotation abcjs-l0 abcjs-mm0">Allegro molto maestoso</text>
            <g class="abcjs-bar abcjs-l0 abcjs-mm0"></g>
            <g class="abcjs-note abcjs-l0 abcjs-mm1"></g>
            <path class="abcjs-dynamics abcjs-decoration abcjs-l0 abcjs-mm1"></path>
            <g class="abcjs-bar abcjs-l0 abcjs-mm1"></g>
          </svg>
        `;
        const staff = element.querySelector<SVGGraphicsElement>('.abcjs-staff')!;
        const noteM0 = element.querySelector<SVGGraphicsElement>('.abcjs-note.abcjs-mm0')!;
        const annotationM0 = element.querySelector<SVGGraphicsElement>('.abcjs-annotation.abcjs-mm0')!;
        const barM0 = element.querySelector<SVGGraphicsElement>('.abcjs-bar.abcjs-mm0')!;
        const noteM1 = element.querySelector<SVGGraphicsElement>('.abcjs-note.abcjs-mm1')!;
        const hairpinM1 = element.querySelector<SVGGraphicsElement>('.abcjs-dynamics.abcjs-mm1')!;
        const barM1 = element.querySelector<SVGGraphicsElement>('.abcjs-bar.abcjs-mm1')!;

        Object.defineProperty(staff, 'getBBox', {
          value: () => ({ x: 10, y: 20, width: 300, height: 40 }),
        });
        Object.defineProperty(noteM0, 'getBBox', {
          value: () => ({ x: 20, y: 30, width: 20, height: 20 }),
        });
        // Annotation extends 250px right (way past barline at 120) and 30px above staff (y: -10)
        Object.defineProperty(annotationM0, 'getBBox', {
          value: () => ({ x: 20, y: -10, width: 250, height: 20 }),
        });
        Object.defineProperty(barM0, 'getBBox', {
          value: () => ({ x: 120, y: 20, width: 2, height: 40 }),
        });
        Object.defineProperty(noteM1, 'getBBox', {
          value: () => ({ x: 140, y: 30, width: 20, height: 20 }),
        });
        // Hairpin starts at x: 50 (in measure 1) and sits below staff at y: 70
        Object.defineProperty(hairpinM1, 'getBBox', {
          value: () => ({ x: 50, y: 70, width: 180, height: 15 }),
        });
        Object.defineProperty(barM1, 'getBBox', {
          value: () => ({ x: 250, y: 20, width: 2, height: 40 }),
        });
      }
      return [{ getBpm: () => 120 }] as any;
    });

    const { container, rerender } = render(
      <SheetMusicView abcCode={sampleAbc} activeAnchor={{ startMeasure: 1, endMeasure: 1 }} />,
    );

    // Measure 1 selection must align with staff start (10) and barline (120), ignoring the protruding annotation
    const highlight1 = container.querySelector('.abcjs-measure-highlight');
    expect(highlight1?.getAttribute('x')).toBe('10');
    expect(highlight1?.getAttribute('y')).toBe('20');
    expect(highlight1?.getAttribute('width')).toBe('110');
    expect(highlight1?.getAttribute('height')).toBe('40');

    // Measure 1 hit area must align horizontally with measure 1 walls (10 to 120)
    const hitArea1 = container.querySelector('.abcjs-measure-hit-area[data-measure="1"]');
    expect(hitArea1?.getAttribute('x')).toBe('10');
    expect(hitArea1?.getAttribute('width')).toBe('110');

    // Select measure 2
    rerender(
      <SheetMusicView abcCode={sampleAbc} activeAnchor={{ startMeasure: 2, endMeasure: 2 }} />,
    );

    // Measure 2 selection must align with previous barline (122) and ending barline (250), ignoring hairpin extending to x: 50
    const highlight2 = container.querySelector('.abcjs-measure-highlight');
    expect(highlight2?.getAttribute('x')).toBe('122');
    expect(highlight2?.getAttribute('y')).toBe('20');
    expect(highlight2?.getAttribute('width')).toBe('128');
    expect(highlight2?.getAttribute('height')).toBe('40');

    // Measure 2 hit area must align horizontally with measure 2 walls (122 to 250)
    const hitArea2 = container.querySelector('.abcjs-measure-hit-area[data-measure="2"]');
    expect(hitArea2?.getAttribute('x')).toBe('122');
    expect(hitArea2?.getAttribute('width')).toBe('128');
  });

  it('prevents cross-system hairpins from corrupting line assignment and highlight bounds', () => {
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = `
          <svg>
            <g class="abcjs-staff abcjs-l0"></g>
            <g class="abcjs-bar abcjs-l0 abcjs-mm0"></g>
            <path class="abcjs-dynamics abcjs-decoration abcjs-l0 abcjs-mm1"></path>
            <g class="abcjs-staff abcjs-l1"></g>
            <g class="abcjs-note abcjs-l1 abcjs-mm1"></g>
            <path class="abcjs-dynamics abcjs-decoration abcjs-l1 abcjs-mm1"></path>
            <g class="abcjs-bar abcjs-l1 abcjs-mm1"></g>
          </svg>
        `;
        const staffL0 = element.querySelector<SVGGraphicsElement>('.abcjs-staff.abcjs-l0')!;
        const barM0 = element.querySelector<SVGGraphicsElement>('.abcjs-bar.abcjs-l0.abcjs-mm0')!;
        const hairpinL0 = element.querySelector<SVGGraphicsElement>('.abcjs-dynamics.abcjs-l0.abcjs-mm1')!;
        const staffL1 = element.querySelector<SVGGraphicsElement>('.abcjs-staff.abcjs-l1')!;
        const noteM1 = element.querySelector<SVGGraphicsElement>('.abcjs-note.abcjs-l1.abcjs-mm1')!;
        const hairpinL1 = element.querySelector<SVGGraphicsElement>('.abcjs-dynamics.abcjs-l1.abcjs-mm1')!;
        const barM1 = element.querySelector<SVGGraphicsElement>('.abcjs-bar.abcjs-l1.abcjs-mm1')!;

        Object.defineProperty(staffL0, 'getBBox', {
          value: () => ({ x: 10, y: 20, width: 300, height: 40 }),
        });
        Object.defineProperty(barM0, 'getBBox', {
          value: () => ({ x: 120, y: 20, width: 2, height: 40 }),
        });
        // Hairpin segment on line 0 tagged with mm1 (y: 70)
        Object.defineProperty(hairpinL0, 'getBBox', {
          value: () => ({ x: 80, y: 70, width: 40, height: 10 }),
        });
        Object.defineProperty(staffL1, 'getBBox', {
          value: () => ({ x: 10, y: 120, width: 300, height: 40 }),
        });
        Object.defineProperty(noteM1, 'getBBox', {
          value: () => ({ x: 30, y: 130, width: 20, height: 20 }),
        });
        Object.defineProperty(hairpinL1, 'getBBox', {
          value: () => ({ x: 30, y: 170, width: 60, height: 10 }),
        });
        Object.defineProperty(barM1, 'getBBox', {
          value: () => ({ x: 150, y: 120, width: 2, height: 40 }),
        });
      }
      return [{ getBpm: () => 120 }] as any;
    });

    const { container } = render(
      <SheetMusicView abcCode={sampleAbc} activeAnchor={{ startMeasure: 2, endMeasure: 2 }} />,
    );

    // Measure 2 is on line 1, so its selection highlight must be on line 1 (y: 120), not pulled to line 0
    const highlight = container.querySelector('.abcjs-measure-highlight');
    expect(highlight?.getAttribute('x')).toBe('10');
    expect(highlight?.getAttribute('y')).toBe('120');
    expect(highlight?.getAttribute('width')).toBe('140');
    expect(highlight?.getAttribute('height')).toBe('40');
  });

  it('highlights every selected measure across wrapped systems', () => {
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = `
          <svg>
            <g class="abcjs-staff abcjs-l0"></g>
            <g class="abcjs-note abcjs-l0 abcjs-mm0"></g>
            <g class="abcjs-bar abcjs-l0 abcjs-mm0"></g>
            <g class="abcjs-note abcjs-l0 abcjs-mm1"></g>
            <g class="abcjs-bar abcjs-l0 abcjs-mm1"></g>
            <g class="abcjs-staff abcjs-l1"></g>
            <g class="abcjs-note abcjs-l1 abcjs-mm2"></g>
            <g class="abcjs-bar abcjs-l1 abcjs-mm2"></g>
            <g class="abcjs-note abcjs-l1 abcjs-mm3"></g>
            <g class="abcjs-bar abcjs-l1 abcjs-mm3"></g>
          </svg>
        `;
        element.querySelectorAll<SVGGraphicsElement>('.abcjs-staff').forEach((node, index) => {
          Object.defineProperty(node, 'getBBox', {
            value: () => ({ x: 10, y: 20 + index * 80, width: 220, height: 40 }),
          });
        });
        for (let measure = 0; measure < 4; measure += 1) {
          element.querySelectorAll<SVGGraphicsElement>(`.abcjs-mm${measure}`)
            .forEach((node, index) => {
              Object.defineProperty(node, 'getBBox', {
                value: () => ({
                  x: 20 + (measure % 2) * 100 + index * 60,
                  y: 20 + Math.floor(measure / 2) * 80,
                  width: index === 0 ? 40 : 2,
                  height: 40,
                }),
              });
            });
        }
      }
      return [{ getBpm: () => 120 }] as any;
    });

    const { container } = render(
      <SheetMusicView
        abcCode={sampleAbc}
        activeAnchor={{ startMeasure: 2, endMeasure: 4 }}
      />,
    );

    const highlights = Array.from(container.querySelectorAll('.abcjs-measure-highlight'));
    expect(highlights.map((highlight) => highlight.getAttribute('data-measure')))
      .toEqual(['2', '3', '4']);
    expect(highlights[0].getAttribute('y')).toBe('20');
    expect(highlights[1].getAttribute('y')).toBe('100');
    expect(highlights[2].getAttribute('y')).toBe('100');
    expect(Array.from(container.querySelectorAll('.abcjs-measure-hit-area')).map((hitArea) => ({
      measure: hitArea.getAttribute('data-measure'),
      pressed: hitArea.getAttribute('aria-pressed'),
    }))).toEqual([
      { measure: '1', pressed: 'false' },
      { measure: '2', pressed: 'true' },
      { measure: '3', pressed: 'true' },
      { measure: '4', pressed: 'true' },
    ]);
  });

  it('labels later systems while omitting the opening system', () => {
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = `
          <svg>
            <g class="abcjs-staff abcjs-l0"></g>
            <g class="abcjs-note abcjs-l0 abcjs-mm0"></g>
            <g class="abcjs-bar abcjs-l0 abcjs-mm0"></g>
            <g class="abcjs-bar abcjs-l0 abcjs-mm1"></g>
            <g class="abcjs-dynamics abcjs-l0 abcjs-mm2"></g>
            <g class="abcjs-staff abcjs-l1"></g>
            <g class="abcjs-note abcjs-l1 abcjs-mm2"></g>
            <g class="abcjs-bar abcjs-l1 abcjs-mm2"></g>
            <g class="abcjs-bar abcjs-l1 abcjs-mm3"></g>
          </svg>
        `;
        element.querySelectorAll<SVGGraphicsElement>('.abcjs-staff').forEach((node, index) => {
          Object.defineProperty(node, 'getBBox', {
            value: () => ({ x: 24, y: 60 + index * 100, width: 300, height: 40 }),
          });
        });
        element.querySelectorAll<SVGGraphicsElement>('[class*="abcjs-mm"]').forEach((node) => {
          Object.defineProperty(node, 'getBBox', {
            value: () => ({ x: 80, y: 60, width: 20, height: 40 }),
          });
        });
      }
      return [{ getBpm: () => 120 }] as any;
    });

    const { container } = render(<SheetMusicView abcCode={sampleAbc} />);

    const labels = Array.from(container.querySelectorAll('.chorale-line-measure-number'));
    expect.soft(container.querySelector('.chorale-line-measure-number.abcjs-l0')).toBeNull();
    expect(labels.map((label) => label.textContent)).toEqual(['3']);
    expect(labels.map((label) => label.getAttribute('data-measure'))).toEqual(['3']);
    expect(labels.map((label) => label.getAttribute('x'))).toEqual(['24']);
    expect(labels.map((label) => label.getAttribute('y'))).toEqual(['140']);
    expect(labels.every((label) => label.getAttribute('aria-hidden') === 'true')).toBe(true);
  });

  it.each([
    { name: 'pickup', music: 'C | D4 |\nE4 | F4 |', firstBars: [0, 1], nextBars: [2, 3], expected: '2' },
    { name: 'split repeat', music: 'C4 | D2 :|:\nD2 | E4 |', firstBars: [0, 1], nextBars: [2, 3], expected: '2' },
    { name: 'split repeat after a pickup', music: 'C | D4 | E2 :|:\nE2 | F4 |', firstBars: [0, 1, 2], nextBars: [3, 4], expected: '2' },
    { name: 'final split fragment', music: 'C4 | D2 :|:\nD2 |]', firstBars: [0, 1], nextBars: [2], expected: '2' },
  ])('keeps canonical system numbering for $name', async ({ music, firstBars, nextBars, expected }) => {
    // Use the real parser so pickup and repeat-fragment mappings are exercised.
    const actualAbcjs = (await vi.importActual<{ default: typeof abcjs }>('abcjs')).default;
    vi.mocked(abcjs.parseOnly).mockImplementationOnce(actualAbcjs.parseOnly);
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = `<svg>${[firstBars, nextBars].map((bars, line) => `
          <g class="abcjs-staff abcjs-l${line}"></g>
          ${bars.map((bar) => `<g class="abcjs-note abcjs-l${line} abcjs-mm${bar}"></g>
            <g class="abcjs-bar abcjs-l${line} abcjs-mm${bar}"></g>`).join('')}
        `).join('')}</svg>`;
        element.querySelectorAll<SVGGraphicsElement>('g').forEach((node) => {
          Object.defineProperty(node, 'getBBox', {
            value: () => ({ x: 24, y: node.classList.contains('abcjs-l0') ? 60 : 160, width: 300, height: 40 }),
          });
        });
      }
      return [{ getBpm: () => 120 }] as any;
    });

    const { container } = render(<SheetMusicView abcCode={`X:1\nM:4/4\nL:1/4\nK:C\n${music}`} />);
    expect.soft(container.querySelector('.chorale-line-measure-number.abcjs-l0')).toBeNull();
    const label = container.querySelector('.chorale-line-measure-number.abcjs-l1');
    expect(label?.textContent).toBe(expected);
    expect(label?.getAttribute('data-measure')).toBe(expected);
  });

  it('shifts the complete above-staff content stack without moving below-staff text', () => {
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = `
          <svg>
            <g class="abcjs-staff abcjs-l0 abcjs-v0"></g>
            <g class="abcjs-tempo abcjs-l0 abcjs-v0" data-position="tempo">
              <text class="abcjs-tempo abcjs-l0 abcjs-v0">Andante</text>
            </g>
            <text class="abcjs-chord abcjs-l0 abcjs-v0" data-position="chord">Cmaj7</text>
            <text class="abcjs-annotation abcjs-l0 abcjs-v0" data-position="above">dolce</text>
            <text class="abcjs-annotation abcjs-l0 abcjs-v0" data-position="below">legato</text>
          </svg>
        `;
        const staff = element.querySelector<SVGGraphicsElement>('.abcjs-staff')!;
        Object.defineProperty(staff, 'getBBox', {
          value: () => ({ x: 20, y: 100, width: 300, height: 40 }),
        });
        const tempo = element.querySelector<SVGGraphicsElement>('[data-position="tempo"]')!;
        Object.defineProperty(tempo, 'getBBox', {
          value: () => ({ x: 80, y: 45, width: 80, height: 16 }),
        });
        const chord = element.querySelector<SVGGraphicsElement>('[data-position="chord"]')!;
        Object.defineProperty(chord, 'getBBox', {
          value: () => ({ x: 80, y: 64, width: 50, height: 14 }),
        });
        const above = element.querySelector<SVGGraphicsElement>('[data-position="above"]')!;
        Object.defineProperty(above, 'getBBox', {
          value: () => ({ x: 80, y: 82, width: 40, height: 12 }),
        });
        const below = element.querySelector<SVGGraphicsElement>('[data-position="below"]')!;
        Object.defineProperty(below, 'getBBox', {
          value: () => ({ x: 80, y: 148, width: 40, height: 12 }),
        });
      }
      return [{ getBpm: () => 120 }] as any;
    });

    const { container } = render(<SheetMusicView abcCode={sampleAbc} />);

    expect(container.querySelector('[data-position="tempo"]')?.classList)
      .toContain('chorale-above-staff-content');
    expect(container.querySelector('[data-position="tempo"] text')?.classList)
      .not.toContain('chorale-above-staff-content');
    expect(container.querySelector('[data-position="chord"]')?.classList)
      .toContain('chorale-above-staff-content');
    expect(container.querySelector('[data-position="above"]')?.classList)
      .toContain('chorale-above-staff-content');
    expect(container.querySelector('[data-position="below"]')?.classList)
      .not.toContain('chorale-above-staff-content');
  });

  it('selects a measure from its full hit target on the first click', () => {
    const onSelectAnchor = vi.fn();
    const onPlayFromMeasure = vi.fn();
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = `
          <svg>
            <g class="abcjs-note abcjs-mm0"></g>
            <g class="abcjs-bar abcjs-mm0"></g>
            <g class="abcjs-note abcjs-mm1"></g>
            <g class="abcjs-bar abcjs-mm1"></g>
          </svg>
        `;
        element.querySelectorAll<SVGGraphicsElement>('.abcjs-mm0').forEach((node, index) => {
          Object.defineProperty(node, 'getBBox', {
            value: () => ({ x: 10 + index * 40, y: 20, width: 30, height: 24 }),
          });
        });
        element.querySelectorAll<SVGGraphicsElement>('.abcjs-mm1').forEach((node, index) => {
          Object.defineProperty(node, 'getBBox', {
            value: () => ({ x: 90 + index * 40, y: 20, width: 30, height: 24 }),
          });
        });
      }
      return [{ getBpm: () => 120 }] as any;
    });

    const { container } = render(
      <SheetMusicView abcCode={sampleAbc} onSelectAnchor={onSelectAnchor} onPlayFromMeasure={onPlayFromMeasure} />,
    );

    fireEvent.click(container.querySelector('[data-measure="2"]')!);
    expect(document.activeElement).toBe(container.querySelector('[data-measure="2"]'));
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    fireEvent.keyDown(document.activeElement!, { key: 'Enter', repeat: true });
    expect(onPlayFromMeasure).toHaveBeenCalledExactlyOnceWith(2);
    expect(onSelectAnchor).toHaveBeenCalledOnce();
    expect(onSelectAnchor).toHaveBeenCalledWith({
      startMeasure: 2,
      endMeasure: 2,
      abcOffset: undefined,
      label: 'm. 2',
      playbackFraction: 0.5,
    });

    fireEvent.click(container.querySelector('[data-measure="1"]')!, { shiftKey: true });
    expect(onSelectAnchor).toHaveBeenLastCalledWith({
      startMeasure: 1,
      endMeasure: 2,
      abcOffset: undefined,
      label: 'mm. 1–2',
      playbackFraction: 0,
    });

    fireEvent.click(container.querySelector('[data-measure="1"]')!);
    const secondMeasure = container.querySelector<SVGElement>('[data-measure="2"]')!;
    secondMeasure.focus();
    fireEvent.keyDown(secondMeasure, {
      key: 'Enter',
      shiftKey: true,
    });
    expect(onSelectAnchor).toHaveBeenLastCalledWith({
      startMeasure: 1,
      endMeasure: 2,
      abcOffset: undefined,
      label: 'mm. 1–2',
      playbackFraction: 0,
    });
    expect(document.activeElement).toBe(secondMeasure);
  });

  it('scales the score with a transform while a lightweight sizer owns layout dimensions', () => {
    const observers: ResizeObserverCallback[] = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    const { container, rerender, unmount } = render(
      <SheetMusicView abcCode={sampleAbc} zoom={150} onZoomChange={vi.fn()} />
    );

    const wrapper = container.querySelector<HTMLElement>('.sheet-zoom-wrapper')!;
    const sizer = container.querySelector<HTMLElement>('.sheet-zoom-sizer')!;
    Object.defineProperties(wrapper, {
      offsetWidth: { configurable: true, value: 1200 },
      offsetHeight: { configurable: true, value: 800 },
    });
    act(() => observers.forEach((observer) => observer([], {} as ResizeObserver)));

    expect(wrapper.style.zoom).toBe('');
    expect(wrapper.style.transform).toBe('scale(1.5)');
    expect(wrapper.getAttribute('data-score-zoom')).toBe('150');
    expect(wrapper.contains(container.querySelector('.sheet-notation-column'))).toBe(true);
    expect(wrapper.contains(container.querySelector('.annotation-rail'))).toBe(true);
    expect(sizer.style.width).toBe('1800px');
    expect(sizer.style.height).toBe('1200px');
    expect(sizer.dataset.measured).toBe('true');

    rerender(
      <SheetMusicView abcCode={sampleAbc} zoom={50} onZoomChange={vi.fn()} />
    );

    expect(wrapper.style.transform).toBe('scale(0.5)');
    expect(wrapper.getAttribute('data-score-zoom')).toBe('50');
    expect(sizer.style.width).toBe('600px');
    expect(sizer.style.height).toBe('400px');

    unmount();
    globalThis.ResizeObserver = OriginalResizeObserver;
  });

  it('keeps score zoom formula decoupled from interface page zoom', () => {
    const { container, rerender } = render(
      <SheetMusicView
        abcCode={sampleAbc}
        zoom={200}
        interfaceZoom={140}
        onZoomChange={vi.fn()}
      />
    );

    const wrapper = container.querySelector<HTMLElement>('.sheet-zoom-wrapper')!;
    const readScale = (el: HTMLElement) => {
      const match = el.style.transform.match(/^scale\(([^)]+)\)$/);
      return match ? Number(match[1]) : NaN;
    };
    expect(readScale(wrapper)).toBeCloseTo(200 / 140, 5);
    expect(wrapper.getAttribute('data-score-zoom')).toBe('200');
    expect(wrapper.getAttribute('data-interface-zoom')).toBe('140');

    rerender(
      <SheetMusicView
        abcCode={sampleAbc}
        zoom={50}
        interfaceZoom={140}
        onZoomChange={vi.fn()}
      />
    );
    expect(readScale(wrapper)).toBeCloseTo(50 / 140, 5);
    expect(wrapper.getAttribute('data-score-zoom')).toBe('50');
  });

  it('reserves side tracks only when range annotations need them, without replacing notation or selection', () => {
    const props = {
      abcCode: sampleAbc,
      activeAnchor: { startMeasure: 1, endMeasure: 1 },
      onSelectAnchor: vi.fn(),
    };
    const { container, rerender } = render(<SheetMusicView {...props} />);
    const paper = container.querySelector('#paper svg');
    const layout = container.querySelector<HTMLElement>('.sheet-annotation-layout')!;
    const rail = container.querySelector<HTMLElement>('.annotation-rail-viewport')!;
    const expectCompact = () => {
      expect(rail.hidden).toBe(true);
      expect(layout.style.getPropertyValue('--score-balance-width')).toBe('0px');
      expect(layout.style.getPropertyValue('--score-annotation-width')).toBe('0px');
      expect(layout.style.getPropertyValue('--score-scene-gap')).toBe('0rem');
      expect(container.querySelector('#paper svg')).toBe(paper);
      expect(props.onSelectAnchor).not.toHaveBeenCalled();
    };
    expectCompact();
    const chord = {
      ...sceneRangeNote, id: 'scene-chord', kind: 'chord' as const,
      chordSymbol: 'C', position: { measure: 1, offset: { numerator: 0, denominator: 1 } },
    };
    rerender(<SheetMusicView {...props} annotations={[chord]} />);
    expectCompact();
    rerender(<SheetMusicView {...props} annotations={[chord, sceneRangeNote]} />);
    expect(rail.hidden).toBe(false);
    expect(layout.style.getPropertyValue('--score-annotation-width')).toBe('24rem');
    expect(layout.style.getPropertyValue('--score-scene-gap')).toBe('0.5rem');
    expect(container.querySelector('#paper svg')).toBe(paper);
    rerender(<SheetMusicView {...props} annotations={[]} />);
    expectCompact();
  });

  it('returns focus to the sheet after deleting the last range annotation collapses its rail', async () => {
    const props = { abcCode: sampleAbc, onDeleteAnnotation: vi.fn() };
    const { container, rerender } = render(<SheetMusicView {...props} annotations={[sceneRangeNote]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit annotation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete annotation' }));
    expect(props.onDeleteAnnotation).toHaveBeenCalledWith(sceneRangeNote.id);
    rerender(<SheetMusicView {...props} annotations={[]} />);
    await act(async () => {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    });
    expect(container.querySelector<HTMLElement>('.annotation-rail-viewport')?.hidden).toBe(true);
    expect(document.activeElement).toBe(container.querySelector('#paper'));
  });

  it('projects viewport and zoom changes into the score scene grid tracks', () => {
    const observers: Array<{
      callback: ResizeObserverCallback;
      targets: Element[];
    }> = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      readonly targets: Element[] = [];

      constructor(callback: ResizeObserverCallback) {
        observers.push({ callback, targets: this.targets });
      }

      observe(target: Element) {
        this.targets.push(target);
      }

      unobserve() {}
      disconnect() {}
    };

    const { container, rerender, unmount } = render(
      <SheetMusicView abcCode={sampleAbc} annotations={[sceneRangeNote]} zoom={100} onZoomChange={vi.fn()} />,
    );
    const viewport = container.querySelector<HTMLElement>('.sheet-viewport')!;
    const layout = container.querySelector<HTMLElement>('.sheet-annotation-layout')!;
    const viewportObserver = observers.find(({ targets }) => targets.includes(viewport));
    expect(viewportObserver).toBeDefined();

    const resizeViewport = (width: number) => {
      act(() => viewportObserver!.callback([{
        contentRect: { width },
      } as ResizeObserverEntry], {} as ResizeObserver));
    };

    resizeViewport(1_552);
    expect(layout.style.getPropertyValue('--score-notation-width')).toBe('48rem');
    expect(layout.style.getPropertyValue('--score-scene-gap')).toBe('0.5rem');
    expect(layout.style.getPropertyValue('--score-balance-width')).toBe('384px');
    expect(layout.style.getPropertyValue('--score-annotation-width')).toBe('384px');

    resizeViewport(1_168);
    expect(layout.style.getPropertyValue('--score-balance-width')).toBe('0px');
    expect(layout.style.getPropertyValue('--score-annotation-width')).toBe('384px');

    resizeViewport(1_088);
    expect(layout.style.getPropertyValue('--score-balance-width')).toBe('0px');
    expect(layout.style.getPropertyValue('--score-annotation-width')).toBe('304px');

    resizeViewport(1_024);
    expect(layout.style.getPropertyValue('--score-annotation-width')).toBe('256px');

    resizeViewport(1_552);
    rerender(
      <SheetMusicView abcCode={sampleAbc} annotations={[sceneRangeNote]} zoom={200} onZoomChange={vi.fn()} />,
    );
    expect(layout.style.getPropertyValue('--score-balance-width')).toBe('0px');
    expect(layout.style.getPropertyValue('--score-annotation-width')).toBe('256px');

    resizeViewport(1_000);
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 667 });
    rerender(
      <SheetMusicView
        abcCode={sampleAbc}
        annotations={[sceneRangeNote]}
        zoom={100}
        interfaceZoom={150}
        onZoomChange={vi.fn()}
      />,
    );
    expect(layout.style.getPropertyValue('--score-balance-width')).toBe('0px');
    expect(layout.style.getPropertyValue('--score-annotation-width')).toBe('256px');

    unmount();
    globalThis.ResizeObserver = OriginalResizeObserver;
  });

  it('preserves the viewport center arithmetically without replacing the score SVG', () => {
    const observers: ResizeObserverCallback[] = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    const { container, rerender, unmount } = render(
      <SheetMusicView abcCode={sampleAbc} zoom={100} onZoomChange={vi.fn()} />
    );
    const scene = container.querySelector<HTMLElement>('.sheet-zoom-wrapper')!;
    const viewport = container.querySelector<HTMLElement>('.sheet-viewport')!;
    const scoreSvg = container.querySelector('#paper svg');
    Object.defineProperties(scene, {
      offsetWidth: { configurable: true, value: 1200 },
      offsetHeight: { configurable: true, value: 800 },
    });
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 800 });
    act(() => observers.forEach((observer) => observer([], {} as ResizeObserver)));
    viewport.scrollLeft = 200;

    rerender(
      <SheetMusicView abcCode={sampleAbc} zoom={200} onZoomChange={vi.fn()} />
    );

    expect(viewport.scrollLeft).toBe(800);
    expect(container.querySelector('#paper svg')).toBe(scoreSvg);

    unmount();
    globalThis.ResizeObserver = OriginalResizeObserver;
  });

  it('triggers onZoomChange on ctrl+wheel scroll gesture without page zoom', () => {
    const onZoomChange = vi.fn();
    const frames: FrameRequestCallback[] = [];
    const frameSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const { container, unmount } = render(
      <SheetMusicView abcCode={sampleAbc} zoom={100} onZoomChange={onZoomChange} />
    );

    const card = container.querySelector('.sheet-music-card')!;
    const wheelEvent = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -100,
    });

    fireEvent(card, wheelEvent);
    fireEvent(card, new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -100,
    }));
    expect(onZoomChange).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
    act(() => frames[0](0));
    expect(onZoomChange).toHaveBeenCalledTimes(1);
    expect(onZoomChange).toHaveBeenCalledWith(120);
    expect(wheelEvent.defaultPrevented).toBe(true);

    unmount();
    frameSpy.mockRestore();
  });

  it('selects the measure occurrence in the playhead current repeat pass', () => {
    const onSelectAnchor = vi.fn();
    const repeatedAbc = 'X:1\nT:Repeats\nM:4/4\nL:1/4\nK:C\n|: C D E F | G A B c :|';
    vi.mocked(abcjs.renderAbc).mockImplementationOnce(() => [{
      getBpm: () => 120,
      getTotalTime: () => 8,
      setTiming: vi.fn(),
      noteTimings: [
        { type: 'event', milliseconds: 0, measureNumber: 0, measureStart: true },
        { type: 'event', milliseconds: 2_000, measureNumber: 1, measureStart: true },
        { type: 'event', milliseconds: 4_000, measureNumber: 0, measureStart: true },
        { type: 'event', milliseconds: 6_000, measureNumber: 1, measureStart: true },
        { type: 'end', milliseconds: 8_000 },
      ],
    }] as any);

    const { container } = render(
      <SheetMusicView
        abcCode={repeatedAbc}
        onSelectAnchor={onSelectAnchor}
        getPlaybackPosition={() => ({ currentSeconds: 6.1, isPlaying: true })}
      />,
    );

    // Trigger clickListener on measure 2 (abcjs-mm1)
    const options = vi.mocked(abcjs.renderAbc).mock.calls.slice(-1)[0][2] as any;
    options.clickListener(
      { startChar: 37 },
      0,
      'abcjs-note abcjs-mm1',
      { measure: 1 },
    );

    expect(onSelectAnchor).toHaveBeenCalledWith(
      expect.objectContaining({
        startMeasure: 2,
        endMeasure: 2,
        abcOffset: 37,
        label: 'm. 2',
        playbackSeconds: 6,
        playbackFraction: 0.75,
      }),
    );

    fireEvent.click(container.querySelector('.abcjs-paper-container')!, { shiftKey: true });
    options.clickListener(
      { startChar: 30 },
      0,
      'abcjs-note abcjs-mm0',
      { measure: 0 },
    );
    expect(onSelectAnchor).toHaveBeenLastCalledWith(expect.objectContaining({
      startMeasure: 1,
      endMeasure: 2,
      abcOffset: 30,
      label: 'mm. 1–2',
      playbackSeconds: 4,
      playbackFraction: 0.5,
    }));
  });

  it('resolves annotation selections to the start of the current repeat pass', () => {
    const onSelectAnchor = vi.fn();
    const voiceLeadingAnnotation = {
      id: 'voice-leading-repeat',
      kind: 'voice-leading' as const,
      span: { startMeasure: 2, endMeasure: 3 },
      label: 'Repeated motion',
      body: 'The upper parts move together in the repeated phrase.',
      source: 'assistant' as const,
      createdAt: '2026-08-15T00:00:00.000Z',
      updatedAt: '2026-08-15T00:00:00.000Z',
    };
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = `
          <svg>
            <g class="abcjs-note abcjs-mm0"></g>
            <g class="abcjs-bar abcjs-mm0"></g>
            <g class="abcjs-note abcjs-mm1"></g>
            <g class="abcjs-bar abcjs-mm1"></g>
          </svg>
        `;
        element.querySelectorAll<SVGGraphicsElement>('[class*="abcjs-mm"]').forEach((node, index) => {
          Object.defineProperty(node, 'getBBox', {
            value: () => ({ x: 10 + index * 40, y: 20, width: 30, height: 24 }),
          });
        });
      }
      return [{
        getBpm: () => 120,
        getTotalTime: () => 8,
        setTiming: vi.fn(),
        noteTimings: [
          { type: 'event', milliseconds: 0, measureNumber: 0, measureStart: true },
          { type: 'event', milliseconds: 2_000, measureNumber: 1, measureStart: true },
          { type: 'event', milliseconds: 4_000, measureNumber: 0, measureStart: true },
          { type: 'event', milliseconds: 6_000, measureNumber: 1, measureStart: true },
          { type: 'end', milliseconds: 8_000 },
        ],
      }] as any;
    });

    render(
      <SheetMusicView
        abcCode={sampleAbc}
        annotations={[voiceLeadingAnnotation]}
        onSelectAnchor={onSelectAnchor}
        getPlaybackPosition={() => ({ currentSeconds: 6.1, isPlaying: false })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Repeated motion/i }));

    expect(onSelectAnchor).toHaveBeenLastCalledWith({
      startMeasure: 2,
      endMeasure: 3,
      label: 'mm. 2–3',
      playbackSeconds: 6,
      playbackFraction: 0.75,
    });
  });

  it('resolves linked ranges in the current repeat pass, then scrolls and focuses the start', () => {
    const onSelectAnchor = vi.fn();
    const getPlaybackPosition = () => ({ currentSeconds: 6.1, isPlaying: false });
    vi.mocked(abcjs.renderAbc).mockImplementationOnce((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = `
          <svg>
            <g class="abcjs-note abcjs-mm0"></g>
            <g class="abcjs-bar abcjs-mm0"></g>
            <g class="abcjs-note abcjs-mm1"></g>
            <g class="abcjs-bar abcjs-mm1"></g>
          </svg>
        `;
        element.querySelectorAll<SVGGraphicsElement>('[class*="abcjs-mm"]').forEach((node, index) => {
          Object.defineProperty(node, 'getBBox', {
            value: () => ({ x: 10 + index * 40, y: 20, width: 30, height: 24 }),
          });
        });
      }
      return [{
        getBpm: () => 120,
        getTotalTime: () => 8,
        setTiming: vi.fn(),
        noteTimings: [
          { type: 'event', milliseconds: 0, measureNumber: 0, measureStart: true },
          { type: 'event', milliseconds: 2_000, measureNumber: 1, measureStart: true },
          { type: 'event', milliseconds: 4_000, measureNumber: 0, measureStart: true },
          { type: 'event', milliseconds: 6_000, measureNumber: 1, measureStart: true },
          { type: 'end', milliseconds: 8_000 },
        ],
      }] as any;
    });

    const { container, rerender } = render(
      <SheetMusicView
        abcCode={sampleAbc}
        onSelectAnchor={onSelectAnchor}
        getPlaybackPosition={getPlaybackPosition}
      />,
    );
    const firstMeasure = container.querySelector<SVGElement>('[data-measure="1"]')!;
    const scrollIntoView = vi.fn();
    Object.defineProperty(firstMeasure, 'scrollIntoView', { value: scrollIntoView });

    rerender(
      <SheetMusicView
        abcCode={sampleAbc}
        navigationAnchor={{ startMeasure: 1, endMeasure: 2 }}
        onSelectAnchor={onSelectAnchor}
        getPlaybackPosition={getPlaybackPosition}
      />,
    );

    expect(onSelectAnchor).toHaveBeenLastCalledWith({
      startMeasure: 1,
      endMeasure: 2,
      label: 'mm. 1–2',
      playbackSeconds: 4,
      playbackFraction: 0.5,
    });
    expect(scrollIntoView).toHaveBeenCalledWith({
      behavior: 'smooth',
      block: 'center',
      inline: 'nearest',
    });
    expect(document.activeElement).toBe(firstMeasure);
    expect(getPlaybackPosition().isPlaying).toBe(false);
  });

  it('follows editor focus independently of range selection and leaves the typing cursor in ABC', () => {
    vi.mocked(abcjs.renderAbc).mockImplementation((element) => {
      if (element && typeof element !== 'string') {
        element.innerHTML = '<svg><g class="abcjs-note abcjs-mm0"></g><g class="abcjs-bar abcjs-mm0"></g><g class="abcjs-note abcjs-mm1"></g><g class="abcjs-bar abcjs-mm1"></g></svg>';
        element.querySelectorAll<SVGGraphicsElement>('[class*="abcjs-mm"]').forEach((node, index) => {
          Object.defineProperty(node, 'getBBox', { value: () => ({ x: 10 + index * 40, y: 20, width: 30, height: 24 }) });
        });
      }
      return [{ getBpm: () => 120 }] as any;
    });
    const onSelectAnchor = vi.fn();
    const anchor = { startMeasure: 1, endMeasure: 2 };
    const view = render(<><input aria-label="ABC typing cursor" /><SheetMusicView abcCode={sampleAbc} activeAnchor={anchor} onSelectAnchor={onSelectAnchor} /></>);
    const input = screen.getByRole('textbox', { name: 'ABC typing cursor' });
    input.focus();
    const target = view.container.querySelector<SVGElement>('.abcjs-measure-hit-area[data-measure="2"]')!;
    const scrollIntoView = vi.fn();
    Object.defineProperty(target, 'scrollIntoView', { configurable: true, value: scrollIntoView });
    view.rerender(<><input aria-label="ABC typing cursor" /><SheetMusicView abcCode={sampleAbc} activeAnchor={anchor} editorFocusMeasure={2} onSelectAnchor={onSelectAnchor} /></>);
    expect(target.classList.contains('is-editor-focused')).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    expect(document.activeElement).toBe(input);
    expect(onSelectAnchor).not.toHaveBeenCalled();
    expect(view.container.querySelectorAll('[aria-pressed="true"].abcjs-measure-hit-area')).toHaveLength(2);
    // A score rebuild must restore the cue on the new SVG.
    view.rerender(<><input aria-label="ABC typing cursor" /><SheetMusicView abcCode={sampleAbc} revision={1} activeAnchor={anchor} editorFocusMeasure={2} onSelectAnchor={onSelectAnchor} /></>);
    expect(view.container.querySelector('.abcjs-measure-hit-area.is-editor-focused')?.getAttribute('data-measure')).toBe('2');
    view.rerender(<><input aria-label="ABC typing cursor" /><SheetMusicView abcCode={sampleAbc} revision={1} activeAnchor={anchor} editorFocusMeasure={null} onSelectAnchor={onSelectAnchor} /></>);
    expect(view.container.querySelector('.is-editor-focused')).toBeNull();
  });

  it('renders optional header inside the zoom wrapper notation column so title and score zoom together', () => {
    const { container } = render(
      <SheetMusicView
        abcCode={sampleAbc}
        header={<div data-testid="test-score-header">Score Title & Metadata</div>}
      />,
    );

    const header = container.querySelector('[data-testid="test-score-header"]');
    expect(header).not.toBeNull();
    expect(header?.closest('.sheet-notation-column')).not.toBeNull();
    expect(header?.closest('.sheet-zoom-wrapper')).not.toBeNull();
  });

  it('does not render or reserve a drafting toolbar on the score surface', () => {
    const { container } = render(
      <SheetMusicView
        abcCode={sampleAbc}
        activeAnchor={{ startMeasure: 1, endMeasure: 1 }}
      />,
    );

    expect(container.querySelector('.measure-drafting-toolbar')).toBeNull();
    expect(container.querySelector('.measure-drafting-toolbar-anchor')).toBeNull();
    const balance = container.querySelector('.sheet-layout-balance');
    expect(balance).not.toBeNull();
    expect(balance?.children.length).toBe(0);
  });
});
