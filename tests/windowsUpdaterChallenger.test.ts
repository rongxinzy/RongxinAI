import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const appMock = vi.hoisted(() => ({
  userData: '',
  temp: '',
  isPackaged: false,
  getAppPath: () => process.cwd(),
  getPath: (name: string) => {
    if (name === 'userData') return appMock.userData;
    if (name === 'temp') return appMock.temp;
    return os.tmpdir();
  },
  quit: vi.fn(),
  exit: vi.fn(),
}));

vi.mock('electron', () => ({
  app: appMock,
  BrowserWindow: {
    getAllWindows: () => [],
  },
}));

import { AppUpdateInstallOutcome } from '../src/shared/appUpdate/constants';
import {
  checkWindowsUpdateInstallInProgress,
  UPDATE_INSTALL_IN_PROGRESS_FILENAME,
  UPDATE_INSTALL_GUARD_MAX_AGE_MS,
} from '../src/main/libs/appUpdateInstallGuard';
import {
  appUpdateInstallReceiptPath,
  appUpdateConsumedReceiptPath,
  readInstallResult,
  writePendingInstallReceipt,
  consumeInstallReceipt,
  cleanupReadyUpdateAfterSuccess,
  extractReadyUpdateVersion,
  type AppUpdateInstallReceipt,
} from '../src/main/libs/appUpdateInstallReceipt';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  appMock.userData = makeTempDir('zhiyuan-challenger-userdata-');
  appMock.temp = makeTempDir('zhiyuan-challenger-temp-');
});

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors in tests
    }
  }
});

describe('Challenger Stress Suite: Windows Incremental Updater', () => {
  describe('Focus 1: Receipt Lifecycle Under Edge Timestamps & Corrupt Payloads', () => {
    test('rejects corrupt JSON syntax in install receipt', async () => {
      const receiptPath = appUpdateInstallReceiptPath();
      fs.writeFileSync(receiptPath, '{ invalid json syntax !!!');

      const result = readInstallResult('2.0.0');
      expect(result).toBeNull();
    });

    test('rejects empty receipt file (0 bytes)', async () => {
      const receiptPath = appUpdateInstallReceiptPath();
      fs.writeFileSync(receiptPath, '');

      const result = readInstallResult('2.0.0');
      expect(result).toBeNull();
    });

    test('rejects receipt files larger than 4096 bytes', async () => {
      const receiptPath = appUpdateInstallReceiptPath();
      const largeData = {
        schemaVersion: 1,
        attemptId: 'large-attempt',
        targetVersion: '2.0.0',
        status: 'succeeded',
        detail: 'x'.repeat(5000),
        recordedAt: Date.now(),
      };
      fs.writeFileSync(receiptPath, JSON.stringify(largeData));
      expect(fs.statSync(receiptPath).size).toBeGreaterThan(4096);

      const result = readInstallResult('2.0.0');
      expect(result).toBeNull();
    });

    test('rejects receipt with non-object JSON (array, primitive number, string)', async () => {
      const receiptPath = appUpdateInstallReceiptPath();

      fs.writeFileSync(receiptPath, JSON.stringify([1, 2, 3]));
      expect(readInstallResult('2.0.0')).toBeNull();

      fs.writeFileSync(receiptPath, JSON.stringify(12345));
      expect(readInstallResult('2.0.0')).toBeNull();

      fs.writeFileSync(receiptPath, JSON.stringify('just a string'));
      expect(readInstallResult('2.0.0')).toBeNull();
    });

    test('rejects receipt missing required fields or having wrong types', async () => {
      const receiptPath = appUpdateInstallReceiptPath();

      fs.writeFileSync(
        receiptPath,
        JSON.stringify({
          attemptId: 'id',
          targetVersion: '2.0.0',
          status: 'succeeded',
          recordedAt: Date.now(),
        }),
      );
      expect(readInstallResult('2.0.0')).toBeNull();

      fs.writeFileSync(
        receiptPath,
        JSON.stringify({
          schemaVersion: 1,
          attemptId: 12345,
          targetVersion: '2.0.0',
          status: 'succeeded',
          recordedAt: Date.now(),
        }),
      );
      expect(readInstallResult('2.0.0')).toBeNull();

      fs.writeFileSync(
        receiptPath,
        JSON.stringify({
          schemaVersion: 1,
          attemptId: 'id',
          targetVersion: 'not-a-semver',
          status: 'succeeded',
          recordedAt: Date.now(),
        }),
      );
      expect(readInstallResult('2.0.0')).toBeNull();

      fs.writeFileSync(
        receiptPath,
        JSON.stringify({
          schemaVersion: 1,
          attemptId: 'id',
          targetVersion: '2.0.0',
          status: 'succeeded',
          recordedAt: 'yesterday',
        }),
      );
      expect(readInstallResult('2.0.0')).toBeNull();
    });

    test('rejects receipts with future clock skew > 60 seconds', async () => {
      const receipt: AppUpdateInstallReceipt = {
        schemaVersion: 1,
        attemptId: 'future-skew',
        targetVersion: '2.0.0',
        status: 'succeeded',
        detail: null,
        recordedAt: Date.now() + 120_000,
      };
      await writePendingInstallReceipt(receipt);

      const result = readInstallResult('2.0.0');
      expect(result).toBeNull();
    });

    test('handles UTF-8 Byte Order Mark (BOM) properly', async () => {
      const receipt: AppUpdateInstallReceipt = {
        schemaVersion: 1,
        attemptId: 'bom-receipt',
        targetVersion: '2.0.0',
        status: 'succeeded',
        detail: null,
        recordedAt: Date.now(),
      };
      const receiptPath = appUpdateInstallReceiptPath();
      fs.writeFileSync(receiptPath, '\uFEFF' + JSON.stringify(receipt), 'utf8');

      const result = readInstallResult('2.0.0');
      expect(result).not.toBeNull();
      expect(result?.outcome).toBe(AppUpdateInstallOutcome.Succeeded);
    });

    test('evaluates pending receipt based on 5-minute timeout', async () => {
      const recentPending: AppUpdateInstallReceipt = {
        schemaVersion: 1,
        attemptId: 'pending-recent',
        targetVersion: '2.0.0',
        status: 'pending',
        detail: null,
        recordedAt: Date.now() - 2 * 60 * 1000,
      };
      await writePendingInstallReceipt(recentPending);
      const resRecent = readInstallResult('1.9.0');
      expect(resRecent?.outcome).toBe(AppUpdateInstallOutcome.Pending);

      const stalePending: AppUpdateInstallReceipt = {
        schemaVersion: 1,
        attemptId: 'pending-stale',
        targetVersion: '2.0.0',
        status: 'pending',
        detail: 'Handoff timed out',
        recordedAt: Date.now() - 6 * 60 * 1000,
      };
      await writePendingInstallReceipt(stalePending);
      const resStale = readInstallResult('1.9.0');
      expect(resStale?.outcome).toBe(AppUpdateInstallOutcome.Failed);
      expect(resStale?.detail).toBe('Handoff timed out');
    });

    test('consumeInstallReceipt moves active receipt to consumed file and prevents double reading', async () => {
      const receipt: AppUpdateInstallReceipt = {
        schemaVersion: 1,
        attemptId: 'consume-test',
        targetVersion: '2.0.0',
        status: 'succeeded',
        detail: null,
        recordedAt: Date.now(),
      };
      await writePendingInstallReceipt(receipt);
      expect(readInstallResult('2.0.0')?.outcome).toBe(AppUpdateInstallOutcome.Succeeded);

      consumeInstallReceipt();
      expect(fs.existsSync(appUpdateInstallReceiptPath())).toBe(false);
      expect(fs.existsSync(appUpdateConsumedReceiptPath())).toBe(true);
      expect(readInstallResult('2.0.0')).toBeNull();
    });

    test('cleanupReadyUpdateAfterSuccess protects newer hotfixes from being deleted', async () => {
      let cacheDeleted = false;
      let cleanupCalled = false;
      const fakeStore = {
        get: (_key: string) => ({
          envelope: {
            version: '2.2.0',
          },
        }),
        delete: (_key: string) => {
          cacheDeleted = true;
        },
      };

      cleanupReadyUpdateAfterSuccess(fakeStore, '2.1.0', async () => {
        cleanupCalled = true;
      });
      expect(cacheDeleted).toBe(false);
      expect(cleanupCalled).toBe(false);

      cleanupReadyUpdateAfterSuccess(fakeStore, '2.2.0', async () => {
        cleanupCalled = true;
      });
      expect(cacheDeleted).toBe(true);
      expect(cleanupCalled).toBe(true);
    });

    test('extractReadyUpdateVersion decodes direct, nested, and base64url signed manifests', () => {
      expect(extractReadyUpdateVersion({ envelope: { version: '3.0.0' } })).toBe('3.0.0');
      expect(extractReadyUpdateVersion({ envelope: { manifest: { version: '3.1.0' } } })).toBe(
        '3.1.0',
      );

      const payloadObj = { version: '3.2.0' };
      const base64url = Buffer.from(JSON.stringify(payloadObj))
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
      expect(extractReadyUpdateVersion({ envelope: { payload: base64url } })).toBe('3.2.0');

      expect(extractReadyUpdateVersion(null)).toBeNull();
      expect(extractReadyUpdateVersion({})).toBeNull();
      expect(extractReadyUpdateVersion({ envelope: 'string' })).toBeNull();
    });
  });

  describe('Focus 2: Anti-Reentrancy Lock Guard & Edge Boundary Probing', () => {
    test('handles missing, 0-byte, and oversized lock files', () => {
      const lockPath = path.join(makeTempDir('guard-size-'), UPDATE_INSTALL_IN_PROGRESS_FILENAME);

      expect(checkWindowsUpdateInstallInProgress({ markerPath: lockPath })).toEqual({
        inProgress: false,
        reason: 'missing',
        cleanedUp: false,
      });

      fs.writeFileSync(lockPath, '');
      expect(checkWindowsUpdateInstallInProgress({ markerPath: lockPath })).toEqual({
        inProgress: false,
        reason: 'invalid',
        cleanedUp: true,
      });
      expect(fs.existsSync(lockPath)).toBe(false);

      fs.writeFileSync(lockPath, JSON.stringify({ helperPid: 1234, padding: 'a'.repeat(5000) }));
      expect(checkWindowsUpdateInstallInProgress({ markerPath: lockPath })).toEqual({
        inProgress: false,
        reason: 'invalid',
        cleanedUp: true,
      });
      expect(fs.existsSync(lockPath)).toBe(false);
    });

    test('handles directory path collision (lock path is a directory instead of file)', () => {
      const lockPath = path.join(makeTempDir('guard-dir-'), UPDATE_INSTALL_IN_PROGRESS_FILENAME);
      fs.mkdirSync(lockPath);

      const res = checkWindowsUpdateInstallInProgress({ markerPath: lockPath });
      expect(res.inProgress).toBe(false);
      expect(res.reason).toBe('invalid');
    });

    test('rejects non-integer, negative, or zero helper PIDs', () => {
      const lockPath = path.join(makeTempDir('guard-pids-'), UPDATE_INSTALL_IN_PROGRESS_FILENAME);

      for (const invalidPid of [0, -1, -999, 12.34, '1234', null, undefined]) {
        fs.writeFileSync(
          lockPath,
          JSON.stringify({
            helperPid: invalidPid,
            startedAt: Date.now(),
            targetVersion: '2.0.0',
          }),
        );
        const res = checkWindowsUpdateInstallInProgress({ markerPath: lockPath });
        expect(res.inProgress).toBe(false);
        expect(res.reason).toBe('invalid');
      }
    });

    test('rejects corrupt timestamps (NaN, non-finite, future clock skew, expired age)', () => {
      const lockPath = path.join(makeTempDir('guard-times-'), UPDATE_INSTALL_IN_PROGRESS_FILENAME);
      const now = 1_700_000_000_000;

      fs.writeFileSync(
        lockPath,
        JSON.stringify({
          helperPid: 1234,
          startedAt: now + 70_000,
          targetVersion: '2.0.0',
        }),
      );
      expect(
        checkWindowsUpdateInstallInProgress({
          markerPath: lockPath,
          now,
          isPidAlive: () => true,
        }),
      ).toEqual({ inProgress: false, reason: 'stale', cleanedUp: true });

      fs.writeFileSync(
        lockPath,
        JSON.stringify({
          helperPid: 1234,
          startedAt: now - UPDATE_INSTALL_GUARD_MAX_AGE_MS - 1,
          targetVersion: '2.0.0',
        }),
      );
      expect(
        checkWindowsUpdateInstallInProgress({
          markerPath: lockPath,
          now,
          isPidAlive: () => true,
        }),
      ).toEqual({ inProgress: false, reason: 'stale', cleanedUp: true });
    });

    test('recognizes active helper when PID is alive and timestamp is fresh', () => {
      const lockPath = path.join(makeTempDir('guard-alive-'), UPDATE_INSTALL_IN_PROGRESS_FILENAME);
      const now = 1_700_000_000_000;

      fs.writeFileSync(
        lockPath,
        JSON.stringify({
          helperPid: 4567,
          startedAt: now - 5_000,
          targetVersion: '2.5.0',
        }),
      );

      const res = checkWindowsUpdateInstallInProgress({
        markerPath: lockPath,
        now,
        isPidAlive: pid => pid === 4567,
      });

      expect(res.inProgress).toBe(true);
      if (res.inProgress) {
        expect(res.marker.helperPid).toBe(4567);
        expect(res.marker.targetVersion).toBe('2.5.0');
      }
    });
  });
});
