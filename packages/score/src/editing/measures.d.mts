export function sliceMeasureRange(
  abcSource: string,
  startMeasure: number,
  endMeasure: number,
  voiceId?: string | null,
): { headers: string; selectedAbc: string; measureCount: number };
export function insertMeasures(
  abcSource: string,
  targetMeasure: number,
  position?: 'before' | 'after',
  count?: number,
  abcContent?: string,
): string;
export function deleteMeasures(abcSource: string, startMeasure: number, endMeasure: number): string;
export function replaceMeasures(abcSource: string, startMeasure: number, endMeasure: number, replacementAbc: string): string;
