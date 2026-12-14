import path from 'node:path';
import type { MagpieModel } from '../../shared/magpie/types';
import { sharedWorkerPool } from '../libs/workerPool';
let running = false;
/** One catalog parse at a time, executed on the shared bounded worker pool (<= 2 workers). */
export async function parseMagpieCatalog(
  bytes: ArrayBuffer,
  signal: AbortSignal,
): Promise<MagpieModel[]> {
  signal.throwIfAborted();
  if (bytes.byteLength > 2_000_000) throw new Error('Model catalog exceeds size limit');
  if (running) throw new Error('Model catalog parsing is busy');
  running = true;
  try {
    const result = await sharedWorkerPool.run<{ models?: MagpieModel[]; runMs?: number }>({
      workerPath: path.join(__dirname, 'catalogWorker.js'),
      workerData: { bytes },
      transferList: [bytes],
      timeoutMs: 10_000,
      signal,
      messages: {
        cancelled: 'Model catalog read cancelled',
        timedOut: 'Model catalog parsing timed out',
        failed: 'Model catalog worker failed',
        exited: 'Model catalog worker exited',
      },
    });
    if (!Array.isArray(result?.models)) throw new Error('Invalid model catalog');
    console.debug(`[Magpie] catalog ran ${Math.round(result.runMs ?? 0)} ms`);
    return result.models;
  } finally {
    running = false;
  }
}
export async function readBoundedCatalog(
  response: Response,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  const length = Number(response.headers.get('content-length'));
  if (length > 2_000_000) {
    await response.body?.cancel();
    throw new Error('Model catalog exceeds size limit');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty model catalog');
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 2_000_000) throw new Error('Model catalog exceeds size limit');
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel();
  }
  const buffer = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return buffer.buffer;
}
