import path from 'node:path';

import { sharedWorkerPool } from '../workerPool';

export type SqliteVerifyMode = 'quick_check' | 'integrity_check';

/** Bounds for off-thread sqlite verification (AGENTS.md worker requirements). */
const SQLITE_VERIFY_LIMITS = {
  TimeoutMs: 120_000,
  MaxPathLength: 4096,
} as const;

export interface SqliteVerifyResult {
  check: string;
  userVersion: number;
  schemaVersion: number;
}

type VerifyResponse = {
  check?: string;
  userVersion?: number;
  schemaVersion?: number;
  error?: string;
  sqliteCode?: string;
  runMs: number;
};

export interface SqliteVerifyOptions {
  signal?: AbortSignal;
  /** Compiled worker path; tests inject the tsc output. */
  workerPath?: string;
}

/**
 * Run quick_check/integrity_check plus header pragmas on a database file in a
 * worker's readonly connection, keeping page-walk work off the main thread.
 * The main process validates the path and the structured result.
 */
export async function verifySqliteFile(
  filePath: string,
  mode: SqliteVerifyMode,
  options: SqliteVerifyOptions = {},
): Promise<SqliteVerifyResult> {
  const { signal, workerPath = path.join(__dirname, 'sqliteVerifyWorker.js') } = options;
  signal?.throwIfAborted();
  if (
    typeof filePath !== 'string' ||
    filePath.length > SQLITE_VERIFY_LIMITS.MaxPathLength ||
    !path.isAbsolute(filePath)
  ) {
    throw new Error('Sqlite verification requires an absolute file path');
  }
  const response = await sharedWorkerPool.run<VerifyResponse>({
    workerPath,
    message: { filePath, mode },
    timeoutMs: SQLITE_VERIFY_LIMITS.TimeoutMs,
    signal,
    messages: {
      cancelled: 'Sqlite verification cancelled',
      timedOut: 'Sqlite verification timed out',
      failed: 'Sqlite verify worker failed',
      exited: 'Sqlite verify worker exited before a result',
    },
  });
  if (
    !response ||
    response.error ||
    typeof response.check !== 'string' ||
    !Number.isInteger(response.userVersion) ||
    (response.userVersion ?? -1) < 0 ||
    !Number.isInteger(response.schemaVersion) ||
    (response.schemaVersion ?? -1) < 0
  ) {
    throw Object.assign(new Error(response?.error || 'Invalid sqlite verify worker result'), {
      code: response?.sqliteCode,
    });
  }
  console.debug(`[SqliteBackup] ${mode} finished in ${Math.round(response.runMs)} ms in worker`);
  return {
    check: response.check,
    userVersion: response.userVersion!,
    schemaVersion: response.schemaVersion!,
  };
}
