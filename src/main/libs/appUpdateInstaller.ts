/**
 * Cross-platform (Windows + macOS) atomic directory swap handoff via the
 * native Go `zhiyuan-update-helper` binary.
 *
 * The helper is copied to the OS temp directory before spawning so it never
 * holds a handle inside the application installation directory being replaced.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

import { AppQuitOrigin, recordAppQuitOrigin } from '../appQuitOrigin';
import { resolveCurrentInstallDir } from './appUpdateDesyncDownloader';
import { appUpdateInstallInProgressPath } from './appUpdateInstallGuard';
import {
  appUpdateInstallReceiptPath,
  type AppUpdateInstallReceipt,
  writePendingInstallReceipt,
} from './appUpdateInstallReceipt';

/** How long the app waits for the helper to confirm it started before quitting. */
const HELPER_HANDOFF_TIMEOUT_MS = 5_000;
const HELPER_HANDOFF_POLL_MS = 50;

function resolveUpdateHelperBinaryPath(): string {
  const override = process.env.ZHIYUAN_UPDATE_HELPER_BIN?.trim();
  if (override) return override;
  const binaryName =
    process.platform === 'win32' ? 'zhiyuan-update-helper.exe' : 'zhiyuan-update-helper';
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'updater', binaryName);
  }
  return path.join(
    app.getAppPath(),
    'resources',
    'updater',
    `${process.platform}-${process.arch}`,
    binaryName,
  );
}

export async function installStagedDirectory(
  stagingDir: string,
  targetVersion: string,
  options?: { installDir?: string },
): Promise<void> {
  const stagingStat = await fs.promises.stat(stagingDir);
  if (!stagingStat.isDirectory()) {
    throw new Error('Staged update directory is missing');
  }

  const installDir = options?.installDir ?? resolveCurrentInstallDir();
  if (!installDir) {
    throw new Error('Unable to resolve the current application installation directory');
  }

  const helperSource = resolveUpdateHelperBinaryPath();
  const helperStat = await fs.promises.stat(helperSource).catch((): null => null);
  if (!helperStat?.isFile() || helperStat.size === 0) {
    throw new Error(`Update helper binary not found at ${helperSource}`);
  }

  const timestamp = Date.now();
  const tempDir = app.getPath('temp');
  const ext = process.platform === 'win32' ? '.exe' : '';
  const tempHelperPath = path.join(tempDir, `zhiyuan-update-helper-${timestamp}${ext}`);
  const logPath = path.join(tempDir, `zhiyuan-update-${timestamp}.log`);
  const handoffPath = path.join(tempDir, `zhiyuan-update-${timestamp}.started`);
  const lockFilePath = appUpdateInstallInProgressPath();
  const receiptPath = appUpdateInstallReceiptPath();
  const attemptId = crypto.randomUUID();

  await fs.promises.copyFile(helperSource, tempHelperPath);
  if (process.platform !== 'win32') {
    await fs.promises.chmod(tempHelperPath, 0o755);
  }

  const pendingReceipt: AppUpdateInstallReceipt = {
    schemaVersion: 1,
    attemptId,
    targetVersion,
    status: 'pending',
    detail: null,
    recordedAt: Date.now(),
  };
  await writePendingInstallReceipt(pendingReceipt);

  const args = [
    '--pid',
    String(process.pid),
    '--install-dir',
    installDir,
    '--staging-dir',
    stagingDir,
    '--relaunch-path',
    process.platform === 'darwin' ? installDir : process.execPath,
    '--receipt-path',
    receiptPath,
    '--handoff-path',
    handoffPath,
    '--lock-file',
    lockFilePath,
    '--log-path',
    logPath,
    '--target-version',
    targetVersion,
    '--attempt-id',
    attemptId,
  ];

  let helperPid: number | undefined;
  try {
    const helper = spawn(tempHelperPath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    await new Promise<void>((resolve, reject) => {
      helper.once('spawn', resolve);
      helper.once('error', reject);
    });
    helper.unref();
    helperPid = helper.pid;

    if (typeof helperPid === 'number' && helperPid > 0) {
      await fs.promises.writeFile(
        lockFilePath,
        JSON.stringify(
          {
            helperPid,
            startedAt: Date.now(),
            targetVersion,
          },
          null,
          2,
        ),
        'utf8',
      );
    }

    let helperStarted = false;
    const attempts = Math.ceil(HELPER_HANDOFF_TIMEOUT_MS / HELPER_HANDOFF_POLL_MS);
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (
        await fs.promises.stat(handoffPath).then(
          () => true,
          () => false,
        )
      ) {
        helperStarted = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, HELPER_HANDOFF_POLL_MS));
    }
    if (!helperStarted) {
      throw new Error('Update helper did not start within handoff timeout');
    }
  } catch (error) {
    if (typeof helperPid === 'number' && helperPid > 0) {
      try {
        process.kill(helperPid, 'SIGKILL');
      } catch {
        if (process.platform === 'win32') {
          try {
            spawn('taskkill', ['/F', '/PID', String(helperPid)], { windowsHide: true });
          } catch {
            // ignore
          }
        }
      }
    }
    await fs.promises.unlink(lockFilePath).catch((): undefined => undefined);
    await writePendingInstallReceipt({
      ...pendingReceipt,
      status: 'failed',
      detail: error instanceof Error ? error.message : 'Update helper failed to start',
    });
    throw error;
  }

  console.log(`[AppUpdate] Update helper PID: ${helperPid}, calling app.quit()`);
  recordAppQuitOrigin(AppQuitOrigin.UpdateInstall);
  app.quit();

  const forceExitTimer = setTimeout(() => {
    console.warn('[AppUpdate] App still alive after quit; forcing exit for update install.');
    app.exit(0);
  }, 20_000);
  forceExitTimer.unref();
}
