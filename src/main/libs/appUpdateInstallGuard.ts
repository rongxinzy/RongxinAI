import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

export const UPDATE_INSTALL_IN_PROGRESS_FILENAME = 'update-install-in-progress.json';
export const UPDATE_INSTALL_GUARD_MAX_AGE_MS = 15 * 60 * 1000;

const MARKER_MAX_BYTES = 4096;
const MAX_FUTURE_SKEW_MS = 60_000;

export type UpdateInstallInProgressMarker = {
  helperPid: number;
  startedAt: number;
  targetVersion: string;
};

export type UpdateInstallGuardResult =
  | { inProgress: true; marker: UpdateInstallInProgressMarker }
  | {
      inProgress: false;
      reason: 'missing' | 'stale' | 'dead_pid' | 'invalid';
      cleanedUp: boolean;
    };

export function appUpdateInstallInProgressPath(userDataDir = app.getPath('userData')): string {
  return path.join(userDataDir, UPDATE_INSTALL_IN_PROGRESS_FILENAME);
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === 'EPERM';
  }
}

function removeMarkerQuietly(markerPath: string): boolean {
  try {
    fs.unlinkSync(markerPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks whether a Windows silent auto-update helper is currently running.
 *
 * When the marker is missing, startup continues normally. When the marker is
 * present, non-stale, and references a live helper PID, callers should exit
 * cleanly so the installer can finish without racing the app's sidecars.
 * Stale, malformed, or dead-PID markers are removed before continuing.
 */
export function checkWindowsUpdateInstallInProgress(options?: {
  markerPath?: string;
  now?: number;
  maxAgeMs?: number;
  isPidAlive?: (pid: number) => boolean;
}): UpdateInstallGuardResult {
  const markerPath = options?.markerPath ?? appUpdateInstallInProgressPath();
  let stat: fs.Stats;
  try {
    stat = fs.statSync(markerPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return { inProgress: false, reason: 'missing', cleanedUp: false };
    }
    return { inProgress: false, reason: 'invalid', cleanedUp: removeMarkerQuietly(markerPath) };
  }

  if (!stat.isFile() || stat.size > MARKER_MAX_BYTES) {
    return { inProgress: false, reason: 'invalid', cleanedUp: removeMarkerQuietly(markerPath) };
  }

  let parsed: unknown;
  try {
    const raw = fs.readFileSync(markerPath, 'utf8').replace(/^\uFEFF/, '');
    parsed = JSON.parse(raw);
  } catch {
    return { inProgress: false, reason: 'invalid', cleanedUp: removeMarkerQuietly(markerPath) };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { inProgress: false, reason: 'invalid', cleanedUp: removeMarkerQuietly(markerPath) };
  }

  const data = parsed as Partial<UpdateInstallInProgressMarker>;
  if (
    typeof data.helperPid !== 'number' ||
    !Number.isInteger(data.helperPid) ||
    data.helperPid <= 0 ||
    typeof data.startedAt !== 'number' ||
    !Number.isFinite(data.startedAt) ||
    typeof data.targetVersion !== 'string'
  ) {
    return { inProgress: false, reason: 'invalid', cleanedUp: removeMarkerQuietly(markerPath) };
  }

  const now = options?.now ?? Date.now();
  const maxAgeMs = options?.maxAgeMs ?? UPDATE_INSTALL_GUARD_MAX_AGE_MS;
  const ageMs = now - data.startedAt;
  if (ageMs >= maxAgeMs || data.startedAt > now + MAX_FUTURE_SKEW_MS) {
    return { inProgress: false, reason: 'stale', cleanedUp: removeMarkerQuietly(markerPath) };
  }

  const checkAlive = options?.isPidAlive ?? isProcessAlive;
  if (!checkAlive(data.helperPid)) {
    return { inProgress: false, reason: 'dead_pid', cleanedUp: removeMarkerQuietly(markerPath) };
  }

  return {
    inProgress: true,
    marker: {
      helperPid: data.helperPid,
      startedAt: data.startedAt,
      targetVersion: data.targetVersion,
    },
  };
}
