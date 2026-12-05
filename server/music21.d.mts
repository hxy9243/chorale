export function resolveMusic21Python(options?: {
  signal?: AbortSignal;
}): Promise<Record<string, unknown>>;

export function analyzeHarmonyWithMusic21(payload: {
  abcSource: string;
  startMeasure?: number;
  endMeasure?: number;
}, options?: {
  signal?: AbortSignal;
  timeoutMs?: number;
  runtime?: unknown;
}): Promise<Record<string, unknown>>;
