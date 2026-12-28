import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { UpdateInfo, UpdateOptions, VelopackAsset } from 'velopack';

import {
  AppUpdateChannelPreference,
  AppUpdateFailureStage,
  AppUpdateInstallOutcome,
  AppUpdateSource,
  AppUpdateStatus,
} from '../../shared/appUpdate/constants';
import { TelemetryEvent } from '../../shared/telemetry/constants';
import type { SqliteStore } from '../sqliteStore';
import {
  buildVelopackChannelName,
  buildVelopackFeedUrl,
  VelopackUpdateCoordinator,
  type VelopackClient,
} from './velopackUpdater';

class MemoryStore {
  private readonly values = new Map<string, unknown>();

  get<T>(key: string): T | undefined {
    return this.values.get(key) as T | undefined;
  }

  set(key: string, value: unknown): void {
    this.values.set(key, value);
  }
}

const tempDirs: string[] = [];

function createTempPackagesDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiyuan-updater-unit-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeAsset(
  version: string,
  payload: Buffer = Buffer.from(`pkg-${version}`),
): VelopackAsset {
  return {
    PackageId: 'ZhiYuanAgent',
    Version: version,
    Type: 'Full',
    FileName: `ZhiYuanAgent-${version}-full.nupkg`,
    SHA1: createHash('sha1').update(payload).digest('hex'),
    SHA256: createHash('sha256').update(payload).digest('hex'),
    Size: payload.length,
    NotesMarkdown: '',
    NotesHtml: '',
  };
}

describe('VelopackUpdateCoordinator', () => {
  test('builds deterministic platform/arch/edition/channel feed URLs and rejects Linux', () => {
    expect(
      buildVelopackChannelName({
        platform: 'win32',
        arch: 'x64',
        edition: 'lite',
        channel: AppUpdateChannelPreference.Stable,
      }),
    ).toBe('win-x64-lite-stable');

    expect(
      buildVelopackFeedUrl({
        platform: 'darwin',
        arch: 'arm64',
        edition: 'lite',
        channel: AppUpdateChannelPreference.Beta,
      }),
    ).toBe('https://updates.rongxzyai.com/v2/velopack/osx-arm64-lite-beta');

    expect(() =>
      buildVelopackChannelName({
        platform: 'linux',
        arch: 'x64',
        edition: 'lite',
        channel: AppUpdateChannelPreference.Stable,
      }),
    ).toThrow(/not supported/);
  });

  test('skips the update feed when online updates are disabled or the platform is unsupported', async () => {
    const createClient = vi.fn();
    const disabledCoordinator = new VelopackUpdateCoordinator(
      new MemoryStore() as unknown as SqliteStore,
      {
        onlineUpdateEnabled: false,
        platform: 'win32',
        createClient,
        broadcastState: () => {},
      },
    );

    const disabledResult = await disabledCoordinator.checkNow({ source: AppUpdateSource.Manual });
    expect(disabledResult.success).toBe(true);
    expect(disabledResult.updateFound).toBe(false);
    expect(disabledResult.state.status).toBe(AppUpdateStatus.UpToDate);
    await disabledCoordinator.retryDownload();
    expect((await disabledCoordinator.installReadyUpdate()).success).toBe(false);
    expect(createClient).not.toHaveBeenCalled();

    const linuxCoordinator = new VelopackUpdateCoordinator(
      new MemoryStore() as unknown as SqliteStore,
      {
        platform: 'linux',
        createClient,
        broadcastState: () => {},
      },
    );
    const linuxResult = await linuxCoordinator.checkNow({ source: AppUpdateSource.Auto });
    expect(linuxResult.success).toBe(true);
    expect(linuxResult.updateFound).toBe(false);
    expect(createClient).not.toHaveBeenCalled();
  });

  test('normalizes progress to 0..1, points url to Setup.exe, and supports install retry after failure', async () => {
    const packagesDir = createTempPackagesDir();
    const payload = Buffer.from('verified-nupkg-2026.12.12');
    const asset = makeAsset('2026.12.12', payload);
    const updateInfo: UpdateInfo = {
      TargetFullRelease: asset,
      DeltasToTarget: [],
      IsDowngrade: false,
    };

    const waitExitThenApplyUpdate = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('temporary AV lock');
      })
      .mockImplementationOnce(() => {});
    const quitApp = vi.fn();
    const hideWindows = vi.fn();
    const restoreWindows = vi.fn();
    const seenPercents: Array<number | undefined> = [];
    const seenOptions: UpdateOptions[] = [];

    const client: VelopackClient = {
      getCurrentVersion: () => '2026.12.11',
      getUpdatePendingRestart: () => null,
      checkForUpdatesAsync: async () => updateInfo,
      downloadUpdateAsync: async (_info, onProgress) => {
        onProgress?.(25);
        fs.writeFileSync(path.join(packagesDir, asset.FileName), payload);
        onProgress?.(100);
      },
      waitExitThenApplyUpdate,
    };

    const coordinator = new VelopackUpdateCoordinator(new MemoryStore() as unknown as SqliteStore, {
      platform: 'win32',
      arch: 'x64',
      edition: 'lite',
      packagesDir,
      createClient: (_feedUrl, options) => {
        seenOptions.push(options);
        return client;
      },
      quitApp,
      hideWindows,
      restoreWindows,
      broadcastState: state => {
        if (state.status === AppUpdateStatus.Downloading) {
          seenPercents.push(state.progress?.percent);
        }
      },
    });

    const checkResult = await coordinator.checkNow({ manual: true });
    expect(checkResult.success).toBe(true);
    expect(checkResult.updateFound).toBe(true);
    expect(checkResult.state.status).toBe(AppUpdateStatus.Ready);
    expect(checkResult.state.readyFilePath).toBe(path.join(packagesDir, asset.FileName));
    expect(checkResult.state.readyFileHash).toBe(asset.SHA256);
    expect(checkResult.state.progress?.percent).toBe(1);
    // Progress emitted to AboutSettingsPanel must be 0..1 (never 0..100).
    expect(seenPercents).toEqual([0, 0.25, 1]);
    // Standalone fallback URL must point to Setup.exe, not raw .nupkg.
    expect(checkResult.state.info?.url).toBe(
      'https://updates.rongxzyai.com/v2/velopack/win-x64-lite-stable/ZhiYuanAgent-win-x64-lite-stable-Setup.exe',
    );
    expect(seenOptions[0]?.ExplicitChannel).toBe('win-x64-lite-stable');

    // First install attempt fails -> restores windows & transitions to Error(Install) -> Retry MUST succeed.
    const firstInstall = await coordinator.installReadyUpdate();
    expect(firstInstall.success).toBe(false);
    expect(firstInstall.state.status).toBe(AppUpdateStatus.Error);
    expect(firstInstall.state.failureStage).toBe(AppUpdateFailureStage.Install);
    expect(hideWindows).toHaveBeenCalledTimes(1);
    expect(restoreWindows).toHaveBeenCalledTimes(1);
    expect(quitApp).not.toHaveBeenCalled();

    const retryInstall = await coordinator.installReadyUpdate();
    expect(retryInstall.success).toBe(true);
    expect(hideWindows).toHaveBeenCalledTimes(2);
    expect(restoreWindows).toHaveBeenCalledTimes(1);
    expect(waitExitThenApplyUpdate).toHaveBeenCalledTimes(2);
    expect(quitApp).toHaveBeenCalledOnce();
  });

  test('returns success=false on download failure and ignores stale progress after cancel', async () => {
    const asset = makeAsset('2026.12.12');
    const failingClient: VelopackClient = {
      getCurrentVersion: () => '2026.12.11',
      getUpdatePendingRestart: () => null,
      checkForUpdatesAsync: async () => ({
        TargetFullRelease: asset,
        DeltasToTarget: [],
        IsDowngrade: false,
      }),
      downloadUpdateAsync: async () => {
        throw new Error('network reset');
      },
      waitExitThenApplyUpdate: vi.fn(),
    };

    const onTelemetryEvent = vi.fn();
    const coordinator = new VelopackUpdateCoordinator(new MemoryStore() as unknown as SqliteStore, {
      platform: 'darwin',
      arch: 'arm64',
      edition: 'lite',
      createClient: () => failingClient,
      broadcastState: () => {},
      onTelemetryEvent,
    });

    const result = await coordinator.checkNow({ source: AppUpdateSource.Auto });
    expect(result.success).toBe(false);
    expect(result.state.status).toBe(AppUpdateStatus.Error);
    expect(result.state.failureStage).toBe(AppUpdateFailureStage.Download);
    expect(result.state.errorMessage).toContain('network reset');
    expect(onTelemetryEvent).toHaveBeenCalledWith(
      TelemetryEvent.UpdateFailed,
      AppUpdateFailureStage.Download,
    );
    expect(result.state.info?.url).toBe(
      'https://updates.rongxzyai.com/v2/velopack/osx-arm64-lite-stable/ZhiYuanAgent-osx-arm64-lite-stable-Setup.pkg',
    );

    // Cancel token ignores progress callbacks after cancelDownload().
    let triggerLateProgress: ((p: number) => void) | undefined;
    let finishDownload!: () => void;
    const slowClient: VelopackClient = {
      getCurrentVersion: () => '2026.12.11',
      getUpdatePendingRestart: () => null,
      checkForUpdatesAsync: async () => ({
        TargetFullRelease: asset,
        DeltasToTarget: [],
        IsDowngrade: false,
      }),
      downloadUpdateAsync: async (_info, onProgress) => {
        triggerLateProgress = onProgress;
        await new Promise<void>(resolve => {
          finishDownload = resolve;
        });
      },
      waitExitThenApplyUpdate: vi.fn(),
    };
    const cancelCoord = new VelopackUpdateCoordinator(new MemoryStore() as unknown as SqliteStore, {
      platform: 'darwin',
      arch: 'arm64',
      edition: 'lite',
      createClient: () => slowClient,
      broadcastState: () => {},
    });
    const pendingCheck = cancelCoord.checkNow({ manual: true });
    await new Promise(resolve => setTimeout(resolve, 10));
    cancelCoord.cancelDownload();
    triggerLateProgress?.(80);
    finishDownload();
    await pendingCheck;
    expect(cancelCoord.getState().status).toBe(AppUpdateStatus.Available);
  });

  test('uses delta payload sum for progress total and records restarted update receipt', async () => {
    const packagesDir = createTempPackagesDir();
    const payload = Buffer.from('verified-nupkg-2026.12.15');
    const fullAsset = makeAsset('2026.12.15', payload);
    const deltaA: VelopackAsset = {
      ...makeAsset('2026.12.14'),
      Type: 'Delta',
      Size: 2_000_000,
    };
    const deltaB: VelopackAsset = {
      ...makeAsset('2026.12.15'),
      Type: 'Delta',
      Size: 3_000_000,
    };
    const seenTotals: Array<number | undefined> = [];

    const client: VelopackClient = {
      getCurrentVersion: () => '2026.12.13',
      getUpdatePendingRestart: () => null,
      checkForUpdatesAsync: async () => ({
        TargetFullRelease: fullAsset,
        DeltasToTarget: [deltaA, deltaB],
        IsDowngrade: false,
      }),
      downloadUpdateAsync: async (_info, onProgress) => {
        onProgress?.(50);
        fs.writeFileSync(path.join(packagesDir, fullAsset.FileName), payload);
        onProgress?.(100);
      },
      waitExitThenApplyUpdate: vi.fn(),
    };

    const coordinator = new VelopackUpdateCoordinator(new MemoryStore() as unknown as SqliteStore, {
      platform: 'win32',
      arch: 'x64',
      edition: 'lite',
      packagesDir,
      restartedUpdateVersion: '2026.12.13',
      createClient: () => client,
      broadcastState: state => {
        if (state.status === AppUpdateStatus.Downloading) {
          seenTotals.push(state.progress?.total);
        }
      },
    });

    expect(coordinator.getState().lastInstallResult).toMatchObject({
      outcome: AppUpdateInstallOutcome.Succeeded,
      targetVersion: '2026.12.13',
    });

    const result = await coordinator.checkNow({ manual: true });
    expect(result.success).toBe(true);
    expect(seenTotals).toEqual([5_000_000, 5_000_000, 5_000_000]);
    expect(result.state.progress?.total).toBe(5_000_000);
  });

  describe('runtime feed URL overrides', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    test('supports ZHIYUAN_VELOPACK_FEED_BASE_URL and ZHIYUAN_VELOPACK_FEED_URL with validation', () => {
      vi.stubEnv(
        'ZHIYUAN_VELOPACK_FEED_BASE_URL',
        'https://updates.selfhosted.example/velopack///',
      );
      expect(
        buildVelopackFeedUrl({
          platform: 'darwin',
          arch: 'arm64',
          edition: 'lite',
          channel: AppUpdateChannelPreference.Stable,
        }),
      ).toBe('https://updates.selfhosted.example/velopack/osx-arm64-lite-stable');

      vi.stubEnv('ZHIYUAN_VELOPACK_FEED_URL', 'https://cdn.selfhosted.example/custom-channel///');
      expect(
        buildVelopackFeedUrl({
          platform: 'darwin',
          arch: 'arm64',
          edition: 'lite',
          channel: AppUpdateChannelPreference.Stable,
        }),
      ).toBe('https://cdn.selfhosted.example/custom-channel');

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.stubEnv('ZHIYUAN_VELOPACK_FEED_URL', 'not-a-valid-url');
      vi.stubEnv('ZHIYUAN_VELOPACK_FEED_BASE_URL', 'file:///tmp/updates');
      expect(
        buildVelopackFeedUrl({
          platform: 'win32',
          arch: 'x64',
          edition: 'lite',
          channel: AppUpdateChannelPreference.Beta,
        }),
      ).toBe('https://updates.rongxzyai.com/v2/velopack/win-x64-lite-beta');
      expect(warnSpy).toHaveBeenCalledTimes(2);
      warnSpy.mockRestore();
    });
  });
});
