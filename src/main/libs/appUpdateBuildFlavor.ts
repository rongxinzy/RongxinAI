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
 * Windows: `lite`, `cpu`, `cuda` or `full` (unknown builds fall back to `lite`).
 * macOS: `cpu` (matches `MACOS_INFERENCE_VARIANTS` in release scripts).
 */
export function resolveBuildVariant(): string {
  if (process.platform === 'darwin') return 'cpu';
  if (process.platform !== 'win32') return 'lite';
  const variant = readAppPackageJson()?.zhiyuanUpdateVariant;
  if (typeof variant !== 'string') return 'lite';
  const normalized = variant.trim().toLowerCase();
  if (normalized === 'full' || normalized === 'cpu' || normalized === 'cuda') return normalized;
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
