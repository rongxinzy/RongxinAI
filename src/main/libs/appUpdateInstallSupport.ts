/**
 * Install-time support for the update coordinator: the freshness window,
 * staged directory verification, and the window handoff.
 */
import { BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

import {
  type AppUpdateInfo,
  type AppUpdateRuntimeState,
  type AppUpdateSource,
  AppUpdateStatus,
} from '../../shared/appUpdate/constants';
import { sha256FileHex } from './appUpdateDesyncDownloader';
import type { UpdateTarget } from './appUpdateManifest';
import type { ReadyUpdateCache } from './appUpdateReadyCache';

/**
 * A ready update is re-checked against the manifest before installation only
 * when the last check is older than this window. Inside the window the signed
 * manifest that produced the ready state is still authoritative.
 */
const READY_FRESHNESS_WINDOW_MS = 10 * 60 * 1000;

export type PendingReadyUpdate = ReadyUpdateCache & {
  info: AppUpdateInfo;
  source: AppUpdateSource;
};

export type VerifiedUpdate = {
  envelope: unknown;
  info: AppUpdateInfo;
  target: UpdateTarget;
};

export type AppUpdateInstallCoordinatorResult = {
  success: boolean;
  state: AppUpdateRuntimeState;
  error?: string;
};

export const initialAppUpdateState = (): AppUpdateRuntimeState => ({
  status: AppUpdateStatus.Idle,
  source: null,
  info: null,
  progress: null,
  lastCheckedAt: null,
  readyFilePath: null,
  readyFileHash: null,
  errorMessage: null,
  failureStage: null,
  lastInstallResult: null,
});

export function isReadyUpdateStale(lastCheckedAt: number | null, now = Date.now()): boolean {
  return lastCheckedAt === null || now - lastCheckedAt > READY_FRESHNESS_WINDOW_MS;
}

/**
 * Verifies that the staged application directory and its `.caidx` index are
 * still intact on disk and match the Ed25519-signed manifest before invoking
 * the native update helper.
 */
export async function verifyReadyUpdateDirectory(
  stagingDir: string,
  indexPath: string,
  info: AppUpdateInfo,
  expectedIndexSha256: string,
): Promise<void> {
  const stagingStat = await fs.promises.stat(stagingDir);
  if (!stagingStat.isDirectory()) {
    throw new Error('Staged update directory is no longer valid');
  }
  const entries = await fs.promises.readdir(stagingDir);
  if (entries.length === 0) {
    throw new Error('Staged update directory is empty');
  }
  const indexStat = await fs.promises.stat(indexPath);
  if (!indexStat.isFile() || indexStat.size !== info.desync.indexSize) {
    throw new Error('Staged desync index file is no longer valid');
  }
  const actualHash = await sha256FileHex(indexPath);
  if (actualHash !== expectedIndexSha256 || actualHash !== info.desync.indexSha256) {
    throw new Error('Staged desync index checksum verification failed');
  }

  // U-P0-2: Verify core application files (resources/app.asar OR root app.asar, core executables)
  const asarCandidates = [
    path.join(stagingDir, 'resources', 'app.asar'),
    path.join(stagingDir, 'app.asar'),
    path.join(stagingDir, 'Contents', 'Resources', 'app.asar'),
  ];
  let foundAsarPath: string | null = null;
  for (const candidate of asarCandidates) {
    try {
      const s = await fs.promises.stat(candidate);
      if (s.isFile() && s.size > 0) {
        foundAsarPath = candidate;
        break;
      }
    } catch {
      // continue
    }
  }
  if (!foundAsarPath) {
    throw new Error('Staged update directory is missing required app.asar payload');
  }

  // Check that any core executables found are non-empty
  for (const entry of entries) {
    if (entry.toLowerCase().endsWith('.exe')) {
      const exeStat = await fs.promises.stat(path.join(stagingDir, entry)).catch((): null => null);
      if (exeStat && exeStat.size === 0) {
        throw new Error(`Staged executable ${entry} is corrupted (0 bytes)`);
      }
    }
  }
}

/**
 * Checks whether staged files on disk are completely valid for offline installation.
 */
export async function canProceedOfflineWithReadyUpdate(
  readyFilePath: string,
  indexPath: string,
  info: AppUpdateInfo,
  readyFileHash: string,
): Promise<boolean> {
  try {
    await verifyReadyUpdateDirectory(readyFilePath, indexPath, info, readyFileHash);
    return true;
  } catch {
    return false;
  }
}

/** Hides the visible windows while the installer handoff runs; returns them for a restore. */
export function hideWindowsForInstall(): BrowserWindow[] {
  const hidden: BrowserWindow[] = [];
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || !window.isVisible()) continue;
    window.hide();
    hidden.push(window);
  }
  return hidden;
}

export function restoreHiddenWindows(windows: BrowserWindow[]): void {
  for (const window of windows) {
    if (window.isDestroyed()) continue;
    window.show();
    window.focus();
  }
}
