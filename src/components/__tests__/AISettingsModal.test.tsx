import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AIProviderState } from '../../agent/useAIProviders';
import { AISettingsModal } from '../AISettingsModal';
import { HALL_KEY, STUDIO_ACCENT_KEY, THEME_KEY } from '../../utils/appearance';

const zoomProps = {
  interfaceZoom: 100,
  onInterfaceZoomChange: vi.fn(),
};

const makeAIState = (overrides: Partial<AIProviderState> = {}): AIProviderState => ({
  desktopAvailable: true,
  loading: false,
  connections: [],
  selection: null,
  modelsByConnection: {},
  oauth: null,
  error: null,
  reload: vi.fn(),
  saveConnection: vi.fn(async (input) => ({
    id: 'saved-connection',
    name: input.name,
    kind: input.kind,
    authType: 'api-key' as const,
    persistence: 'encrypted' as const,
    status: 'ready' as const,
  })),
  deleteConnection: vi.fn(),
  refreshModels: vi.fn(),
  setSelection: vi.fn(),
  openTraceDirectory: vi.fn(async () => undefined),
  startCodexLogin: vi.fn(),
  cancelCodexLogin: vi.fn(),
  ...overrides,
});

describe('AISettingsModal', () => {
  it('exposes desktop theme and color choices and preserves them across tab changes and reopening', () => {
    const props = { open: true, onClose: () => {}, ai: makeAIState(), ...zoomProps };
    window.localStorage.setItem(THEME_KEY, 'recital');
    window.localStorage.setItem(HALL_KEY, 'charcoal');
    window.localStorage.setItem(STUDIO_ACCENT_KEY, 'linen');
    try {
      const view = render(<AISettingsModal {...props} />);
      fireEvent.click(screen.getByRole('tab', { name: 'Appearance' }));
      fireEvent.click(screen.getByRole('radio', { name: 'Walnut' }));
      expect(document.documentElement.dataset.hall).toBe('walnut');
      expect(window.localStorage.getItem(HALL_KEY)).toBe('walnut');
      fireEvent.click(screen.getByRole('radio', { name: /Studio/ }));
      expect(screen.queryByRole('group', { name: 'Hall color' })).toBeNull();
      expect(screen.getByRole('group', { name: 'Accent color' })).toBeDefined();
      for (const accent of ['Linen', 'Sage', 'Clay', 'Lavender']) {
        fireEvent.click(screen.getByRole('radio', { name: accent }));
        expect(document.documentElement.dataset.studioAccent).toBe(accent.toLowerCase());
        expect(window.localStorage.getItem(STUDIO_ACCENT_KEY)).toBe(accent.toLowerCase());
      }
      fireEvent.click(screen.getByRole('tab', { name: 'API providers' }));
      fireEvent.click(screen.getByRole('tab', { name: 'Appearance' }));
      expect((screen.getByRole('radio', { name: 'Lavender' }) as HTMLInputElement).checked).toBe(true);
      fireEvent.click(screen.getByRole('radio', { name: /Recital/ }));
      expect((screen.getByRole('radio', { name: 'Walnut' }) as HTMLInputElement).checked).toBe(true);
      view.unmount();
      render(<AISettingsModal {...props} />);
      fireEvent.click(screen.getByRole('tab', { name: 'Appearance' }));
      expect((screen.getByRole('radio', { name: 'Walnut' }) as HTMLInputElement).checked).toBe(true);
      fireEvent.click(screen.getByRole('radio', { name: /Studio/ }));
      expect((screen.getByRole('radio', { name: 'Lavender' }) as HTMLInputElement).checked).toBe(true);
    } finally {
      for (const key of [THEME_KEY, HALL_KEY, STUDIO_ACCENT_KEY]) window.localStorage.removeItem(key);
      delete document.documentElement.dataset.theme;
      delete document.documentElement.dataset.hall;
      delete document.documentElement.dataset.studioAccent;
    }
  });

  it('opens Integration directly and honors another menu request while settings is already open', () => {
    const props = { open: true, initialTab: 'integration' as const, onClose: () => {}, ai: makeAIState(), ...zoomProps };
    const { rerender } = render(<AISettingsModal {...props} settingsRequestId={1} />);
    expect(screen.getByRole('tabpanel', { name: 'Integration' })).toBeDefined();
    fireEvent.click(screen.getByRole('tab', { name: 'API providers' }));
    expect(screen.getByRole('tabpanel', { name: 'API providers' })).toBeDefined();
    rerender(<AISettingsModal {...props} settingsRequestId={2} />);
    expect(screen.getByRole('tabpanel', { name: 'Integration' })).toBeDefined();
  });

  it('shows desktop-required state without exposing provider forms in a browser', () => {
    render(
      <AISettingsModal
        open
        onClose={() => undefined}
        ai={makeAIState({ desktopAvailable: false })}
        {...zoomProps}
      />,
    );

    expect(screen.getByText('AI providers require the Chorale desktop app')).toBeDefined();
    expect(screen.queryByLabelText('API key')).toBeNull();
  });

  it('offers all provider types and saves an API-key connection', async () => {
    const ai = makeAIState();
    render(<AISettingsModal open onClose={() => undefined} ai={ai} {...zoomProps} />);

    const provider = screen.getByLabelText('Provider');
    expect([...provider.querySelectorAll('option')].map((option) => option.textContent)).toEqual([
      'OpenAI Codex',
      'OpenAI API',
      'Claude API',
      'Gemini API',
      'OpenRouter',
      'Custom OpenAI-compatible',
    ]);
    fireEvent.change(screen.getByLabelText('Connection name'), {
      target: { value: 'Team OpenAI' },
    });
    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: 'sk-renderer-transient' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save & test' }));

    await waitFor(() => expect(ai.saveConnection).toHaveBeenCalledWith({
      id: undefined,
      name: 'Team OpenAI',
      kind: 'openai',
      apiKey: 'sk-renderer-transient',
      baseUrl: undefined,
      headers: undefined,
      clearHeaders: false,
    }));
    expect(await screen.findByText('Connection saved and model access verified.')).toBeDefined();
  });

  it('can explicitly remove all saved custom headers', async () => {
    const connection = {
      id: 'custom-connection',
      name: 'Custom endpoint',
      kind: 'custom' as const,
      baseUrl: 'https://api.example.com/v1',
      authType: 'api-key' as const,
      persistence: 'encrypted' as const,
      status: 'ready' as const,
    };
    const ai = makeAIState({ connections: [connection] });
    render(<AISettingsModal open onClose={() => undefined} ai={ai} {...zoomProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByLabelText('Remove all saved custom headers'));
    fireEvent.click(screen.getByRole('button', { name: 'Save & test' }));

    await waitFor(() => expect(ai.saveConnection).toHaveBeenCalledWith({
      id: connection.id,
      name: connection.name,
      kind: connection.kind,
      apiKey: undefined,
      baseUrl: connection.baseUrl,
      headers: undefined,
      clearHeaders: true,
    }));
  });

  it('moves focus into the dialog, closes on Escape, and restores focus', () => {
    const trigger = document.createElement('button');
    trigger.textContent = 'Settings trigger';
    document.body.append(trigger);
    trigger.focus();
    const onClose = vi.fn();
    const { unmount } = render(
      <AISettingsModal open onClose={onClose} ai={makeAIState()} {...zoomProps} />,
    );

    expect(screen.getByLabelText('Close settings')).toBe(document.activeElement);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    unmount();
    expect(trigger).toBe(document.activeElement);
    trigger.remove();
  });

  it('switches between provider, appearance, and about tabs', () => {
    const onInterfaceZoomChange = vi.fn();
    render(
      <AISettingsModal
        open
        onClose={() => undefined}
        ai={makeAIState()}
        interfaceZoom={130}
        onInterfaceZoomChange={onInterfaceZoomChange}
      />,
    );

    expect(screen.getByRole('tab', { name: 'API providers' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Appearance' }));
    expect(screen.getByText('130%')).toBeDefined();
    fireEvent.change(screen.getByLabelText('Interface scale'), { target: { value: '150' } });
    expect(onInterfaceZoomChange).toHaveBeenCalledWith(150);

    fireEvent.click(screen.getByRole('tab', { name: 'About' }));
    expect(screen.getAllByText('Chorale')).toHaveLength(2);
    expect(screen.getByText('Release')).toBeDefined();
    expect(screen.getByText(/^v\d+\.\d+\.\d+$/)).toBeDefined();
  });

  it('opens the desktop JSONL trace folder without exposing implementation paths', async () => {
    const ai = makeAIState();
    render(<AISettingsModal open onClose={() => undefined} ai={ai} {...zoomProps} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Agent traces' }));
    expect(screen.queryByText(/\.tsx?$/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open agent trace folder' }));

    await waitFor(() => expect(ai.openTraceDirectory).toHaveBeenCalledOnce());
    expect(screen.getByText('Opened the agent trace folder.')).toBeDefined();
  });

  it('keeps every settings section inside the same dialog frame', () => {
    render(
      <AISettingsModal
        open
        onClose={() => undefined}
        ai={makeAIState()}
        {...zoomProps}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: 'Settings' });
    const content = dialog.querySelector('.ai-settings-content');
    expect(screen.getByRole('tabpanel').parentElement).toBe(content);

    fireEvent.click(screen.getByRole('tab', { name: 'Appearance' }));
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBe(dialog);
    expect(screen.getByRole('tabpanel').parentElement).toBe(content);

    fireEvent.click(screen.getByRole('tab', { name: 'About' }));
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBe(dialog);
    expect(screen.getByRole('tabpanel').parentElement).toBe(content);
  });

  it('uses vertical tabs and supports arrow-key navigation', () => {
    render(
      <AISettingsModal
        open
        onClose={() => undefined}
        ai={makeAIState()}
        {...zoomProps}
      />,
    );
    const tablist = screen.getByRole('tablist', { name: 'Settings sections' });
    const providers = screen.getByRole('tab', { name: 'API providers' });

    expect(tablist.getAttribute('aria-orientation')).toBe('vertical');
    fireEvent.keyDown(providers, { key: 'ArrowDown' });
    expect(screen.getByRole('tab', { name: 'Integration' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Integration' }), { key: 'ArrowDown' });
    expect(screen.getByRole('tab', { name: 'Appearance' }).getAttribute('aria-selected')).toBe('true');
  });
});
