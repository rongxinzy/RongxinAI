import { describe, expect, test, vi } from 'vitest';
import type { UpdateInfo, UpdateOptions, VelopackAsset } from 'velopack';

import {
  AppUpdateChannelPreference,
  AppUpdateFailureStage,
  AppUpdateSource,
  AppUpdateStatus,
} from '../../shared/appUpdate/constants';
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

function makeAsset(version: string): VelopackAsset {
  return {
    PackageId: 'ZhiYuanAgent',
    Version: version,
    Type: 'Full',
    FileName: `ZhiYuanAgent-${version}-full.nupkg`,
    SHA1: 'a'.repeat(40),
    SHA256: 'b'.repeat(64),
    Size: 12_345_678,
    NotesMarkdown: '',
    NotesHtml: '',
  };
}

describe('VelopackUpdateCoordinator', () => {
  test('builds deterministic platform/arch/edition/channel feed URLs', () => {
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
        edition: 'cpu',
        channel: AppUpdateChannelPreference.Beta,
      }),
    ).toBe('https://updates.rongxzyai.com/v2/velopack/osx-arm64-cpu-beta');
  });

  test('disables online update checks for enterprise builds', async () => {
    const createClient = vi.fn();
    const coordinator = new VelopackUpdateCoordinator(new MemoryStore() as unknown as SqliteStore, {
      enterpriseBuild: true,
      createClient,
      broadcastState: () => {},
    });

    const result = await coordinator.checkNow({ source: AppUpdateSource.Manual });
    expect(result.success).toBe(true);
    expect(result.updateFound).toBe(false);
    expect(result.state.status).toBe(AppUpdateStatus.UpToDate);
    expect(createClient).not.toHaveBeenCalled();
  });

  test('checks, downloads with progress, marks ready, and applies update on restart', async () => {
    const asset = makeAsset('2026.12.12');
    const updateInfo: UpdateInfo = {
      TargetFullRelease: asset,
      DeltasToTarget: [],
      IsDowngrade: false,
    };

    const waitExitThenApplyUpdate = vi.fn();
    const quitApp = vi.fn();
    const seenFeedUrls: string[] = [];
    const seenOptions: UpdateOptions[] = [];

    const client: VelopackClient = {
      getCurrentVersion: () => '2026.12.11',
      getUpdatePendingRestart: () => null,
      checkForUpdatesAsync: async () => updateInfo,
      downloadUpdateAsync: async (_info, onProgress) => {
        onProgress?.(25);
        onProgress?.(100);
      },
      waitExitThenApplyUpdate,
    };

    const observedStatuses: AppUpdateStatus[] = [];
    const coordinator = new VelopackUpdateCoordinator(new MemoryStore() as unknown as SqliteStore, {
      platform: 'win32',
      arch: 'x64',
      edition: 'lite',
      createClient: (feedUrl, options) => {
        seenFeedUrls.push(feedUrl);
        seenOptions.push(options);
        return client;
      },
      quitApp,
      broadcastState: state => observedStatuses.push(state.status),
    });

    const checkResult = await coordinator.checkNow({ source: AppUpdateSource.Manual });
    expect(checkResult.success).toBe(true);
    expect(checkResult.updateFound).toBe(true);
    expect(checkResult.state.status).toBe(AppUpdateStatus.Ready);
    expect(checkResult.state.info?.latestVersion).toBe('2026.12.12');
    expect(seenFeedUrls).toEqual(['https://updates.rongxzyai.com/v2/velopack/win-x64-lite-stable']);
    expect(seenOptions[0]?.ExplicitChannel).toBe('win-x64-lite-stable');
    expect(observedStatuses).toContain(AppUpdateStatus.Downloading);
    expect(observedStatuses).toContain(AppUpdateStatus.Ready);

    const installResult = await coordinator.installReadyUpdate();
    expect(installResult.success).toBe(true);
    expect(waitExitThenApplyUpdate).toHaveBeenCalledWith(updateInfo, false, true);
    expect(quitApp).toHaveBeenCalledOnce();
  });

  test('surfaces download errors cleanly without crashing', async () => {
    const asset = makeAsset('2026.12.12');
    const client: VelopackClient = {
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

    const coordinator = new VelopackUpdateCoordinator(new MemoryStore() as unknown as SqliteStore, {
      platform: 'darwin',
      arch: 'arm64',
      edition: 'lite',
      createClient: () => client,
      broadcastState: () => {},
    });

    const result = await coordinator.checkNow({ source: AppUpdateSource.Auto });
    expect(result.state.status).toBe(AppUpdateStatus.Error);
    expect(result.state.failureStage).toBe(AppUpdateFailureStage.Download);
    expect(result.state.errorMessage).toContain('network reset');
  });
});
