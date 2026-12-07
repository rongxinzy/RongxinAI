import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  appVersion: '2026.7.1',
  isPackaged: true,
  appPath: '',
  userData: '',
  trustedKeys: {} as Record<string, string>,
  windows: [] as Array<{
    isDestroyed: () => boolean;
    isVisible: () => boolean;
    hide: ReturnType<typeof vi.fn>;
    show: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
    webContents: { send: ReturnType<typeof vi.fn> };
  }>,
  installStagedDirectory: vi.fn<(...args: [string, string]) => Promise<void>>(),
}));

vi.mock('electron', () => ({
  app: {
    getVersion: () => state.appVersion,
    get isPackaged() {
      return state.isPackaged;
    },
    getAppPath: () => state.appPath,
    getPath: () => state.userData,
  },
  BrowserWindow: {
    getAllWindows: () => state.windows,
  },
  net: {
    fetch: (...args: Parameters<typeof fetch>) => fetch(...args),
  },
  shell: {
    openExternal: vi.fn(),
  },
}));

vi.mock('../../shared/appUpdate/trustedKeys', () => ({
  get APP_UPDATE_TRUSTED_KEYS() {
    return state.trustedKeys;
  },
}));

vi.mock('./appUpdateInstaller', () => ({
  installStagedDirectory: state.installStagedDirectory,
}));

import {
  AppUpdateChannelPreference,
  type AppUpdateDownloadProgress,
  AppUpdateFailureStage,
  type AppUpdateInfo,
  AppUpdateInstallOutcome,
  AppUpdateStatus,
} from '../../shared/appUpdate/constants';
import type { SqliteStore } from '../sqliteStore';
import { AppUpdateCoordinator } from './appUpdateCoordinator';
import {
  type AppUpdateDownloader,
  type DesyncDownloadHandle,
  type DesyncDownloadResult,
  DownloadInterruptedError,
} from './appUpdateDesyncDownloader';
import {
  ageReadyStatePastFreshnessWindow,
  manifestFetch,
  MemoryStore,
  signedManifest,
} from './appUpdateCoordinator.testHarness';

type DeferredDownload = {
  info: AppUpdateInfo;
  onProgress: (p: AppUpdateDownloadProgress) => void;
  resolve: (result: DesyncDownloadResult) => void;
  reject: (err: Error) => void;
  paused: boolean;
  cancelled: boolean;
};

class FakeDesyncDownloader implements AppUpdateDownloader {
  readonly calls: DeferredDownload[] = [];
  readonly cleanupAfterSuccess = vi.fn(async () => undefined);

  startDownload(
    info: AppUpdateInfo,
    onProgress: (progress: AppUpdateDownloadProgress) => void,
  ): DesyncDownloadHandle {
    let resolve!: (result: DesyncDownloadResult) => void;
    let reject!: (err: Error) => void;
    const promise = new Promise<DesyncDownloadResult>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const entry: DeferredDownload = {
      info,
      onProgress,
      resolve,
      reject,
      paused: false,
      cancelled: false,
    };
    this.calls.push(entry);
    return {
      promise,
      pause: () => {
        entry.paused = true;
        reject(new DownloadInterruptedError('paused'));
      },
      cancel: () => {
        entry.cancelled = true;
        reject(new DownloadInterruptedError('cancelled'));
      },
    };
  }
}

async function createStagedPayload(root: string, content = 'desync-index-bytes-for-test-1234') {
  const stagingDir = path.join(root, 'staging', 'app');
  const indexPath = path.join(root, 'staging', 'app.caidx');
  await fs.promises.mkdir(stagingDir, { recursive: true });
  await fs.promises.writeFile(path.join(stagingDir, 'app.asar'), 'unpacked-app');
  await fs.promises.writeFile(indexPath, content);
  const indexSha256 = crypto.createHash('sha256').update(content).digest('hex');
  return { stagingDir, indexPath, indexSha256, indexSize: Buffer.byteLength(content) };
}

describe('AppUpdateCoordinator (desync)', () => {
  let tempRoot = '';
  let privateKey: crypto.KeyObject;
  const originalFetch = globalThis.fetch;
  const originalPlatform = process.platform;
  const originalArch = process.arch;

  beforeEach(async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' });
    Object.defineProperty(process, 'arch', { configurable: true, value: 'arm64' });
    tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'zhiyuan-desync-coord-'));
    state.appVersion = '2026.7.1';
    state.isPackaged = true;
    state.appPath = path.join(tempRoot, 'app');
    state.userData = path.join(tempRoot, 'userData');
    state.windows = [];
    state.installStagedDirectory.mockReset().mockResolvedValue(undefined);

    await fs.promises.mkdir(state.appPath, { recursive: true });
    await fs.promises.mkdir(state.userData, { recursive: true });
    await fs.promises.writeFile(
      path.join(state.appPath, 'package.json'),
      JSON.stringify({ zhiyuanUpdateVariant: 'lite', zhiyuanMacAutoUpdateEnabled: true }),
    );

    const keys = crypto.generateKeyPairSync('ed25519');
    privateKey = keys.privateKey;
    const publicKeyDer = keys.publicKey.export({ format: 'der', type: 'spki' });
    state.trustedKeys = { 'test-release-key': Buffer.from(publicKeyDer).toString('base64') };
  });

  afterEach(async () => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform });
    Object.defineProperty(process, 'arch', { configurable: true, value: originalArch });
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  test('verifies Ed25519 manifest, downloads via desync, verifies index, and becomes Ready', async () => {
    const staged = await createStagedPayload(tempRoot);
    const envelope = signedManifest(privateKey, {
      version: '2026.7.2',
      platform: process.platform,
      arch: process.arch,
      indexSha256: staged.indexSha256,
      indexSize: staged.indexSize,
    });
    globalThis.fetch = manifestFetch(envelope) as unknown as typeof fetch;

    const store = new MemoryStore();
    const downloader = new FakeDesyncDownloader();
    const coordinator = new AppUpdateCoordinator(store as unknown as SqliteStore, downloader);

    const check = await coordinator.checkNow({ manual: true });
    expect(check.success).toBe(true);
    expect(check.updateFound).toBe(true);
    expect(coordinator.getState().status).toBe(AppUpdateStatus.Downloading);
    expect(downloader.calls).toHaveLength(1);

    downloader.calls[0]!.onProgress({
      received: 2048,
      total: 4096,
      percent: 0.5,
      speed: 1024,
    });
    expect(coordinator.getState().progress).toEqual({
      received: 2048,
      total: 4096,
      percent: 0.5,
      speed: 1024,
    });

    downloader.calls[0]!.resolve({
      stagingDir: staged.stagingDir,
      indexPath: staged.indexPath,
      indexSha256: staged.indexSha256,
    });

    await vi.waitFor(() => {
      expect(coordinator.getState().status).toBe(AppUpdateStatus.Ready);
    });
    expect(coordinator.getState().readyFilePath).toBe(staged.stagingDir);
    expect(coordinator.getState().readyFileHash).toBe(staged.indexSha256);

    const installRes = await coordinator.installReadyUpdate();
    expect(installRes.success).toBe(true);
    expect(state.installStagedDirectory).toHaveBeenCalledWith(staged.stagingDir, '2026.7.2');
    coordinator.dispose();
  });

  test('supports pause and resume with preserved progress and re-invokes desync on resume', async () => {
    const staged = await createStagedPayload(tempRoot);
    const envelope = signedManifest(privateKey, {
      version: '2026.7.2',
      platform: process.platform,
      arch: process.arch,
      indexSha256: staged.indexSha256,
      indexSize: staged.indexSize,
    });
    globalThis.fetch = manifestFetch(envelope) as unknown as typeof fetch;

    const store = new MemoryStore();
    const downloader = new FakeDesyncDownloader();
    const coordinator = new AppUpdateCoordinator(store as unknown as SqliteStore, downloader);

    await coordinator.checkNow({ manual: true });
    downloader.calls[0]!.onProgress({ received: 1024, total: 4096, percent: 0.25, speed: 512 });

    const pausedState = coordinator.pauseDownload();
    expect(pausedState.status).toBe(AppUpdateStatus.Paused);
    expect(pausedState.progress).toEqual({
      received: 1024,
      total: 4096,
      percent: 0.25,
      speed: undefined,
    });
    expect(downloader.calls[0]!.paused).toBe(true);

    coordinator.resumeDownload();
    await vi.waitFor(() => {
      expect(downloader.calls).toHaveLength(2);
    });
    expect(coordinator.getState().status).toBe(AppUpdateStatus.Downloading);

    downloader.calls[1]!.resolve({
      stagingDir: staged.stagingDir,
      indexPath: staged.indexPath,
      indexSha256: staged.indexSha256,
    });
    await vi.waitFor(() => {
      expect(coordinator.getState().status).toBe(AppUpdateStatus.Ready);
    });
    coordinator.dispose();
  });

  test('cancels an active or paused download back to Available', async () => {
    const staged = await createStagedPayload(tempRoot);
    const envelope = signedManifest(privateKey, {
      version: '2026.7.2',
      platform: process.platform,
      arch: process.arch,
      indexSha256: staged.indexSha256,
      indexSize: staged.indexSize,
    });
    globalThis.fetch = manifestFetch(envelope) as unknown as typeof fetch;

    const coordinator = new AppUpdateCoordinator(
      new MemoryStore() as unknown as SqliteStore,
      new FakeDesyncDownloader(),
    );
    await coordinator.checkNow({ manual: true });
    const cancelled = coordinator.cancelDownload();
    expect(cancelled.status).toBe(AppUpdateStatus.Available);
    expect(cancelled.progress).toBeNull();
    coordinator.dispose();
  });

  test('rejects manifest missing desync metadata or invalid signature', async () => {
    const badEnvelope = signedManifest(privateKey, {
      version: '2026.7.2',
      platform: process.platform,
      arch: process.arch,
      includeDesync: false,
    });
    globalThis.fetch = manifestFetch(badEnvelope) as unknown as typeof fetch;

    const coordinator = new AppUpdateCoordinator(
      new MemoryStore() as unknown as SqliteStore,
      new FakeDesyncDownloader(),
    );
    const result = await coordinator.checkNow({ manual: true });
    expect(result.success).toBe(false);
    expect(result.state.status).toBe(AppUpdateStatus.Error);
    expect(result.state.failureStage).toBe(AppUpdateFailureStage.Check);
    coordinator.dispose();
  });

  test('re-checks stale ready update before install and switches to superseding version', async () => {
    const staged1 = await createStagedPayload(tempRoot, 'index-v1-content-1234567890');
    const env1 = signedManifest(privateKey, {
      version: '2026.7.2',
      platform: process.platform,
      arch: process.arch,
      indexSha256: staged1.indexSha256,
      indexSize: staged1.indexSize,
    });
    const env2 = signedManifest(privateKey, {
      version: '2026.7.3',
      platform: process.platform,
      arch: process.arch,
      indexSha256: 'c'.repeat(64),
      indexSize: 64,
    });
    globalThis.fetch = manifestFetch(env1, env1, env2) as unknown as typeof fetch;

    const downloader = new FakeDesyncDownloader();
    const coordinator = new AppUpdateCoordinator(
      new MemoryStore() as unknown as SqliteStore,
      downloader,
    );
    await coordinator.checkNow({ manual: true });
    downloader.calls[0]!.resolve({
      stagingDir: staged1.stagingDir,
      indexPath: staged1.indexPath,
      indexSha256: staged1.indexSha256,
    });
    await vi.waitFor(() => expect(coordinator.getState().status).toBe(AppUpdateStatus.Ready));

    ageReadyStatePastFreshnessWindow();
    const installRes = await coordinator.installReadyUpdate();
    expect(installRes.success).toBe(false);
    expect(state.installStagedDirectory).not.toHaveBeenCalled();
    expect(coordinator.getState().status).toBe(AppUpdateStatus.Downloading);
    expect(coordinator.getState().info?.latestVersion).toBe('2026.7.3');
    coordinator.dispose();
  });

  test('disables updates completely in enterprise builds', async () => {
    const coordinator = new AppUpdateCoordinator(
      new MemoryStore() as unknown as SqliteStore,
      new FakeDesyncDownloader(),
      vi.fn(),
      { enterpriseBuild: true },
    );
    const result = await coordinator.checkNow({ manual: true });
    expect(result.success).toBe(false);
    expect(result.error).toContain('enterprise');
    expect(coordinator.getChannelPreference()).toBe(AppUpdateChannelPreference.Stable);
    coordinator.dispose();
  });

  test('auto-check failure preserves previous calm state while manual check sets Error', async () => {
    const upToDateEnvelope = signedManifest(privateKey, {
      version: '2026.7.1',
      platform: process.platform,
      arch: process.arch,
    });
    const coordinator = new AppUpdateCoordinator(
      new MemoryStore() as unknown as SqliteStore,
      new FakeDesyncDownloader(),
    );

    globalThis.fetch = vi.fn().mockRejectedValue(new Error('network offline')) as typeof fetch;
    const autoFromIdle = await coordinator.checkNow({ manual: false });
    expect(autoFromIdle.success).toBe(false);
    expect(autoFromIdle.state.status).toBe(AppUpdateStatus.Idle);
    expect(coordinator.getState().status).toBe(AppUpdateStatus.Idle);

    globalThis.fetch = manifestFetch(upToDateEnvelope) as unknown as typeof fetch;
    const upToDate = await coordinator.checkNow({ manual: true });
    expect(upToDate.state.status).toBe(AppUpdateStatus.UpToDate);
    const checkedAt = upToDate.state.lastCheckedAt;

    globalThis.fetch = vi.fn().mockRejectedValue(new Error('timeout')) as typeof fetch;
    const autoFromUpToDate = await coordinator.checkNow({ manual: false });
    expect(autoFromUpToDate.success).toBe(false);
    expect(autoFromUpToDate.state.status).toBe(AppUpdateStatus.UpToDate);
    expect(autoFromUpToDate.state.lastCheckedAt).toBe(checkedAt);

    const manualFail = await coordinator.checkNow({ manual: true });
    expect(manualFail.success).toBe(false);
    expect(manualFail.state.status).toBe(AppUpdateStatus.Error);
    expect(manualFail.state.failureStage).toBe(AppUpdateFailureStage.Check);
    coordinator.dispose();
  });

  test('post-download freshness verification stays in Verifying without flickering to Checking', async () => {
    const staged = await createStagedPayload(tempRoot);
    const envelope = signedManifest(privateKey, {
      version: '2026.7.2',
      platform: process.platform,
      arch: process.arch,
      indexSha256: staged.indexSha256,
      indexSize: staged.indexSize,
    });
    globalThis.fetch = manifestFetch(envelope, envelope) as unknown as typeof fetch;

    const observedStatuses: AppUpdateStatus[] = [];
    state.windows = [
      {
        isDestroyed: () => false,
        isVisible: () => true,
        hide: vi.fn(),
        show: vi.fn(),
        focus: vi.fn(),
        webContents: {
          send: vi.fn((_channel: string, snapshot: { status: AppUpdateStatus }) => {
            observedStatuses.push(snapshot.status);
          }),
        },
      },
    ];

    const downloader = new FakeDesyncDownloader();
    const coordinator = new AppUpdateCoordinator(
      new MemoryStore() as unknown as SqliteStore,
      downloader,
    );

    await coordinator.checkNow({ manual: true });
    observedStatuses.length = 0;

    downloader.calls[0]!.resolve({
      stagingDir: staged.stagingDir,
      indexPath: staged.indexPath,
      indexSha256: staged.indexSha256,
    });

    await vi.waitFor(() => {
      expect(coordinator.getState().status).toBe(AppUpdateStatus.Ready);
    });
    expect(observedStatuses).toContain(AppUpdateStatus.Verifying);
    expect(observedStatuses).not.toContain(AppUpdateStatus.Checking);
    coordinator.dispose();
  });

  test('channel changes invalidate an install waiting for freshness verification', async () => {
    const staged = await createStagedPayload(tempRoot);
    const options = {
      version: '2026.7.2',
      platform: process.platform,
      arch: process.arch,
      indexSha256: staged.indexSha256,
      indexSize: staged.indexSize,
    };
    const envelope = signedManifest(privateKey, options);
    globalThis.fetch = manifestFetch(envelope, envelope) as unknown as typeof fetch;

    const downloader = new FakeDesyncDownloader();
    const coordinator = new AppUpdateCoordinator(
      new MemoryStore() as unknown as SqliteStore,
      downloader,
    );
    await coordinator.checkNow({ manual: true });
    downloader.calls[0]!.resolve({
      stagingDir: staged.stagingDir,
      indexPath: staged.indexPath,
      indexSha256: staged.indexSha256,
    });
    await vi.waitFor(() => expect(coordinator.getState().status).toBe(AppUpdateStatus.Ready));

    ageReadyStatePastFreshnessWindow();
    let resolveFreshness!: (response: Response) => void;
    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>(resolve => {
          resolveFreshness = resolve;
        }),
    ) as typeof fetch;
    const installing = coordinator.installReadyUpdate();
    expect(coordinator.getState().status).toBe(AppUpdateStatus.Installing);

    coordinator.setChannelPreference(AppUpdateChannelPreference.Beta);
    resolveFreshness(
      new Response(JSON.stringify(signedManifest(privateKey, { ...options, channel: 'beta' })), {
        status: 200,
      }),
    );
    const result = await installing;

    expect(result.success).toBe(false);
    expect(result.error).toBe('Update installation was cancelled');
    expect(result.state.status).toBe(AppUpdateStatus.Idle);
    expect(state.installStagedDirectory).not.toHaveBeenCalled();
    coordinator.dispose();
  });

  test('installReadyUpdate retries directly from Error when failureStage is Install', async () => {
    const staged = await createStagedPayload(tempRoot);
    const envelope = signedManifest(privateKey, {
      version: '2026.7.2',
      platform: process.platform,
      arch: process.arch,
      indexSha256: staged.indexSha256,
      indexSize: staged.indexSize,
    });
    globalThis.fetch = manifestFetch(envelope, envelope) as unknown as typeof fetch;

    const downloader = new FakeDesyncDownloader();
    const coordinator = new AppUpdateCoordinator(
      new MemoryStore() as unknown as SqliteStore,
      downloader,
    );

    await coordinator.checkNow({ manual: true });
    downloader.calls[0]!.resolve({
      stagingDir: staged.stagingDir,
      indexPath: staged.indexPath,
      indexSha256: staged.indexSha256,
    });
    await vi.waitFor(() => expect(coordinator.getState().status).toBe(AppUpdateStatus.Ready));

    state.installStagedDirectory.mockRejectedValueOnce(new Error('file locked'));
    const failed = await coordinator.installReadyUpdate();
    expect(failed.success).toBe(false);
    expect(failed.state.status).toBe(AppUpdateStatus.Error);
    expect(failed.state.failureStage).toBe(AppUpdateFailureStage.Install);

    state.installStagedDirectory.mockResolvedValueOnce(undefined);
    const retried = await coordinator.installReadyUpdate();
    expect(retried.success).toBe(true);
    expect(retried.state.status).toBe(AppUpdateStatus.Installing);
    expect(retried.state.failureStage).toBeNull();
    expect(state.installStagedDirectory).toHaveBeenCalledTimes(2);
    coordinator.dispose();
  });

  test('consumes Succeeded receipt on startup when targetVersion matches booted version', async () => {
    state.appVersion = '2026.7.2';
    const receiptPath = path.join(state.userData, 'app-update-install-result.json');
    const consumedPath = path.join(state.userData, 'app-update-install-result.consumed.json');
    await fs.promises.writeFile(
      receiptPath,
      JSON.stringify({
        schemaVersion: 1,
        attemptId: 'attempt-succeed-1',
        targetVersion: '2026.7.2',
        status: 'succeeded',
        detail: null,
        recordedAt: Date.now(),
      }),
    );

    const store = new MemoryStore();
    const downloader = new FakeDesyncDownloader();
    const coordinator = new AppUpdateCoordinator(store as unknown as SqliteStore, downloader);

    expect(coordinator.getState().lastInstallResult?.outcome).toBe(
      AppUpdateInstallOutcome.Succeeded,
    );
    expect(fs.existsSync(receiptPath)).toBe(false);
    expect(fs.existsSync(consumedPath)).toBe(true);
    coordinator.dispose();
  });

  test('permits offline installation of verified staged update when network recheck fails', async () => {
    const staged = await createStagedPayload(tempRoot);
    const envelope = signedManifest(privateKey, {
      version: '2026.7.2',
      platform: process.platform,
      arch: process.arch,
      indexSha256: staged.indexSha256,
      indexSize: staged.indexSize,
    });
    globalThis.fetch = manifestFetch(envelope) as unknown as typeof fetch;

    const downloader = new FakeDesyncDownloader();
    const coordinator = new AppUpdateCoordinator(
      new MemoryStore() as unknown as SqliteStore,
      downloader,
    );

    await coordinator.checkNow({ manual: true });
    downloader.calls[0]!.resolve({
      stagingDir: staged.stagingDir,
      indexPath: staged.indexPath,
      indexSha256: staged.indexSha256,
    });
    await vi.waitFor(() => expect(coordinator.getState().status).toBe(AppUpdateStatus.Ready));

    // Simulate stale lastCheckedAt older than 10 minutes
    (coordinator as unknown as { state: { lastCheckedAt: number } }).state.lastCheckedAt =
      Date.now() - 20 * 60 * 1000;

    // Simulate network offline on recheck
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('network offline'));

    const result = await coordinator.installReadyUpdate();
    expect(result.success).toBe(true);
    expect(state.installStagedDirectory).toHaveBeenCalledWith(staged.stagingDir, '2026.7.2');
    coordinator.dispose();
  });
});
