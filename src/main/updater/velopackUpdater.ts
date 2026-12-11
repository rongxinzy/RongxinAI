import { app, BrowserWindow } from 'electron';
import {
  HttpSource,
  UpdateManager,
  type UpdateInfo,
  type UpdateOptions,
  type VelopackAsset,
} from 'velopack';

import {
  AppUpdateChannelPreference,
  AppUpdateFailureStage,
  AppUpdateIpc,
  AppUpdateSource,
  AppUpdateStatus,
  type AppUpdateCheckResult,
  type AppUpdateInfo,
  type AppUpdateRuntimeState,
} from '../../shared/appUpdate/constants';
import type { SqliteStore } from '../sqliteStore';
import { readChannelPreference, writeChannelPreference } from '../libs/appUpdateChannelPreference';
import { resolveBuildVariant } from '../libs/appUpdateBuildFlavor';

const VELOPACK_FEED_BASE_URL = 'https://updates.rongxzyai.com/v2/velopack';

export interface VelopackClient {
  getCurrentVersion(): string;
  getUpdatePendingRestart(): VelopackAsset | null;
  checkForUpdatesAsync(): Promise<UpdateInfo | null>;
  downloadUpdateAsync(update: UpdateInfo, progress?: (percent: number) => void): Promise<void>;
  waitExitThenApplyUpdate(
    update: UpdateInfo | VelopackAsset,
    silent?: boolean,
    restart?: boolean,
    restartArgs?: string[],
  ): void;
}

export interface VelopackUpdaterOptions {
  enterpriseBuild?: boolean;
  feedBaseUrl?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  edition?: string;
  createClient?: (feedUrl: string, options: UpdateOptions) => VelopackClient;
  quitApp?: () => void;
  broadcastState?: (state: AppUpdateRuntimeState) => void;
}

export interface AppUpdateCheckOptions {
  manual?: boolean;
  userId?: string;
  source?: AppUpdateSource;
}

export interface AppUpdateCoordinatorPort {
  getChannelPreference(): AppUpdateChannelPreference;
  setChannelPreference(channel: AppUpdateChannelPreference): void;
  getState(): AppUpdateRuntimeState;
  checkNow(options?: AppUpdateCheckOptions): Promise<AppUpdateCheckResult>;
  retryDownload(): Promise<AppUpdateRuntimeState>;
  pauseDownload(): AppUpdateRuntimeState;
  resumeDownload(): AppUpdateRuntimeState;
  cancelDownload(): AppUpdateRuntimeState;
  installReadyUpdate(): Promise<{
    success: boolean;
    state: AppUpdateRuntimeState;
    error?: string;
  }>;
  shutdown(): Promise<void>;
  dispose(): void;
}

function createInitialState(): AppUpdateRuntimeState {
  return {
    status: AppUpdateStatus.Idle,
    source: null,
    info: null,
    progress: null,
    lastCheckedAt: null,
    readyFilePath: null,
    readyFileHash: null,
    errorMessage: null,
    failureStage: null,
    lastInstallResult: null,
  };
}

function defaultBroadcastState(state: AppUpdateRuntimeState): void {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(AppUpdateIpc.StateChanged, state);
      }
    }
  } catch {
    // Renderer windows may not exist in headless or test runs.
  }
}

export function buildVelopackChannelName(options: {
  platform: NodeJS.Platform;
  arch: string;
  edition: string;
  channel: AppUpdateChannelPreference;
}): string {
  const osToken = options.platform === 'win32' ? 'win' : 'osx';
  const archToken = options.arch === 'arm64' ? 'arm64' : 'x64';
  const editionToken = options.edition.trim().toLowerCase() || 'lite';
  return `${osToken}-${archToken}-${editionToken}-${options.channel}`;
}

export function buildVelopackFeedUrl(
  options: {
    platform: NodeJS.Platform;
    arch: string;
    edition: string;
    channel: AppUpdateChannelPreference;
  },
  baseUrl: string = VELOPACK_FEED_BASE_URL,
): string {
  const envOverride = process.env.ZHIYUAN_VELOPACK_FEED_URL?.trim();
  if (envOverride) return envOverride;
  return `${baseUrl.replace(/\/+$/, '')}/${buildVelopackChannelName(options)}`;
}

function toAppUpdateInfo(asset: VelopackAsset, feedUrl: string): AppUpdateInfo {
  const assetUrl = `${feedUrl.replace(/\/+$/, '')}/${encodeURIComponent(asset.FileName)}`;
  return {
    latestVersion: asset.Version,
    url: assetUrl,
    expectedSize: asset.Size,
    expectedSha256: asset.SHA256,
    desync: {
      format: 'caidx',
      indexUrl: assetUrl,
      indexSize: asset.Size,
      indexSha256: asset.SHA256,
      chunkStores: [],
      unpackedSize: asset.Size,
    },
    manualDownloadOnly: false,
    mandatory: false,
    minimumSupportedVersion: null,
  };
}

/**
 * Thin greenfield update coordinator backed directly by Velopack's `UpdateManager`.
 * Keeps the existing `AppUpdateIpc` state contract intact while eliminating custom downloaders,
 * directory-swap helpers, install receipts, and manual signature verifiers.
 */
export class VelopackUpdateCoordinator implements AppUpdateCoordinatorPort {
  private readonly store: SqliteStore;
  private readonly enterpriseBuild: boolean;
  private readonly feedBaseUrl: string;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly edition: string;
  private readonly createClient: (feedUrl: string, options: UpdateOptions) => VelopackClient;
  private readonly quitApp: () => void;
  private readonly broadcastState: (state: AppUpdateRuntimeState) => void;

  private state: AppUpdateRuntimeState = createInitialState();
  private pendingUpdateInfo: UpdateInfo | null = null;
  private pendingAsset: VelopackAsset | null = null;
  private activeClient: VelopackClient | null = null;
  private checkingPromise: Promise<AppUpdateCheckResult> | null = null;
  private downloadingPromise: Promise<void> | null = null;

  constructor(store: SqliteStore, options: VelopackUpdaterOptions = {}) {
    this.store = store;
    this.enterpriseBuild = options.enterpriseBuild ?? false;
    this.feedBaseUrl = options.feedBaseUrl ?? VELOPACK_FEED_BASE_URL;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.edition = options.edition ?? resolveBuildVariant();
    this.createClient =
      options.createClient ??
      ((feedUrl, updateOptions) => new UpdateManager(new HttpSource(feedUrl), updateOptions));
    this.quitApp = options.quitApp ?? (() => app.quit());
    this.broadcastState = options.broadcastState ?? defaultBroadcastState;
  }

  private setState(patch: Partial<AppUpdateRuntimeState>): void {
    this.state = { ...this.state, ...patch };
    this.broadcastState(this.getState());
  }

  getChannelPreference(): AppUpdateChannelPreference {
    return readChannelPreference(this.store);
  }

  setChannelPreference(channel: AppUpdateChannelPreference): void {
    writeChannelPreference(this.store, channel);
    this.activeClient = null;
  }

  getState(): AppUpdateRuntimeState {
    return { ...this.state };
  }

  private resolveClient(): { client: VelopackClient; feedUrl: string; channelName: string } {
    const channel = this.getChannelPreference();
    const channelName = buildVelopackChannelName({
      platform: this.platform,
      arch: this.arch,
      edition: this.edition,
      channel,
    });
    const feedUrl = buildVelopackFeedUrl(
      {
        platform: this.platform,
        arch: this.arch,
        edition: this.edition,
        channel,
      },
      this.feedBaseUrl,
    );
    const updateOptions: UpdateOptions = {
      AllowVersionDowngrade: false,
      ExplicitChannel: channelName,
      MaximumDeltasBeforeFallback: 10,
    };
    const client = this.createClient(feedUrl, updateOptions);
    this.activeClient = client;
    return { client, feedUrl, channelName };
  }

  async checkNow(options: AppUpdateCheckOptions = {}): Promise<AppUpdateCheckResult> {
    const source =
      options.source ?? (options.manual ? AppUpdateSource.Manual : AppUpdateSource.Auto);

    if (this.enterpriseBuild) {
      this.setState({
        status: AppUpdateStatus.UpToDate,
        source,
        lastCheckedAt: Date.now(),
        errorMessage: null,
        failureStage: null,
      });
      return { success: true, state: this.getState(), updateFound: false };
    }

    if (this.checkingPromise) {
      return this.checkingPromise;
    }

    this.checkingPromise = this.runCheck(source).finally(() => {
      this.checkingPromise = null;
    });
    return this.checkingPromise;
  }

  private async runCheck(source: AppUpdateSource): Promise<AppUpdateCheckResult> {
    this.setState({
      status: AppUpdateStatus.Checking,
      source,
      errorMessage: null,
      failureStage: null,
    });

    try {
      const { client, feedUrl } = this.resolveClient();

      // If a downloaded update is already waiting for restart, surface it immediately.
      const alreadyPending = client.getUpdatePendingRestart();
      if (alreadyPending) {
        this.pendingAsset = alreadyPending;
        this.setState({
          status: AppUpdateStatus.Ready,
          source,
          info: toAppUpdateInfo(alreadyPending, feedUrl),
          progress: {
            received: alreadyPending.Size,
            total: alreadyPending.Size,
            percent: 100,
            speed: undefined,
          },
          lastCheckedAt: Date.now(),
          readyFileHash: alreadyPending.SHA256,
          errorMessage: null,
          failureStage: null,
        });
        return { success: true, state: this.getState(), updateFound: true };
      }

      const updateInfo = await client.checkForUpdatesAsync();
      if (!updateInfo) {
        this.pendingUpdateInfo = null;
        this.pendingAsset = null;
        this.setState({
          status: AppUpdateStatus.UpToDate,
          source,
          info: null,
          progress: null,
          lastCheckedAt: Date.now(),
          errorMessage: null,
          failureStage: null,
        });
        return { success: true, state: this.getState(), updateFound: false };
      }

      this.pendingUpdateInfo = updateInfo;
      this.pendingAsset = updateInfo.TargetFullRelease;
      const mappedInfo = toAppUpdateInfo(updateInfo.TargetFullRelease, feedUrl);
      this.setState({
        status: AppUpdateStatus.Available,
        source,
        info: mappedInfo,
        lastCheckedAt: Date.now(),
        errorMessage: null,
        failureStage: null,
      });

      await this.downloadUpdate(client, updateInfo);
      return { success: true, state: this.getState(), updateFound: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn('[VelopackUpdater] update check failed:', error);
      this.setState({
        status: AppUpdateStatus.Error,
        source,
        lastCheckedAt: Date.now(),
        errorMessage: message,
        failureStage: AppUpdateFailureStage.Check,
      });
      return {
        success: false,
        state: this.getState(),
        updateFound: false,
        error: message,
      };
    }
  }

  private async downloadUpdate(client: VelopackClient, updateInfo: UpdateInfo): Promise<void> {
    if (this.downloadingPromise) {
      return this.downloadingPromise;
    }
    const total = updateInfo.TargetFullRelease.Size;
    this.setState({
      status: AppUpdateStatus.Downloading,
      progress: { received: 0, total, percent: 0, speed: undefined },
      errorMessage: null,
      failureStage: null,
    });

    this.downloadingPromise = (async () => {
      try {
        await client.downloadUpdateAsync(updateInfo, percent => {
          const clamped = Math.max(0, Math.min(100, Math.round(percent)));
          this.setState({
            status: AppUpdateStatus.Downloading,
            progress: {
              received: Math.round((total * clamped) / 100),
              total,
              percent: clamped,
              speed: undefined,
            },
          });
        });

        this.pendingAsset = updateInfo.TargetFullRelease;
        this.setState({
          status: AppUpdateStatus.Ready,
          progress: { received: total, total, percent: 100, speed: undefined },
          readyFileHash: updateInfo.TargetFullRelease.SHA256,
          errorMessage: null,
          failureStage: null,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn('[VelopackUpdater] download failed:', error);
        this.setState({
          status: AppUpdateStatus.Error,
          errorMessage: message,
          failureStage: AppUpdateFailureStage.Download,
        });
      }
    })().finally(() => {
      this.downloadingPromise = null;
    });

    await this.downloadingPromise;
  }

  async retryDownload(): Promise<AppUpdateRuntimeState> {
    if (this.pendingUpdateInfo && this.activeClient) {
      await this.downloadUpdate(this.activeClient, this.pendingUpdateInfo);
      return this.getState();
    }
    await this.checkNow({ source: AppUpdateSource.Manual });
    return this.getState();
  }

  pauseDownload(): AppUpdateRuntimeState {
    // Velopack downloads are atomic delta/full transfers managed by Rust; keep current state.
    return this.getState();
  }

  resumeDownload(): AppUpdateRuntimeState {
    return this.getState();
  }

  cancelDownload(): AppUpdateRuntimeState {
    if (this.state.status === AppUpdateStatus.Downloading) {
      this.setState({ status: AppUpdateStatus.Idle, progress: null });
    }
    return this.getState();
  }

  async installReadyUpdate(): Promise<{
    success: boolean;
    state: AppUpdateRuntimeState;
    error?: string;
  }> {
    const target = this.pendingUpdateInfo ?? this.pendingAsset;
    if (this.state.status !== AppUpdateStatus.Ready || !target) {
      return {
        success: false,
        state: this.getState(),
        error: 'No verified update is ready to install.',
      };
    }

    try {
      const client = this.activeClient ?? this.resolveClient().client;
      this.setState({
        status: AppUpdateStatus.Installing,
        errorMessage: null,
        failureStage: null,
      });
      client.waitExitThenApplyUpdate(target, false, true);
      this.quitApp();
      return { success: true, state: this.getState() };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[VelopackUpdater] failed to hand off update to Velopack:', error);
      this.setState({
        status: AppUpdateStatus.Error,
        errorMessage: message,
        failureStage: AppUpdateFailureStage.Install,
      });
      return { success: false, state: this.getState(), error: message };
    }
  }

  async prepareForShutdown(): Promise<void> {
    this.downloadingPromise = null;
    this.checkingPromise = null;
  }

  async shutdown(): Promise<void> {
    await this.prepareForShutdown();
  }

  dispose(): void {
    this.activeClient = null;
    this.pendingUpdateInfo = null;
    this.pendingAsset = null;
    this.downloadingPromise = null;
    this.checkingPromise = null;
  }
}
