import { printScoreHtml } from '../../packages/score/src/print/browser.js';
import type {
  ChoraleFilesBridge,
  SavePdfFileRequest,
  SavePdfFileResult,
  SaveTextFileRequest,
  SaveTextFileResult,
} from '../types/fileBridge';

export type {
  ChoraleFilesBridge,
  SavePdfFileRequest,
  SavePdfFileResult,
  SaveTextFileRequest,
  SaveTextFileResult,
};

export const saveTextFile = async (
  request: SaveTextFileRequest,
  mimeType = 'application/vnd.recordare.musicxml+xml',
): Promise<SaveTextFileResult> => {
  const bridge: ChoraleFilesBridge | undefined = window.choraleFiles;
  if (bridge) {
    return bridge.saveTextFile(request);
  }

  const blob = new Blob([request.contents], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = request.suggestedName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
  return { saved: true };
};

export const saveBinaryFile = async (request: {
  suggestedName: string;
  blob: Blob;
}): Promise<SaveTextFileResult> => {
  const url = URL.createObjectURL(request.blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = request.suggestedName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
  return { saved: true };
};

export const savePdfFile = async (
  request: SavePdfFileRequest,
): Promise<SavePdfFileResult> => {
  const bridge: ChoraleFilesBridge | undefined = window.choraleFiles;
  if (bridge && typeof bridge.savePdfFile === 'function') {
    return bridge.savePdfFile(request);
  }


  return printScoreHtml(request.html) ? { saved: false, initiated: true } : { saved: false };
};
