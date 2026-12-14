import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  assertSufficientDiskSpace,
  DEFAULT_DISK_HEADROOM_RATIO,
  DEFAULT_DISK_MIN_HEADROOM_BYTES,
  DiskSpaceTargetKind,
  getAvailableDiskSpaceBytes,
  InsufficientDiskSpaceError,
  isEnospcError,
} from './diskSpaceCheck';

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('diskSpaceCheck', () => {
  test('walks up to the nearest existing ancestor directory when target does not exist yet', async () => {
    const root = createTempDir('disk-check-ancestor-');
    const nested = path.join(root, 'a', 'b', 'c');
    const statfsImpl = vi.fn(async () => ({ bavail: 1000, bsize: 4096 }));

    const available = await getAvailableDiskSpaceBytes(nested, statfsImpl);

    expect(available).toBe(4_096_000);
    expect(statfsImpl).toHaveBeenCalledExactlyOnceWith(root);
  });

  test('enforces at least 2 GiB headroom for small payloads', async () => {
    const root = createTempDir('disk-check-min-headroom-');
    const requiredBytes = 100 * 1024 ** 2; // 100 MiB
    const expectedTotal = requiredBytes + DEFAULT_DISK_MIN_HEADROOM_BYTES;
    const statfsImpl = vi.fn(async () => ({
      bavail: Math.floor((expectedTotal - 1) / 4096),
      bsize: 4096,
    }));

    let thrown: unknown;
    try {
      await assertSufficientDiskSpace(root, requiredBytes, { statfsImpl });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(InsufficientDiskSpaceError);
    const err = thrown as InsufficientDiskSpaceError;
    expect(err.code).toBe('ENOSPC');
    expect(err.requiredBytes).toBe(expectedTotal);
    expect(err.targetDir).toBe(path.resolve(root));
    expect(err.message).toContain('Free up disk space and try again.');
    expect(err.message).not.toContain('models folder');
    expect(err.message.toLowerCase()).not.toContain('llama.cpp');
  });

  test('tailors remediation wording for models vs runtime disk-space checks', async () => {
    const root = createTempDir('disk-check-target-kind-');
    const lowStatfs = vi.fn(async () => ({ bavail: 10, bsize: 4096 }));

    await expect(
      assertSufficientDiskSpace(root, 1024, {
        statfsImpl: lowStatfs,
        targetKind: DiskSpaceTargetKind.MODELS,
      }),
    ).rejects.toThrow(/models folder in settings/);

    let runtimeError: unknown;
    try {
      await assertSufficientDiskSpace(root, 1024, {
        statfsImpl: lowStatfs,
        targetKind: DiskSpaceTargetKind.RUNTIME,
      });
    } catch (error) {
      runtimeError = error;
    }

    expect(runtimeError).toBeInstanceOf(InsufficientDiskSpaceError);
    const err = runtimeError as InsufficientDiskSpaceError;
    expect(err.message).toContain('local inference runtime');
    expect(err.message).not.toContain('models folder');
    expect(err.message.toLowerCase()).not.toContain('llama.cpp');

    const zeroRequiredRuntime = new InsufficientDiskSpaceError({
      requiredBytes: 0,
      availableBytes: 4096,
      targetDir: root,
      targetKind: DiskSpaceTargetKind.RUNTIME,
    });
    expect(zeroRequiredRuntime.message).toContain('local inference runtime');
    expect(zeroRequiredRuntime.message).not.toContain('models folder');
  });

  test('enforces 5% headroom when 5% exceeds 2 GiB', async () => {
    const root = createTempDir('disk-check-ratio-headroom-');
    const requiredBytes = 100 * 1024 ** 3; // 100 GiB -> 5 GiB headroom
    const expectedTotal = requiredBytes + Math.ceil(requiredBytes * DEFAULT_DISK_HEADROOM_RATIO);
    const exactStatfs = vi.fn(async () => ({
      bavail: Math.ceil(expectedTotal / 4096),
      bsize: 4096,
    }));

    await expect(
      assertSufficientDiskSpace(root, requiredBytes, { statfsImpl: exactStatfs }),
    ).resolves.toBeUndefined();

    const shortStatfs = vi.fn(async () => ({
      bavail: Math.floor((expectedTotal - 4096) / 4096),
      bsize: 4096,
    }));

    await expect(
      assertSufficientDiskSpace(root, requiredBytes, { statfsImpl: shortStatfs }),
    ).rejects.toThrow(InsufficientDiskSpaceError);
  });

  test('skips check when requiredBytes is zero or statfs is unsupported', async () => {
    const root = createTempDir('disk-check-fallback-');
    const failingStatfs = vi.fn(async () => {
      throw Object.assign(new Error('ENOSYS'), { code: 'ENOSYS' });
    });

    await expect(
      assertSufficientDiskSpace(root, 0, { statfsImpl: failingStatfs }),
    ).resolves.toBeUndefined();
    expect(failingStatfs).not.toHaveBeenCalled();

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      assertSufficientDiskSpace(root, 1024, { statfsImpl: failingStatfs }),
    ).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalledOnce();
  });

  test('isEnospcError detects direct and wrapped ENOSPC errors', () => {
    const direct = Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    const wrapped = new Error('write failed', { cause: direct });
    expect(isEnospcError(direct)).toBe(true);
    expect(isEnospcError(wrapped)).toBe(true);
    expect(isEnospcError(new Error('other error'))).toBe(false);
    expect(isEnospcError(null)).toBe(false);
  });
});
