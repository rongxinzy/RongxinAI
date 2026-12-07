import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const appPath = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => appPath.userData } }));

import { AppUpdateInstallOutcome } from '../src/shared/appUpdate/constants';
import {
  checkWindowsUpdateInstallInProgress,
  UPDATE_INSTALL_IN_PROGRESS_FILENAME,
} from '../src/main/libs/appUpdateInstallGuard';
import {
  appUpdateInstallReceiptPath,
  readInstallResult,
  writePendingInstallReceipt,
  type AppUpdateInstallReceipt,
} from '../src/main/libs/appUpdateInstallReceipt';

const require = createRequire(import.meta.url);
const { resolveWindowsProduct } = require('../scripts/packaging/windows-product.cjs');

const temporaryDirectories: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(dir);
  return dir;
}

beforeEach(() => {
  appPath.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiyuan-acceptance-userdata-'));
  temporaryDirectories.push(appPath.userData);
});

afterEach(() => {
  for (const dir of temporaryDirectories.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors in tests
    }
  }
});

describe('Windows Installer & Online Incremental Updater Black-Box Acceptance', () => {
  describe('U-P0-3: Receipt Lifecycle & Hotfix Protection', () => {
    test('marks outcome as Succeeded when current version matches or exceeds targetVersion', async () => {
      const tempDir = createTempDir('zhiyuan-receipt-test-');
      const receiptFile = path.join(tempDir, 'app-update-install-result.json');

      const receipt: AppUpdateInstallReceipt = {
        schemaVersion: 1,
        attemptId: 'attempt-success-1',
        targetVersion: '2.5.0',
        status: 'succeeded',
        detail: null,
        recordedAt: Date.now(),
      };
      fs.writeFileSync(receiptFile, JSON.stringify(receipt));

      // Mock app.getPath('userData') via environment or direct file if needed
      // readInstallResult uses appUpdateInstallReceiptPath() which reads app.getPath('userData')
      // In the mock electron environment, userData points to tests/__mocks__ or a test folder.
      // Let's test writePendingInstallReceipt and readInstallResult with the mock:
      await writePendingInstallReceipt(receipt);
      const result = readInstallResult('2.5.0');
      expect(result).not.toBeNull();
      expect(result?.outcome).toBe(AppUpdateInstallOutcome.Succeeded);
      expect(result?.targetVersion).toBe('2.5.0');
    });

    test('marks outcome as Failed when current version is lower than targetVersion', async () => {
      const receipt: AppUpdateInstallReceipt = {
        schemaVersion: 1,
        attemptId: 'attempt-fail-1',
        targetVersion: '2.5.0',
        status: 'succeeded',
        detail: null,
        recordedAt: Date.now(),
      };
      await writePendingInstallReceipt(receipt);
      const result = readInstallResult('2.4.9');
      expect(result).not.toBeNull();
      expect(result?.outcome).toBe(AppUpdateInstallOutcome.Failed);
      expect(result?.targetVersion).toBe('2.5.0');
    });

    test('ignores expired receipts older than 24 hours', async () => {
      const expiredReceipt: AppUpdateInstallReceipt = {
        schemaVersion: 1,
        attemptId: 'attempt-expired-1',
        targetVersion: '2.5.0',
        status: 'succeeded',
        detail: null,
        recordedAt: Date.now() - 25 * 60 * 60 * 1000, // 25 hours ago
      };
      await writePendingInstallReceipt(expiredReceipt);
      const result = readInstallResult('2.5.0');
      expect(result).toBeNull();
    });
  });

  describe('U-P0-4: Mutual Exclusion Lock & Guard Cleanup', () => {
    test('reports missing when no lock file is present', () => {
      const tempDir = createTempDir('zhiyuan-guard-missing-');
      const lockPath = path.join(tempDir, UPDATE_INSTALL_IN_PROGRESS_FILENAME);

      const check = checkWindowsUpdateInstallInProgress({ markerPath: lockPath });
      expect(check.inProgress).toBe(false);
      expect(check.reason).toBe('missing');
    });

    test('detects active install when helper PID is alive and timestamp is recent', () => {
      const tempDir = createTempDir('zhiyuan-guard-active-');
      const lockPath = path.join(tempDir, UPDATE_INSTALL_IN_PROGRESS_FILENAME);

      const marker = {
        helperPid: process.pid, // current test runner PID is alive
        startedAt: Date.now(),
        targetVersion: '2.5.0',
      };
      fs.writeFileSync(lockPath, JSON.stringify(marker));

      const check = checkWindowsUpdateInstallInProgress({
        markerPath: lockPath,
        isPidAlive: () => true,
      });
      expect(check.inProgress).toBe(true);
      if (check.inProgress) {
        expect(check.marker.helperPid).toBe(process.pid);
        expect(check.marker.targetVersion).toBe('2.5.0');
      }
    });

    test('automatically removes stale lock file (> 15 minutes) and permits execution', () => {
      const tempDir = createTempDir('zhiyuan-guard-stale-');
      const lockPath = path.join(tempDir, UPDATE_INSTALL_IN_PROGRESS_FILENAME);

      const marker = {
        helperPid: process.pid,
        startedAt: Date.now() - 16 * 60 * 1000, // 16 minutes old
        targetVersion: '2.5.0',
      };
      fs.writeFileSync(lockPath, JSON.stringify(marker));

      const check = checkWindowsUpdateInstallInProgress({
        markerPath: lockPath,
        now: Date.now(),
        isPidAlive: () => true,
      });
      expect(check.inProgress).toBe(false);
      expect(check.reason).toBe('stale');
      expect(check.cleanedUp).toBe(true);
      expect(fs.existsSync(lockPath)).toBe(false);
    });

    test('automatically removes lock file with dead PID and permits execution', () => {
      const tempDir = createTempDir('zhiyuan-guard-dead-');
      const lockPath = path.join(tempDir, UPDATE_INSTALL_IN_PROGRESS_FILENAME);

      const marker = {
        helperPid: 99999999,
        startedAt: Date.now(),
        targetVersion: '2.5.0',
      };
      fs.writeFileSync(lockPath, JSON.stringify(marker));

      const check = checkWindowsUpdateInstallInProgress({
        markerPath: lockPath,
        isPidAlive: () => false,
      });
      expect(check.inProgress).toBe(false);
      expect(check.reason).toBe('dead_pid');
      expect(check.cleanedUp).toBe(true);
      expect(fs.existsSync(lockPath)).toBe(false);
    });
  });

  describe('I-P0-1: Product Isolation (Standard vs Enterprise)', () => {
    test('generates isolated product identities, appIds, and file targets', () => {
      const projectRoot = path.resolve('.');
      const standard = resolveWindowsProduct(projectRoot, false);
      const enterprise = resolveWindowsProduct(projectRoot, true);

      expect(standard.appId).toBe('com.zhiyuanagent.app');
      expect(enterprise.appId).toBe('com.zhiyuanagent.enterprise');

      expect(standard.appGuid).not.toBe(enterprise.appGuid);
      expect(standard.productName).not.toBe(enterprise.productName);
      expect(standard.sourceFileName).not.toBe(enterprise.sourceFileName);
      expect(standard.installedFileName).not.toBe(enterprise.installedFileName);

      // Verify directory isolation when properties are available
      if ('AppDataDirectoryName' in standard && 'AppDataDirectoryName' in enterprise) {
        expect(standard.AppDataDirectoryName).not.toBe(enterprise.AppDataDirectoryName);
      }
      if ('RuntimeDirectoryName' in standard && 'RuntimeDirectoryName' in enterprise) {
        expect(standard.RuntimeDirectoryName).not.toBe(enterprise.RuntimeDirectoryName);
      }
    });
  });

  describe('UI Design & Offline Zero-Remote-Asset Integrity', () => {
    test('preview/index.html strictly contains no remote CDN or HTTP resource links', () => {
      const previewHtmlPath = path.resolve('scripts/installer-shell/preview/index.html');
      const htmlContent = fs.readFileSync(previewHtmlPath, 'utf8');

      // Check for remote scripts or links
      const remoteLinkMatches = htmlContent.match(
        /<link[^>]+href=["'](https?:\/\/|\/\/)[^"']+["']/gi,
      );
      const remoteScriptMatches = htmlContent.match(
        /<script[^>]+src=["'](https?:\/\/|\/\/)[^"']+["']/gi,
      );
      const remoteCssUrlMatches = htmlContent.match(/url\(["']?(https?:|\/\/)[^"')]+["']?\)/gi);

      expect(remoteLinkMatches).toBeNull();
      expect(remoteScriptMatches).toBeNull();
      expect(remoteCssUrlMatches).toBeNull();
    });

    test('preview/index.html contains all fundamental workflow views', () => {
      const previewHtmlPath = path.resolve('scripts/installer-shell/preview/index.html');
      const htmlContent = fs.readFileSync(previewHtmlPath, 'utf8');

      expect(htmlContent).toContain('id="page-hero"');
      expect(htmlContent).toContain('id="page-uninstall"');
      expect(htmlContent).toContain('id="page-progress"');
      expect(htmlContent).toContain('id="page-complete"');
    });
  });
});
