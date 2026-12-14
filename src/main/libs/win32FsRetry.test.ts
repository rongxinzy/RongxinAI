import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, expect, test, vi } from 'vitest';

import {
  DEFAULT_WIN32_FS_RETRY_DELAYS_MS,
  isRetryableWin32FsError,
  renameSyncWithRetry,
  renameWithRetry,
  retryWin32Fs,
  retryWin32FsSync,
  rmWithRetry,
  unlinkSyncWithRetry,
  unlinkWithRetry,
} from './win32FsRetry';

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function errnoError(code: string): NodeJS.ErrnoException {
  const error = new Error(`mock ${code}`) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

test('DEFAULT_WIN32_FS_RETRY_DELAYS_MS uses bounded 5-step exponential backoff', () => {
  expect(DEFAULT_WIN32_FS_RETRY_DELAYS_MS).toEqual([50, 100, 200, 400, 800]);
});

test('isRetryableWin32FsError matches EPERM/EBUSY/EACCES only on win32', () => {
  expect(isRetryableWin32FsError(errnoError('EPERM'), 'win32')).toBe(true);
  expect(isRetryableWin32FsError(errnoError('EBUSY'), 'win32')).toBe(true);
  expect(isRetryableWin32FsError(errnoError('EACCES'), 'win32')).toBe(true);
  expect(isRetryableWin32FsError(errnoError('ENOENT'), 'win32')).toBe(false);
  expect(isRetryableWin32FsError(errnoError('EPERM'), 'darwin')).toBe(false);
  expect(isRetryableWin32FsError(errnoError('EBUSY'), 'linux')).toBe(false);
});

test('retryWin32Fs retries transient EPERM/EBUSY/EACCES on win32 and succeeds', async () => {
  const op = vi
    .fn<() => Promise<string>>()
    .mockRejectedValueOnce(errnoError('EPERM'))
    .mockRejectedValueOnce(errnoError('EBUSY'))
    .mockRejectedValueOnce(errnoError('EACCES'))
    .mockResolvedValueOnce('ok');

  await expect(retryWin32Fs(op, { platform: 'win32', delaysMs: [0, 0, 0, 0, 0] })).resolves.toBe(
    'ok',
  );
  expect(op).toHaveBeenCalledTimes(4);
});

test('retryWin32Fs stops after exhausting configured retries or on non-retryable errors', async () => {
  const permanent = vi.fn<() => Promise<void>>().mockRejectedValue(errnoError('EPERM'));
  await expect(
    retryWin32Fs(permanent, { platform: 'win32', delaysMs: [0, 0, 0, 0, 0] }),
  ).rejects.toMatchObject({ code: 'EPERM' });
  expect(permanent).toHaveBeenCalledTimes(6);

  const nonRetryable = vi.fn<() => Promise<void>>().mockRejectedValue(errnoError('ENOENT'));
  await expect(
    retryWin32Fs(nonRetryable, { platform: 'win32', delaysMs: [0, 0, 0] }),
  ).rejects.toMatchObject({ code: 'ENOENT' });
  expect(nonRetryable).toHaveBeenCalledTimes(1);

  const onPosix = vi.fn<() => Promise<void>>().mockRejectedValue(errnoError('EPERM'));
  await expect(
    retryWin32Fs(onPosix, { platform: 'darwin', delaysMs: [0, 0, 0] }),
  ).rejects.toMatchObject({ code: 'EPERM' });
  expect(onPosix).toHaveBeenCalledTimes(1);
});

test('retryWin32FsSync retries sync operations on win32 and rethrows on exhaustion', () => {
  const op = vi
    .fn<() => string>()
    .mockImplementationOnce(() => {
      throw errnoError('EBUSY');
    })
    .mockImplementationOnce(() => {
      throw errnoError('EPERM');
    })
    .mockReturnValueOnce('done');

  expect(retryWin32FsSync(op, { platform: 'win32', delaysMs: [0, 0, 0] })).toBe('done');
  expect(op).toHaveBeenCalledTimes(3);

  const failing = vi.fn<() => void>(() => {
    throw errnoError('EACCES');
  });
  expect(() => retryWin32FsSync(failing, { platform: 'win32', delaysMs: [0, 0] })).toThrow(
    'mock EACCES',
  );
  expect(failing).toHaveBeenCalledTimes(3);
});

test('fs helpers wrap rename, rm, and unlink with win32 retries', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win32-fs-retry-'));
  tempDirs.push(dir);
  const src = path.join(dir, 'a.txt');
  const dst = path.join(dir, 'b.txt');
  const syncSrc = path.join(dir, 'c.txt');
  const syncDst = path.join(dir, 'd.txt');
  fs.writeFileSync(src, 'async');
  fs.writeFileSync(syncSrc, 'sync');

  const realRename = fs.promises.rename.bind(fs.promises);
  vi.spyOn(fs.promises, 'rename')
    .mockRejectedValueOnce(errnoError('EPERM'))
    .mockImplementationOnce((from, to) => realRename(from, to));
  await renameWithRetry(src, dst, { platform: 'win32', delaysMs: [0, 0] });
  expect(fs.readFileSync(dst, 'utf8')).toBe('async');

  const realRm = fs.promises.rm.bind(fs.promises);
  vi.spyOn(fs.promises, 'rm')
    .mockRejectedValueOnce(errnoError('EBUSY'))
    .mockImplementationOnce((target, opts) => realRm(target, opts));
  await rmWithRetry(dst, { force: true }, { platform: 'win32', delaysMs: [0, 0] });
  expect(fs.existsSync(dst)).toBe(false);

  const realRenameSync = fs.renameSync;
  vi.spyOn(fs, 'renameSync')
    .mockImplementationOnce(() => {
      throw errnoError('EBUSY');
    })
    .mockImplementationOnce((from, to) => realRenameSync(from, to));
  renameSyncWithRetry(syncSrc, syncDst, { platform: 'win32', delaysMs: [0, 0] });
  expect(fs.readFileSync(syncDst, 'utf8')).toBe('sync');

  const realUnlink = fs.promises.unlink.bind(fs.promises);
  const asyncUnlinkPath = path.join(dir, 'e.txt');
  fs.writeFileSync(asyncUnlinkPath, 'unlink-async');
  vi.spyOn(fs.promises, 'unlink')
    .mockRejectedValueOnce(errnoError('EBUSY'))
    .mockRejectedValueOnce(errnoError('EPERM'))
    .mockImplementationOnce(target => realUnlink(target));
  await unlinkWithRetry(asyncUnlinkPath, { platform: 'win32', delaysMs: [0, 0] });
  expect(fs.existsSync(asyncUnlinkPath)).toBe(false);

  const realUnlinkSync = fs.unlinkSync;
  vi.spyOn(fs, 'unlinkSync')
    .mockImplementationOnce(() => {
      throw errnoError('EPERM');
    })
    .mockImplementationOnce(target => realUnlinkSync(target));
  unlinkSyncWithRetry(syncDst, { platform: 'win32', delaysMs: [0, 0] });
  expect(fs.existsSync(syncDst)).toBe(false);
});
