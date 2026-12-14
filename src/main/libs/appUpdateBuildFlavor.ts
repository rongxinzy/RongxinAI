/**
 * Build-flavor metadata read from the packaged `package.json`.
 *
 * The update target and the macOS auto-update opt-in are baked into the build,
 * so the coordinator asks this module instead of carrying the parsing itself.
 */
import { app } from 'electron';
import fs from 'fs';
import path from 'path';

type AppPackageJson = {
  zhiyuanUpdateVariant?: unknown;
  zhiyuanPackaging?: { edition?: unknown };
  zhiyuanMacAutoUpdateEnabled?: unknown;
};

function readAppPackageJson(): AppPackageJson | null {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'),
    ) as AppPackageJson;
  } catch {
    return null;
  }
}

/**
 * Resolve the packaged inference/update variant (`lite`, `cpu`, `cuda`, or `full`).
 * Reads explicit metadata from `package.json` on both Windows and macOS, falling back to
 * `cpu` on macOS and `lite` on Windows when unset.
 */
export function resolveBuildVariant(): string {
  const pkg = readAppPackageJson();
  const explicit = pkg?.zhiyuanUpdateVariant ?? pkg?.zhiyuanPackaging?.edition;
  if (typeof explicit === 'string') {
    const normalized = explicit.trim().toLowerCase();
    if (
      normalized === 'lite' ||
      normalized === 'full' ||
      normalized === 'cpu' ||
      normalized === 'cuda'
    ) {
      return normalized;
    }
  }
  if (process.platform === 'darwin') return 'cpu';
  return 'lite';
}

/**
 * A packaged macOS build opts in to in-place updates only after CI has signed
 * and notarized it and when it is not running from a read-only AppTranslocation
 * mount. Missing metadata falls back to the manual DMG download.
 */
export function isDesyncAutoUpdateEnabled(platform: string): boolean {
  if (platform === 'darwin') {
    if (!app.isPackaged) return true;
    if (process.execPath.includes('/AppTranslocation/')) return false;
    return readAppPackageJson()?.zhiyuanMacAutoUpdateEnabled === true;
  }
  return platform === 'win32';
}
