import path from 'node:path';

import { sharedWorkerPool } from '../libs/workerPool';
import { DOCUMENT_MAX_CHARACTERS } from './constants';

interface OfficeDocument {
  format: string | null;
  text: string;
  markdownCharacters: number;
}

export async function readOfficeDocument(
  filePath: string,
  signal: AbortSignal,
  workerPath = path.join(__dirname, 'documentWorker.js'),
): Promise<OfficeDocument> {
  signal.throwIfAborted();
  const result = await sharedWorkerPool.run<Partial<OfficeDocument> & { error?: string }>({
    workerPath,
    workerData: filePath,
    signal,
    messages: {
      cancelled: 'Document conversion cancelled or timed out.',
      exited: 'Document worker exited before returning a result.',
    },
  });
  if (
    result &&
    (result.format === null ||
      (typeof result.format === 'string' && result.format.length <= 64)) &&
    typeof result.text === 'string' &&
    result.text.length <= DOCUMENT_MAX_CHARACTERS &&
    typeof result.markdownCharacters === 'number' &&
    Number.isSafeInteger(result.markdownCharacters) &&
    result.markdownCharacters >= result.text.length
  ) {
    return {
      format: result.format,
      text: result.text,
      markdownCharacters: result.markdownCharacters,
    };
  }
  throw new Error(result?.error || 'Invalid document worker response.');
}
