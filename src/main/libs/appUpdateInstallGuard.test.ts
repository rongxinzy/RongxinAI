import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData },
}));

import {
  appUpdateInstallInProgressPath,
  checkWindowsUpdateInstallInProgress,
  isProcessAlive,
  UPDATE_INSTALL_GUARD_MAX_AGE_MS,
  UPDATE_INSTALL_IN_PROGRESS_FILENAME,
} from './appUpdateInstallGuard';

afterEach(async () => {
  vi.restoreAllMocks();
  if (mocks.userData) {
    await fs.promises.rm(mocks.userData, { recursive: true, force: true });
    mocks.userData = '';
  }
});

async function createTempUserData(): Promise<string> {
  mocks.userData = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'update-guard-'));
  return mocks.userData;
}

describe('appUpdateInstallGuard', () => {
  test('returns missing when no marker file exists', async () => {
    await createTempUserData();
    const result = checkWindowsUpdateInstallInProgress();
    expect(result).toEqual({ inProgress: false, reason: 'missing', cleanedUp: false });
  });

  test('detects an active in-progress marker with live PID and non-stale timestamp', async () => {
    await createTempUserData();
    const markerPath = appUpdateInstallInProgressPath();
    expect(path.basename(markerPath)).toBe(UPDATE_INSTALL_IN_PROGRESS_FILENAME);

    const now = 1_700_000_000_000;
    const marker = {
      helperPid: 4242,
      startedAt: now - 30_000,
      targetVersion: '2026.11.30',
    };
    // Simulate UTF-8 BOM written by PowerShell [Text.Encoding]::UTF8.
    await fs.promises.writeFile(markerPath, `\uFEFF${JSON.stringify(marker)}`, 'utf8');

    const result = checkWindowsUpdateInstallInProgress({
      now,
      isPidAlive: pid => pid === 4242,
    });

    expect(result).toEqual({ inProgress: true, marker });
    expect(fs.existsSync(markerPath)).toBe(true);
  });

  test('removes stale marker when age reaches maxAgeMs', async () => {
    await createTempUserData();
    const markerPath = appUpdateInstallInProgressPath();
    const now = 1_700_000_000_000;
    await fs.promises.writeFile(
      markerPath,
      JSON.stringify({
        helperPid: 4242,
        startedAt: now - UPDATE_INSTALL_GUARD_MAX_AGE_MS,
        targetVersion: '2026.11.30',
      }),
      'utf8',
    );

    const isPidAlive = vi.fn(() => true);
    const result = checkWindowsUpdateInstallInProgress({ now, isPidAlive });

    expect(result).toEqual({ inProgress: false, reason: 'stale', cleanedUp: true });
    expect(isPidAlive).not.toHaveBeenCalled();
    expect(fs.existsSync(markerPath)).toBe(false);
  });

  test('removes stale marker when startedAt is far in the future', async () => {
    await createTempUserData();
    const markerPath = appUpdateInstallInProgressPath();
    const now = 1_700_000_000_000;
    await fs.promises.writeFile(
      markerPath,
      JSON.stringify({
        helperPid: 4242,
        startedAt: now + 5 * 60_000,
        targetVersion: '2026.11.30',
      }),
      'utf8',
    );

    const result = checkWindowsUpdateInstallInProgress({
      now,
      isPidAlive: () => true,
    });

    expect(result).toEqual({ inProgress: false, reason: 'stale', cleanedUp: true });
    expect(fs.existsSync(markerPath)).toBe(false);
  });

  test('removes marker when helperPid is no longer alive', async () => {
    await createTempUserData();
    const markerPath = appUpdateInstallInProgressPath();
    const now = 1_700_000_000_000;
    await fs.promises.writeFile(
      markerPath,
      JSON.stringify({
        helperPid: 999999,
        startedAt: now - 10_000,
        targetVersion: '2026.11.30',
      }),
      'utf8',
    );

    const result = checkWindowsUpdateInstallInProgress({
      now,
      isPidAlive: () => false,
    });

    expect(result).toEqual({ inProgress: false, reason: 'dead_pid', cleanedUp: true });
    expect(fs.existsSync(markerPath)).toBe(false);
  });

  test('handles malformed JSON gracefully and removes marker', async () => {
    await createTempUserData();
    const markerPath = appUpdateInstallInProgressPath();
    await fs.promises.writeFile(markerPath, '{not valid json', 'utf8');

    const result = checkWindowsUpdateInstallInProgress();

    expect(result).toEqual({ inProgress: false, reason: 'invalid', cleanedUp: true });
    expect(fs.existsSync(markerPath)).toBe(false);
  });

  test('handles invalid marker payload fields gracefully and removes marker', async () => {
    await createTempUserData();
    const markerPath = appUpdateInstallInProgressPath();
    await fs.promises.writeFile(
      markerPath,
      JSON.stringify({ helperPid: -1, startedAt: 'bad', targetVersion: 123 }),
      'utf8',
    );

    const result = checkWindowsUpdateInstallInProgress();

    expect(result).toEqual({ inProgress: false, reason: 'invalid', cleanedUp: true });
    expect(fs.existsSync(markerPath)).toBe(false);
  });

  test('handles oversized marker file gracefully and removes marker', async () => {
    await createTempUserData();
    const markerPath = appUpdateInstallInProgressPath();
    await fs.promises.writeFile(markerPath, 'x'.repeat(5000), 'utf8');

    const result = checkWindowsUpdateInstallInProgress();

    expect(result).toEqual({ inProgress: false, reason: 'invalid', cleanedUp: true });
    expect(fs.existsSync(markerPath)).toBe(false);
  });

  test('isProcessAlive treats kill(pid, 0) success and EPERM as alive, ESRCH as dead', () => {
    const killSpy = vi.spyOn(process, 'kill');

    killSpy.mockImplementationOnce(() => true);
    expect(isProcessAlive(1234)).toBe(true);

    killSpy.mockImplementationOnce(() => {
      const error = new Error('operation not permitted') as NodeJS.ErrnoException;
      error.code = 'EPERM';
      throw error;
    });
    expect(isProcessAlive(1234)).toBe(true);

    killSpy.mockImplementationOnce(() => {
      const error = new Error('no such process') as NodeJS.ErrnoException;
      error.code = 'ESRCH';
      throw error;
    });
    expect(isProcessAlive(1234)).toBe(false);

    expect(isProcessAlive(0)).toBe(false);
    expect(isProcessAlive(-5)).toBe(false);
  });
});
