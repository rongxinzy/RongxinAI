import fs from 'node:fs';
import path from 'node:path';

import { sharedWorkerPool } from './workerPool';

/** Defaults for the shared streaming file hash worker. */
const FILE_HASHER_LIMITS = {
  MaxBytes: 512 * 1024 * 1024,
  TimeoutMs: 120_000,
  MaxPathLength: 4096,
} as const;

type HasherOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Upper bound accepted by the worker; callers with larger files raise it. */
  maxBytes?: number;
  /** Compiled worker path; tests inject the tsc output. */
  workerPath?: string;
};

export function sha256FileStream(filePath: string, options?: HasherOptions): Promise<string> {
  return hashFileStream(filePath, 'sha256', options);
}

export async function hashFileStream(
  filePath: string,
  algorithm: 'sha256' | 'sha512',
  options: HasherOptions = {},
): Promise<string> {
  const {
    signal,
    timeoutMs = FILE_HASHER_LIMITS.TimeoutMs,
    maxBytes = FILE_HASHER_LIMITS.MaxBytes,
    workerPath = path.join(__dirname, 'hashWorker.js'),
  } = options;
  signal?.throwIfAborted();
  if (typeof filePath !== 'string' || filePath.length > FILE_HASHER_LIMITS.MaxPathLength) {
    throw new Error('Invalid file path for hashing');
  }
  if (!path.isAbsolute(filePath)) {
    throw new Error('Hashing requires an absolute file path');
  }
  const stat: fs.Stats | null = await fs.promises.stat(filePath).catch((): null => null);
  if (!stat?.isFile() || stat.size <= 0 || stat.size > maxBytes) {
    throw new Error('File size is invalid for hashing');
  }
  signal?.throwIfAborted();
  const message = await sharedWorkerPool.run<{ digest?: string; error?: string; runMs?: number }>({
    workerPath,
    workerData: { file: filePath, algorithm, maxBytes },
    timeoutMs,
    signal,
    messages: {
      cancelled: 'File hash cancelled',
      timedOut: 'File hash timed out',
      failed: 'File hash worker failed',
      exited: 'File hash worker exited before a digest',
    },
  });
  const digestFormat = algorithm === 'sha512' ? /^[A-Za-z0-9+/]{86}==$/ : /^[a-f0-9]{64}$/;
  if (message?.error || !digestFormat.test(message?.digest ?? '')) {
    throw new Error(message?.error || 'Invalid file hash digest');
  }
  console.debug(
    `[FileHasher] hashed ${path.basename(filePath)} (${stat.size} bytes) in ${Math.round(message.runMs ?? 0)} ms`,
  );
  return message.digest!;
}
