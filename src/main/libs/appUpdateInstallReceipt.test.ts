import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

const appPath = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => appPath.userData } }));

import { AppUpdateInstallOutcome } from '../../shared/appUpdate/constants';
import {
  appUpdateConsumedReceiptPath,
  appUpdateInstallReceiptPath,
  cleanupReadyUpdateAfterSuccess,
  consumeInstallReceipt,
  readInstallResult,
  writePendingInstallReceipt,
} from './appUpdateInstallReceipt';

afterEach(async () => {
  if (appPath.userData) await fs.promises.rm(appPath.userData, { recursive: true, force: true });
});

test('reports an installer failure on the old version and success only after the target version boots', async () => {
  appPath.userData = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'update-receipt-'));
  const receipt = {
    schemaVersion: 1 as const,
    attemptId: 'attempt-1',
    targetVersion: '2026.7.2',
    status: 'pending' as const,
    detail: null,
    recordedAt: Date.now(),
  };
  await writePendingInstallReceipt(receipt);
  expect(readInstallResult('2026.7.1')?.outcome).toBe(AppUpdateInstallOutcome.Pending);
  await fs.promises.writeFile(
    appUpdateInstallReceiptPath(),
    JSON.stringify({
      ...receipt,
      status: 'failed',
      detail: 'Installer exited with code 1',
    }),
  );
  expect(readInstallResult('2026.7.1')).toMatchObject({
    outcome: AppUpdateInstallOutcome.Failed,
    detail: 'Installer exited with code 1',
  });
  expect(readInstallResult('2026.7.2')?.outcome).toBe(AppUpdateInstallOutcome.Succeeded);
});

test('consumeInstallReceipt archives the active receipt to consumed file', async () => {
  appPath.userData = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'update-receipt-'));
  const receipt = {
    schemaVersion: 1 as const,
    attemptId: 'attempt-2',
    targetVersion: '2026.7.2',
    status: 'succeeded' as const,
    detail: null,
    recordedAt: Date.now(),
  };
  await writePendingInstallReceipt(receipt);
  expect(fs.existsSync(appUpdateInstallReceiptPath())).toBe(true);

  consumeInstallReceipt();

  expect(fs.existsSync(appUpdateInstallReceiptPath())).toBe(false);
  expect(fs.existsSync(appUpdateConsumedReceiptPath())).toBe(true);
});

test('cleanupReadyUpdateAfterSuccess does not delete newer ready hotfix', async () => {
  const storeMap = new Map<string, unknown>();
  const store = {
    get: <T = unknown>(k: string) => (storeMap.get(k) as T) ?? null,
    delete: (k: string) => storeMap.delete(k),
  };
  const cleanupDownloader = vi.fn().mockResolvedValue(undefined);

  // Cached ready update is version 2026.7.3 (hotfix), current booted version is 2026.7.2
  // We mock a simple envelope where decode returns version
  storeMap.set('app_update_ready_v3', {
    envelope: {
      manifest: {
        version: '2026.7.3',
      },
    },
  });

  cleanupReadyUpdateAfterSuccess(store, '2026.7.2', cleanupDownloader);

  // Newer hotfix should be preserved
  expect(storeMap.has('app_update_ready_v3')).toBe(true);
  expect(cleanupDownloader).not.toHaveBeenCalled();

  // If cached version is older or equal, it should be cleaned up
  cleanupReadyUpdateAfterSuccess(store, '2026.7.3', cleanupDownloader);
  expect(storeMap.has('app_update_ready_v3')).toBe(false);
  expect(cleanupDownloader).toHaveBeenCalledOnce();
});
