import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: () => os.tmpdir(),
  },
  BrowserWindow: {
    getAllWindows: () => [],
  },
}));

import type { AppUpdateInfo } from '../src/shared/appUpdate/constants';
import {
  verifyReadyUpdateDirectory,
  canProceedOfflineWithReadyUpdate,
  isReadyUpdateStale,
} from '../src/main/libs/appUpdateInstallSupport';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors in tests
    }
  }
});

describe('Challenger Stress Suite: Staged Verification, Quiet Winter UI & DPI', () => {
  describe('Focus 3: Staged Directory Verification & Integrity Enforcement', () => {
    function createMockUpdateInfo(indexSize: number, indexSha256: string): AppUpdateInfo {
      return {
        latestVersion: '2.0.0',
        url: 'https://example.com/setup.exe',
        expectedSize: 100,
        expectedSha256: indexSha256,
        manualDownloadOnly: false,
        mandatory: false,
        minimumSupportedVersion: null,
        desync: {
          format: 'caidx',
          indexUrl: 'https://example.com/update.caidx',
          indexSize,
          indexSha256,
          chunkStores: [],
          unpackedSize: 100,
        },
      };
    }

    test('rejects non-existent or empty staging directory', async () => {
      const nonExistent = path.join(makeTempDir('stage-none-'), 'not-here');
      const fakeIndex = path.join(makeTempDir('stage-idx-'), 'index.caidx');
      fs.writeFileSync(fakeIndex, 'caidx-data');
      const info = createMockUpdateInfo(10, 'dummy-hash');

      await expect(
        verifyReadyUpdateDirectory(nonExistent, fakeIndex, info, 'dummy-hash'),
      ).rejects.toThrow();

      const fileAsDir = path.join(makeTempDir('stage-file-'), 'file-staging');
      fs.writeFileSync(fileAsDir, 'not a directory');
      await expect(
        verifyReadyUpdateDirectory(fileAsDir, fakeIndex, info, 'dummy-hash'),
      ).rejects.toThrow('Staged update directory is no longer valid');

      const emptyDir = makeTempDir('stage-empty-');
      await expect(
        verifyReadyUpdateDirectory(emptyDir, fakeIndex, info, 'dummy-hash'),
      ).rejects.toThrow('Staged update directory is empty');
    });

    test('rejects missing or checksum-mismatched .caidx index file', async () => {
      const stagingDir = makeTempDir('stage-valid-');
      fs.writeFileSync(path.join(stagingDir, 'app.asar'), 'asar-content');

      const indexDir = makeTempDir('stage-idx-');
      const indexPath = path.join(indexDir, 'manifest.caidx');
      fs.writeFileSync(indexPath, 'correct-content');
      const correctHash = crypto.createHash('sha256').update('correct-content').digest('hex');

      const info = createMockUpdateInfo(fs.statSync(indexPath).size, correctHash);

      await expect(
        verifyReadyUpdateDirectory(stagingDir, indexPath, info, 'wrong-hash'),
      ).rejects.toThrow('Staged desync index checksum verification failed');

      const infoBadSize = createMockUpdateInfo(999999, correctHash);
      await expect(
        verifyReadyUpdateDirectory(stagingDir, indexPath, infoBadSize, correctHash),
      ).rejects.toThrow('Staged desync index file is no longer valid');
    });

    test('verifies presence of app.asar in resources/app.asar, root app.asar, or Contents/Resources', async () => {
      const indexDir = makeTempDir('stage-asar-idx-');
      const indexPath = path.join(indexDir, 'valid.caidx');
      fs.writeFileSync(indexPath, 'index');
      const hash = crypto.createHash('sha256').update('index').digest('hex');
      const info = createMockUpdateInfo(fs.statSync(indexPath).size, hash);

      const stageNoAsar = makeTempDir('stage-no-asar-');
      fs.writeFileSync(path.join(stageNoAsar, 'other.txt'), 'content');
      await expect(verifyReadyUpdateDirectory(stageNoAsar, indexPath, info, hash)).rejects.toThrow(
        'Staged update directory is missing required app.asar payload',
      );

      const stageZeroAsar = makeTempDir('stage-zero-asar-');
      fs.writeFileSync(path.join(stageZeroAsar, 'app.asar'), '');
      await expect(
        verifyReadyUpdateDirectory(stageZeroAsar, indexPath, info, hash),
      ).rejects.toThrow('Staged update directory is missing required app.asar payload');

      const stageResources = makeTempDir('stage-resources-');
      fs.mkdirSync(path.join(stageResources, 'resources'));
      fs.writeFileSync(path.join(stageResources, 'resources', 'app.asar'), 'valid-asar');
      await expect(
        verifyReadyUpdateDirectory(stageResources, indexPath, info, hash),
      ).resolves.toBeUndefined();

      const stageMac = makeTempDir('stage-mac-');
      fs.mkdirSync(path.join(stageMac, 'Contents', 'Resources'), { recursive: true });
      fs.writeFileSync(path.join(stageMac, 'Contents', 'Resources', 'app.asar'), 'valid-mac-asar');
      await expect(
        verifyReadyUpdateDirectory(stageMac, indexPath, info, hash),
      ).resolves.toBeUndefined();
    });

    test('rejects 0-byte corrupt executables in staging directory', async () => {
      const stageDir = makeTempDir('stage-corrupt-exe-');
      fs.writeFileSync(path.join(stageDir, 'app.asar'), 'asar-data');
      fs.writeFileSync(path.join(stageDir, 'ZhiYuan.exe'), '');

      const indexDir = makeTempDir('stage-corrupt-idx-');
      const indexPath = path.join(indexDir, 'valid.caidx');
      fs.writeFileSync(indexPath, 'index');
      const hash = crypto.createHash('sha256').update('index').digest('hex');
      const info = createMockUpdateInfo(fs.statSync(indexPath).size, hash);

      await expect(verifyReadyUpdateDirectory(stageDir, indexPath, info, hash)).rejects.toThrow(
        'Staged executable ZhiYuan.exe is corrupted (0 bytes)',
      );
    });

    test('canProceedOfflineWithReadyUpdate returns true for sound directory and false for corrupted directory', async () => {
      const stageDir = makeTempDir('stage-offline-');
      fs.writeFileSync(path.join(stageDir, 'app.asar'), 'asar-data');
      fs.writeFileSync(path.join(stageDir, 'ZhiYuan.exe'), 'exe-data');

      const indexDir = makeTempDir('stage-offline-idx-');
      const indexPath = path.join(indexDir, 'valid.caidx');
      fs.writeFileSync(indexPath, 'index');
      const hash = crypto.createHash('sha256').update('index').digest('hex');
      const info = createMockUpdateInfo(fs.statSync(indexPath).size, hash);

      const sound = await canProceedOfflineWithReadyUpdate(stageDir, indexPath, info, hash);
      expect(sound).toBe(true);

      const corrupted = await canProceedOfflineWithReadyUpdate(
        stageDir,
        indexPath,
        info,
        'wrong-hash',
      );
      expect(corrupted).toBe(false);
    });

    test('isReadyUpdateStale accurately tracks 10-minute freshness window', () => {
      const now = 1_700_000_000_000;
      expect(isReadyUpdateStale(null, now)).toBe(true);
      expect(isReadyUpdateStale(now - 9 * 60 * 1000, now)).toBe(false);
      expect(isReadyUpdateStale(now - 11 * 60 * 1000, now)).toBe(true);
    });
  });

  describe('Focus 5: Quiet Winter UI Assets & Zero-Remote-Asset Rule', () => {
    const previewHtmlPath = path.resolve('scripts/installer-shell/preview/index.html');
    const previewHtml = fs.readFileSync(previewHtmlPath, 'utf8');

    test('strictly enforces zero external network calls (no CDNs, external fonts, or analytics)', () => {
      expect(previewHtml.match(/<link[^>]+href=["'](https?:\/\/|\/\/)[^"']+["']/gi)).toBeNull();
      expect(previewHtml.match(/<script[^>]+src=["'](https?:\/\/|\/\/)[^"']+["']/gi)).toBeNull();
      expect(previewHtml.match(/<iframe[^>]+src=["'](https?:\/\/|\/\/)[^"']+["']/gi)).toBeNull();
      expect(previewHtml.match(/url\(["']?(https?:|\/\/)[^"')]+["']?\)/gi)).toBeNull();
      expect(previewHtml.match(/@import\s+["']?(https?:|\/\/)[^"';]+/gi)).toBeNull();

      expect(previewHtml).not.toContain('fonts.googleapis.com');
      expect(previewHtml).not.toContain('fonts.gstatic.com');
      expect(previewHtml).not.toContain('cdnjs.cloudflare.com');
      expect(previewHtml).not.toContain('cdn.jsdelivr.net');
      expect(previewHtml).not.toContain('unpkg.com');
    });

    test('adheres to Quiet Winter v6.0/v6.1 visual tokens (monochromatic, modern sans-serif, 10px radius, 36px buttons)', () => {
      expect(previewHtml).toContain('"Segoe UI Variable"');
      expect(previewHtml).toContain('"Microsoft YaHei UI"');
      expect(previewHtml).not.toContain('Songti');
      expect(previewHtml).not.toContain('SimSun');

      expect(previewHtml).toContain('--brand: #0a0a0b');
      expect(previewHtml).toContain('--surface: #ffffff');
      expect(previewHtml).toContain('--surface-secondary: #fafafa');
      expect(previewHtml).toContain('--brand: #f4f4f6');
      expect(previewHtml).toContain('--surface: #0a0a0b');

      expect(previewHtml).toMatch(/\.btn\s*\{[^}]*height:\s*36px/);
      expect(previewHtml).toMatch(/\.btn\s*\{[^}]*border-radius:\s*10px/);
      expect(previewHtml).not.toMatch(/\.btn\s*\{[^}]*border-radius:\s*9999px/);
      expect(previewHtml).toContain('zhiyuan-logo-dark-1600.png');
      expect(previewHtml).toContain('stroke="var(--surface)"');
    });

    test('includes all required error, upgrade, and accessibility elements', () => {
      expect(previewHtml).toContain('id="page-error"');
      expect(previewHtml).toContain('id="errorTitle"');
      expect(previewHtml).toContain('id="errorSummary"');
      expect(previewHtml).toContain('id="errorDetailCode"');
      expect(previewHtml).toContain('id="btnCopyDiag"');
      expect(previewHtml).toContain('id="btnOpenLogs"');
      expect(previewHtml).toContain('id="btnRetryError"');

      expect(previewHtml).toContain('id="versionBadge"');
      expect(previewHtml).toContain('id="installedVersionText"');
      expect(previewHtml).toContain('id="targetVersionText"');
      expect(previewHtml).toContain('id="upgradeNotice"');

      expect(previewHtml).toContain('role="checkbox"');
      expect(previewHtml).toContain('aria-checked');
      expect(previewHtml).toContain('role="status"');
      expect(previewHtml).toContain('aria-label');
      expect(previewHtml).toContain('id="uacHint"');
    });
  });

  describe('Focus 6: High DPI Client Size Calculation Edge Cases in WindowFit', () => {
    const DesignWidth = 860;
    const DesignHeight = 560;
    const MinWidth = 600;
    const MinHeight = 400;
    const EdgeMargin = 32;
    const AbsoluteFloor = 320;

    function clampToDesign(design: number, minimum: number, available: number): number {
      return Math.min(
        design,
        available >= minimum ? available : Math.max(AbsoluteFloor, available),
      );
    }

    function fit(workAreaWidth: number, workAreaHeight: number, dpiScale: number) {
      const scale = dpiScale > 0 ? dpiScale : 1;
      const availableWidth = Math.floor(workAreaWidth / scale) - EdgeMargin;
      const availableHeight = Math.floor(workAreaHeight / scale) - EdgeMargin;
      return {
        width: clampToDesign(DesignWidth, MinWidth, availableWidth),
        height: clampToDesign(DesignHeight, MinHeight, availableHeight),
      };
    }

    test('keeps full design size on standard and high-resolution monitors', () => {
      expect(fit(1920, 1080, 1.0)).toEqual({ width: 860, height: 560 });
      expect(fit(1920, 1080, 1.25)).toEqual({ width: 860, height: 560 });
      expect(fit(1920, 1080, 1.5)).toEqual({ width: 860, height: 560 });
      expect(fit(2560, 1440, 1.0)).toEqual({ width: 860, height: 560 });
      expect(fit(2560, 1440, 1.5)).toEqual({ width: 860, height: 560 });
      expect(fit(3840, 2160, 2.0)).toEqual({ width: 860, height: 560 });
    });

    test('properly shrinks on laptop screens under 150% and 200% scaling', () => {
      expect(fit(1280, 720, 1.5)).toEqual({ width: 821, height: 448 });
      expect(fit(1366, 768, 2.0)).toEqual({ width: 651, height: 352 });
    });

    test('handles extreme or degenerate scale factors without NaN or zero division', () => {
      expect(fit(1920, 1080, 0)).toEqual({ width: 860, height: 560 });
      expect(fit(1920, 1080, -1.5)).toEqual({ width: 860, height: 560 });

      const res400 = fit(1920, 1080, 4.0);
      expect(res400.width).toBeGreaterThanOrEqual(AbsoluteFloor);
      expect(res400.height).toBeGreaterThanOrEqual(AbsoluteFloor);
    });

    test('physical client size strictly fits within physical work area across all DPI scales', () => {
      const testCases = [
        { w: 1024, h: 600, scale: 1.0 },
        { w: 1280, h: 720, scale: 1.25 },
        { w: 1280, h: 720, scale: 1.5 },
        { w: 1366, h: 768, scale: 1.5 },
        { w: 1366, h: 768, scale: 2.0 },
        { w: 1920, h: 1080, scale: 1.0 },
        { w: 1920, h: 1080, scale: 1.5 },
        { w: 1920, h: 1080, scale: 2.0 },
        { w: 2560, h: 1440, scale: 1.5 },
        { w: 3840, h: 2160, scale: 2.5 },
      ];

      for (const tc of testCases) {
        const logical = fit(tc.w, tc.h, tc.scale);
        const physicalWidth = Math.floor(logical.width * tc.scale);
        const physicalHeight = Math.floor(logical.height * tc.scale);

        expect(physicalWidth).toBeLessThanOrEqual(tc.w);
        expect(physicalHeight).toBeLessThanOrEqual(tc.h);
      }
    });
  });
});
