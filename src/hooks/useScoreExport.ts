import { useCallback, useState } from 'react';
import { exportToMusicXml } from '@chorale/score/musicxml';
import { generateScorePdfHtml } from '@chorale/score/print';
import { renderScoreToWav } from '@chorale/score/audio';
import { ScoreExportError, suggestExportFileName } from '../music/musicXmlExport';
import { saveBinaryFile, savePdfFile, saveTextFile } from '../utils/fileSave';
import type { FileDocument } from '../types/document';

export type ScoreExportFormat = 'abc' | 'musicxml' | 'pdf' | 'audio' | 'video';

export type ScoreExportStatus = 'idle' | 'exporting' | 'success' | 'error';

export type ScoreExportState = Readonly<{
  status: ScoreExportStatus;
  message: string | null;
}>;

const INITIAL_STATE: ScoreExportState = { status: 'idle', message: null };

export const useScoreExport = () => {
  const [state, setState] = useState<ScoreExportState>(INITIAL_STATE);

  const exportDocument = useCallback(async (
    document: FileDocument,
    format: ScoreExportFormat = 'musicxml',
  ) => {
    setState({ status: 'exporting', message: null });
    try {
      const extension = format === 'audio' ? 'wav' : format;
      const suggestedName = suggestExportFileName(document.name, extension);
      let result: { saved: boolean; path?: string };

      if (format === 'abc') {
        if (!document.abcSource.trim()) {
          throw new ScoreExportError('The score is empty — nothing to export.');
        }
        result = await saveTextFile(
          { suggestedName, contents: document.abcSource },
          'text/vnd.abc;charset=utf-8',
        );
      } else if (format === 'pdf') {
        const html = generateScorePdfHtml({
          abcSource: document.abcSource,
          fallbackTitle: document.scoreInfo?.title || document.name,
          composer: document.scoreInfo?.composer,
          scoreInfo: document.scoreInfo,
          annotations: document.annotations ?? [],
        });

        result = await savePdfFile({ suggestedName, html, landscape: false });
      } else if (format === 'audio') {
        const blob = await renderScoreToWav(document.abcSource);
        result = await saveBinaryFile({ suggestedName, blob });
      } else {
        const contents = exportToMusicXml({
          abcSource: document.abcSource,
          fallbackTitle: document.scoreInfo?.title || document.name,
        });
        result = await saveTextFile({ suggestedName, contents });
      }


      if (result.saved) {
        setState({ status: 'success', message: result.path ?? suggestedName });
      } else {
        setState(INITIAL_STATE);
      }
      return result;
    } catch (error) {
      setState({
        status: 'error',
        message: error instanceof Error ? error.message : 'Export failed.',
      });
      return { saved: false };
    }
  }, []);

  const dismissStatus = useCallback(() => setState(INITIAL_STATE), []);

  return { exportState: state, exportDocument, dismissStatus };
};

