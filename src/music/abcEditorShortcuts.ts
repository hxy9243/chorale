export const ABC_MEASURE_SHORTCUTS = [
  ['Ctrl/Cmd+Space', 'suggestions'],
  ['↑/↓', 'voice'],
  ['Shift+←/→', 'measure'],
  ['Ctrl/Cmd+Shift+←/→', 'select measures'],
  ['Enter', 'preview/stop'],
  ['Space', 'edit'],
] as const;

export const MEASURE_SHORTCUTS = ABC_MEASURE_SHORTCUTS.map(([keys, action]) => `${keys}: ${action}`).join('\n');
