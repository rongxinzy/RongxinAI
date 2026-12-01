/**
 * Install-time support for the update coordinator: the freshness window,
 * staged directory verification, and the window handoff.
 */
import { BrowserWindow } from 'electron';
import fs from 'node:fs';

import type { AppUpdateInfo } from '../../shared/appUpdate/constants';
import { sha256FileHex } from './appUpdateDesyncDownloader';

/**
 * A ready update is re-checked against the manifest before installation only
 * when the last check is older than this window. Inside the window the signed
 * manifest that produced the ready state is still authoritative.
 */
const READY_FRESHNESS_WINDOW_MS = 10 * 60 * 1000;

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
