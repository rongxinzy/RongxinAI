import fs from 'fs';

const RETRYABLE_WIN32_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
export const DEFAULT_WIN32_FS_RETRY_DELAYS_MS = [50, 100, 200, 400, 800] as const;

export type Win32FsRetryOptions = {
  delaysMs?: readonly number[];
  platform?: NodeJS.Platform;
};

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

export function isRetryableWin32FsError(
  error: unknown,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'win32' || !error || typeof error !== 'object') return false;
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === 'string' && RETRYABLE_WIN32_FS_CODES.has(code);
}

export async function retryWin32Fs<T>(
  op: () => Promise<T>,
  opts: Win32FsRetryOptions = {},
): Promise<T> {
  const delays = opts.delaysMs ?? DEFAULT_WIN32_FS_RETRY_DELAYS_MS;
  const platform = opts.platform ?? process.platform;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await op();
    } catch (error) {
      if (attempt >= delays.length || !isRetryableWin32FsError(error, platform)) throw error;
      await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    }
  }
}

export function retryWin32FsSync<T>(op: () => T, opts: Win32FsRetryOptions = {}): T {
  const delays = opts.delaysMs ?? DEFAULT_WIN32_FS_RETRY_DELAYS_MS;
  const platform = opts.platform ?? process.platform;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return op();
    } catch (error) {
      if (attempt >= delays.length || !isRetryableWin32FsError(error, platform)) throw error;
      if (delays[attempt] > 0) Atomics.wait(sleepBuffer, 0, 0, delays[attempt]);
    }
  }
}

export const renameWithRetry = (from: string, to: string, opts?: Win32FsRetryOptions) =>
  retryWin32Fs(() => fs.promises.rename(from, to), opts);

export const rmWithRetry = (target: string, rmOpts?: fs.RmOptions, opts?: Win32FsRetryOptions) =>
  retryWin32Fs(() => fs.promises.rm(target, rmOpts), opts);

export const unlinkWithRetry = (target: string, opts?: Win32FsRetryOptions) =>
  retryWin32Fs(() => fs.promises.unlink(target), opts);

export const renameSyncWithRetry = (from: string, to: string, opts?: Win32FsRetryOptions) =>
  retryWin32FsSync(() => fs.renameSync(from, to), opts);

export const unlinkSyncWithRetry = (target: string, opts?: Win32FsRetryOptions) =>
  retryWin32FsSync(() => fs.unlinkSync(target), opts);

export const rmSyncWithRetry = (
  target: string,
  rmOpts?: fs.RmOptions,
  opts?: Win32FsRetryOptions,
) => retryWin32FsSync(() => fs.rmSync(target, rmOpts), opts);
