import fs from 'node:fs';
import { VelopackApp } from 'velopack';

import { resolveDefaultToolchainsRoot } from '../paths/appPaths';

export interface VelopackBootstrapOptions {
  isEnterprise: boolean;
  onUninstallCleanup?: () => void;
}

/**
 * Must run as early as possible in `src/main/main.ts` (before `app.whenReady()`).
 * Handles Velopack install/update/uninstall fast hooks on Windows and is a safe no-op in dev mode.
 */
export function runVelopackBootstrap(options: VelopackBootstrapOptions): void {
  try {
    VelopackApp.build()
      .setAutoApplyOnStartup(false)
      .onFirstRun(version => {
        console.log(`[Velopack] first run after install (version=${version})`);
      })
      .onRestarted(version => {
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
        // Remove default L2 toolchains directory while strictly preserving L3 userData.
        const defaultToolchainsDir = resolveDefaultToolchainsRoot({
          isEnterprise: options.isEnterprise,
        });
        try {
          if (fs.existsSync(defaultToolchainsDir)) {
            fs.rmSync(defaultToolchainsDir, { recursive: true, force: true });
          }
        } catch (error) {
          console.warn(
            `[Velopack] could not remove default toolchains dir ${defaultToolchainsDir}:`,
            error,
          );
        }
      })
      .run();
  } catch (error) {
    // Non-installed dev runs or test doubles without a Velopack locator should continue normally.
    console.debug('[Velopack] bootstrap skipped outside installed environment:', error);
  }
}
