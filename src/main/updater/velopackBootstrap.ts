import fs from 'node:fs';
import path from 'node:path';
import { VelopackApp } from 'velopack';

import { resolveDefaultToolchainsRoot } from '../paths/appPaths';
import { recoverSetupModels, windowsModelPaths } from '../paths/windowsModelStorage';
import {
  isManagedToolchainEntryName,
  resolveLocationPointerPath,
} from '../toolchains/toolchainManager';

export interface VelopackBootstrapOptions {
  isEnterprise: boolean;
  onUninstallCleanup?: () => void;
}

let restartedUpdateVersion: string | null = null;

export function getRestartedUpdateVersion(): string | null {
  return restartedUpdateVersion;
}

function removeManagedSubdirsSync(rootDir: string): void {
  if (!fs.existsSync(rootDir)) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !isManagedToolchainEntryName(entry.name)) continue;
    try {
      fs.rmSync(path.join(rootDir, entry.name), { recursive: true, force: true });
    } catch (error) {
      console.warn(`[Velopack] could not remove managed toolchain ${entry.name}:`, error);
    }
  }
}

function readCustomToolchainsRootSync(defaultRootDir: string): string | null {
  const pointerPath = resolveLocationPointerPath(defaultRootDir);
  if (!fs.existsSync(pointerPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(pointerPath, 'utf8')) as { rootDir?: unknown };
    return typeof parsed.rootDir === 'string' && parsed.rootDir.trim()
      ? parsed.rootDir.trim()
      : null;
  } catch {
    return null;
  }
}

/**
 * Must run as early as possible in `src/main/main.ts` (before `app.whenReady()`).
 * Handles Velopack install/update/uninstall fast hooks on Windows and is a safe no-op in dev mode.
 */
export function runVelopackBootstrap(options: VelopackBootstrapOptions): void {
  try {
    VelopackApp.build()
      .setAutoApplyOnStartup(false)
      .onAfterInstallFastCallback(() => {
        const paths = windowsModelPaths(options.isEnterprise);
        if (path.relative(paths.install, path.dirname(path.dirname(process.execPath))) === '') {
          recoverSetupModels(paths);
        }
      })
      .onFirstRun(version => {
        console.log(`[Velopack] first run after install (version=${version})`);
      })
      .onRestarted(version => {
        restartedUpdateVersion = version?.trim() || null;
        console.log(`[Velopack] restarted after update (version=${version})`);
      })
      .onBeforeUninstallFastCallback(version => {
        console.log(
          `[Velopack] cleaning managed L2 toolchains before uninstall (version=${version})`,
        );
        if (options.onUninstallCleanup) {
          options.onUninstallCleanup();
          return;
        }
        // Clean only managed `<kind>-*` / `.staging-*` directories from both default and custom
        // L2 roots while strictly preserving L3 userData and any unrelated user files.
        const defaultRootDir = resolveDefaultToolchainsRoot({
          isEnterprise: options.isEnterprise,
        });
        const customRootDir = readCustomToolchainsRootSync(defaultRootDir);
        removeManagedSubdirsSync(defaultRootDir);
        if (customRootDir && path.resolve(customRootDir) !== path.resolve(defaultRootDir)) {
          removeManagedSubdirsSync(customRootDir);
        }
        try {
          fs.rmSync(resolveLocationPointerPath(defaultRootDir), { force: true });
        } catch {
          // Best-effort cleanup of pointer file.
        }
      })
      .run();
  } catch (error) {
    // Non-installed dev runs or test doubles without a Velopack locator should continue normally.
    console.debug('[Velopack] bootstrap skipped outside installed environment:', error);
  }
}
