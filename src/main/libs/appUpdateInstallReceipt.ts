import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { gt, lt, valid } from 'semver';

import {
  AppUpdateInstallOutcome,
  type AppUpdateInstallResult,
} from '../../shared/appUpdate/constants';
import { verifyAndDecodeUpdateManifest } from './appUpdateSignedManifest';

const RECEIPT_FILENAME = 'app-update-install-result.json';
const RECEIPT_CONSUMED_FILENAME = 'app-update-install-result.consumed.json';
const RECEIPT_MAX_BYTES = 4096;
const RECEIPT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const READY_UPDATE_CACHE_KEY = 'app_update_ready_v3';

export type AppUpdateInstallReceipt = {
  schemaVersion: 1;
  attemptId: string;
  targetVersion: string;
  status: 'pending' | 'succeeded' | 'failed';
  detail: string | null;
  recordedAt: number;
};

export function appUpdateInstallReceiptPath(userDataDir = app.getPath('userData')): string {
  return path.join(userDataDir, RECEIPT_FILENAME);
}

export function appUpdateConsumedReceiptPath(userDataDir = app.getPath('userData')): string {
  return path.join(userDataDir, RECEIPT_CONSUMED_FILENAME);
}

export async function writePendingInstallReceipt(receipt: AppUpdateInstallReceipt): Promise<void> {
  const receiptPath = appUpdateInstallReceiptPath();
  const temporaryPath = `${receiptPath}.${receipt.attemptId}.tmp`;
  await fs.promises.writeFile(temporaryPath, JSON.stringify(receipt), { flag: 'wx', mode: 0o600 });
  await fs.promises.rename(temporaryPath, receiptPath);
}

export function consumeInstallReceipt(userDataDir = app.getPath('userData')): void {
  try {
    const activePath = appUpdateInstallReceiptPath(userDataDir);
    const consumedPath = appUpdateConsumedReceiptPath(userDataDir);
    if (fs.existsSync(activePath)) {
      try {
        fs.renameSync(activePath, consumedPath);
      } catch {
        fs.unlinkSync(activePath);
      }
    }
  } catch {
    // Ignore cleanup error
  }
}

export function extractReadyUpdateVersion(cached: unknown): string | null {
  try {
    if (!cached || typeof cached !== 'object') return null;
    const ready = cached as { envelope?: unknown };
    if (!ready.envelope || typeof ready.envelope !== 'object') return null;

    const directVersion = (ready.envelope as { version?: unknown }).version;
    if (typeof directVersion === 'string') {
      return directVersion;
    }

    const directManifest = (ready.envelope as { manifest?: { version?: unknown } }).manifest;
    if (typeof directManifest?.version === 'string') {
      return directManifest.version;
    }

    const signed = ready.envelope as { payload?: unknown };
    if (typeof signed.payload === 'string') {
      try {
        const payloadJson = Buffer.from(
          signed.payload.replace(/-/g, '+').replace(/_/g, '/'),
          'base64',
        ).toString('utf8');
        const parsed = JSON.parse(payloadJson);
        if (typeof parsed?.version === 'string') {
          return parsed.version;
        }
        if (typeof parsed?.manifest?.version === 'string') {
          return parsed.manifest.version;
        }
      } catch {
        // Continue to verifyAndDecodeUpdateManifest
      }
    }

    const payload = verifyAndDecodeUpdateManifest(ready.envelope);
    return typeof payload?.version === 'string' ? payload.version : null;
  } catch {
    return null;
  }
}

export function cleanupReadyUpdateAfterSuccess(
  store: { get: <T = unknown>(k: string) => T | null; delete: (k: string) => void },
  currentVersion: string,
  cleanupDownloader?: () => Promise<void>,
): void {
  try {
    const cached = store.get(READY_UPDATE_CACHE_KEY);
    const cachedVersion = extractReadyUpdateVersion(cached);
    if (
      cachedVersion &&
      valid(cachedVersion) &&
      valid(currentVersion) &&
      gt(cachedVersion, currentVersion)
    ) {
      // Newer hotfix is ready; do not wipe it or its staging directory
      return;
    }
    store.delete(READY_UPDATE_CACHE_KEY);
    if (cleanupDownloader) void cleanupDownloader();
  } catch {
    store.delete(READY_UPDATE_CACHE_KEY);
    if (cleanupDownloader) void cleanupDownloader();
  }
}

export function readInstallResult(currentVersion: string): AppUpdateInstallResult | null {
  try {
    const receiptPath = appUpdateInstallReceiptPath();
    const stat = fs.statSync(receiptPath);
    if (!stat.isFile() || stat.size > RECEIPT_MAX_BYTES) return null;
    const receipt: unknown = JSON.parse(
      fs.readFileSync(receiptPath, 'utf8').replace(/^\uFEFF/, ''),
    );
    if (!receipt || typeof receipt !== 'object') return null;
    const data = receipt as Partial<AppUpdateInstallReceipt>;
    if (
      data.schemaVersion !== 1 ||
      typeof data.attemptId !== 'string' ||
      typeof data.targetVersion !== 'string' ||
      !valid(data.targetVersion) ||
      typeof data.recordedAt !== 'number' ||
      !Number.isFinite(data.recordedAt) ||
      Date.now() - data.recordedAt > RECEIPT_MAX_AGE_MS ||
      data.recordedAt > Date.now() + 60_000
    )
      return null;
    if (
      data.status !== AppUpdateInstallOutcome.Pending &&
      data.status !== AppUpdateInstallOutcome.Succeeded &&
      data.status !== AppUpdateInstallOutcome.Failed
    )
      return null;
    const succeeded = valid(currentVersion) && !lt(currentVersion, data.targetVersion);
    const outcome = succeeded
      ? AppUpdateInstallOutcome.Succeeded
      : data.status === AppUpdateInstallOutcome.Failed ||
          data.status === AppUpdateInstallOutcome.Succeeded ||
          (data.status === AppUpdateInstallOutcome.Pending &&
            Date.now() - data.recordedAt > 5 * 60_000)
        ? AppUpdateInstallOutcome.Failed
        : AppUpdateInstallOutcome.Pending;
    return {
      outcome,
      targetVersion: data.targetVersion,
      detail:
        outcome === AppUpdateInstallOutcome.Failed
          ? typeof data.detail === 'string'
            ? data.detail.slice(0, 500)
            : 'The previous version is still running'
          : null,
      recordedAt: data.recordedAt,
    };
  } catch {
    return null;
  }
}
