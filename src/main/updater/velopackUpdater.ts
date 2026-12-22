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
  AppUpdateInstallOutcome,
  AppUpdateIpc,
  AppUpdateSource,
  AppUpdateStatus,
  type AppUpdateCheckResult,
  type AppUpdateInfo,
  type AppUpdateRuntimeState,
} from '../../shared/appUpdate/constants';
import { TelemetryEvent } from '../../shared/telemetry/constants';
import { AppQuitOrigin, recordAppQuitOrigin } from '../appQuitOrigin';
import type { SqliteStore } from '../sqliteStore';
import { readChannelPreference, writeChannelPreference } from '../libs/appUpdateChannelPreference';
import { resolveBuildVariant } from '../libs/appUpdateBuildFlavor';
import { getRestartedUpdateVersion } from './velopackBootstrap';

const VELOPACK_FEED_BASE_URL = 'https://updates.rongxzyai.com/v2/velopack';
const SUPPORTED_VELOPACK_PLATFORMS = new Set<NodeJS.Platform>(['win32', 'darwin']);
const MAX_DELTAS_BEFORE_FALLBACK = 10;

function parseHttpUrl(raw: string | undefined, envName: string): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return trimmed.replace(/\/+$/, '');
    }
  } catch {
    // Fall through to warning.
  }
  console.warn(`[VelopackUpdater] Ignoring invalid ${envName}; falling back to default feed`);
  return null;
}

function resolveVelopackFeedBaseUrl(): string {
  return (
    parseHttpUrl(process.env.ZHIYUAN_VELOPACK_FEED_BASE_URL, 'ZHIYUAN_VELOPACK_FEED_BASE_URL') ??
    VELOPACK_FEED_BASE_URL
  );
}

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
  restartedUpdateVersion?: string | null;
  onTelemetryEvent?: (event: TelemetryEvent, detail?: string) => void;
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
  if (!SUPPORTED_VELOPACK_PLATFORMS.has(options.platform)) {
    throw new Error(`Auto-updates are not supported on platform: ${options.platform}`);
  }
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
  baseUrl: string = resolveVelopackFeedBaseUrl(),
): string {
  const envOverride = parseHttpUrl(
    process.env.ZHIYUAN_VELOPACK_FEED_URL,
    'ZHIYUAN_VELOPACK_FEED_URL',
  );
  if (envOverride) return envOverride;
  return `${baseUrl.replace(/\/+$/, '')}/${buildVelopackChannelName(options)}`;
}

function resolveDownloadSize(updateInfo: UpdateInfo): number {
  const deltas = updateInfo.DeltasToTarget;
  if (deltas.length > 0 && deltas.length <= MAX_DELTAS_BEFORE_FALLBACK) {
    const deltaTotal = deltas.reduce((sum, delta) => sum + delta.Size, 0);
    if (deltaTotal > 0) return deltaTotal;
  }
  return updateInfo.TargetFullRelease.Size;
}

function resolveStandaloneInstallerUrl(
  asset: VelopackAsset,
  feedUrl: string,
  channelName: string,
  platform: NodeJS.Platform,
): string {
  const cleanFeed = feedUrl.replace(/\/+$/, '');
  const installerFile =
    platform === 'win32'
      ? `${asset.PackageId}-${channelName}-Setup.exe`
      : `${asset.PackageId}-${channelName}-Setup.pkg`;
  return `${cleanFeed}/${encodeURIComponent(installerFile)}`;
}

function toAppUpdateInfo(
  asset: VelopackAsset,
  feedUrl: string,
  channelName: string,
  platform: NodeJS.Platform,
): AppUpdateInfo {
  const installerUrl = resolveStandaloneInstallerUrl(asset, feedUrl, channelName, platform);
  const assetUrl = `${feedUrl.replace(/\/+$/, '')}/${encodeURIComponent(asset.FileName)}`;
  return {
    latestVersion: asset.Version,
    url: installerUrl,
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
 * Keeps the existing `AppUpdateIpc` state contract intact (`progress.percent` in `0..1`).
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
  private readonly onTelemetryEvent?: (event: TelemetryEvent, detail?: string) => void;

  private state: AppUpdateRuntimeState = createInitialState();
  private pendingUpdateInfo: UpdateInfo | null = null;
  private pendingAsset: VelopackAsset | null = null;
  private activeClient: VelopackClient | null = null;
  private activeChannelName: string | null = null;
  private checkingPromise: Promise<AppUpdateCheckResult> | null = null;
  private downloadingPromise: Promise<boolean> | null = null;
  private downloadAttemptId = 0;

  constructor(store: SqliteStore, options: VelopackUpdaterOptions = {}) {
    this.store = store;
    this.enterpriseBuild = options.enterpriseBuild ?? false;
    this.feedBaseUrl = options.feedBaseUrl ?? resolveVelopackFeedBaseUrl();
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.edition = options.edition ?? resolveBuildVariant();
    this.createClient =
      options.createClient ??
      ((feedUrl, updateOptions) => new UpdateManager(new HttpSource(feedUrl), updateOptions));
    this.quitApp =
      options.quitApp ??
      (() => {
        recordAppQuitOrigin(AppQuitOrigin.UpdateInstall);
        app.quit();
      });
    this.broadcastState = options.broadcastState ?? defaultBroadcastState;
    this.onTelemetryEvent = options.onTelemetryEvent;
    const restartedVersion =
      options.restartedUpdateVersion !== undefined
        ? options.restartedUpdateVersion
        : getRestartedUpdateVersion();
    if (restartedVersion) {
      this.state = {
        ...this.state,
        lastInstallResult: {
          outcome: AppUpdateInstallOutcome.Succeeded,
          targetVersion: restartedVersion,
          detail: null,
          recordedAt: Date.now(),
        },
      };
    }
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
    this.downloadAttemptId += 1;
    this.activeClient = null;
    this.activeChannelName = null;
    this.pendingUpdateInfo = null;
    this.pendingAsset = null;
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
      MaximumDeltasBeforeFallback: MAX_DELTAS_BEFORE_FALLBACK,
    };
    const client = this.createClient(feedUrl, updateOptions);
    this.activeClient = client;
    this.activeChannelName = channelName;
    return { client, feedUrl, channelName };
  }

  async checkNow(options: AppUpdateCheckOptions = {}): Promise<AppUpdateCheckResult> {
    const source =
      options.source ?? (options.manual ? AppUpdateSource.Manual : AppUpdateSource.Auto);

    if (this.enterpriseBuild || !SUPPORTED_VELOPACK_PLATFORMS.has(this.platform)) {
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
      const { client, feedUrl, channelName } = this.resolveClient();

      // Surface an already-downloaded update only if channel did not just switch.
      const alreadyPending =
        this.activeChannelName === channelName ? client.getUpdatePendingRestart() : null;
      if (alreadyPending) {
        this.pendingAsset = alreadyPending;
        this.setState({
          status: AppUpdateStatus.Ready,
          source,
          info: toAppUpdateInfo(alreadyPending, feedUrl, channelName, this.platform),
          progress: {
            received: alreadyPending.Size,
            total: alreadyPending.Size,
            percent: 1,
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
      const mappedInfo = toAppUpdateInfo(
        updateInfo.TargetFullRelease,
        feedUrl,
        channelName,
        this.platform,
      );
      this.setState({
        status: AppUpdateStatus.Available,
        source,
        info: mappedInfo,
        lastCheckedAt: Date.now(),
        errorMessage: null,
        failureStage: null,
      });

      const downloadOk = await this.downloadUpdate(client, updateInfo);
      const currentState = this.getState();
      return {
        success: downloadOk,
        state: currentState,
        updateFound: true,
        ...(downloadOk ? {} : { error: currentState.errorMessage ?? 'Update download failed' }),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn('[VelopackUpdater] update check failed:', error);
      this.onTelemetryEvent?.(TelemetryEvent.UpdateFailed, AppUpdateFailureStage.Check);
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

  private async downloadUpdate(client: VelopackClient, updateInfo: UpdateInfo): Promise<boolean> {
    if (this.downloadingPromise) {
      return this.downloadingPromise;
    }
    const attemptId = ++this.downloadAttemptId;
    const total = resolveDownloadSize(updateInfo);
    this.setState({
      status: AppUpdateStatus.Downloading,
      progress: { received: 0, total, percent: 0, speed: undefined },
      errorMessage: null,
      failureStage: null,
    });

    this.downloadingPromise = (async (): Promise<boolean> => {
      try {
        await client.downloadUpdateAsync(updateInfo, percent => {
          if (attemptId !== this.downloadAttemptId) return;
          const clampedRatio = Math.max(0, Math.min(1, percent / 100));
          this.setState({
            status: AppUpdateStatus.Downloading,
            progress: {
              received: Math.round(total * clampedRatio),
              total,
              percent: clampedRatio,
              speed: undefined,
            },
          });
        });

        if (attemptId !== this.downloadAttemptId) {
          return false;
        }
        this.pendingAsset = updateInfo.TargetFullRelease;
        this.setState({
          status: AppUpdateStatus.Ready,
          progress: { received: total, total, percent: 1, speed: undefined },
          readyFileHash: updateInfo.TargetFullRelease.SHA256,
          errorMessage: null,
          failureStage: null,
        });
        return true;
      } catch (error) {
        if (attemptId !== this.downloadAttemptId) {
          return false;
        }
        const message = error instanceof Error ? error.message : String(error);
        console.warn('[VelopackUpdater] download failed:', error);
        this.onTelemetryEvent?.(TelemetryEvent.UpdateFailed, AppUpdateFailureStage.Download);
        this.setState({
          status: AppUpdateStatus.Error,
          errorMessage: message,
          failureStage: AppUpdateFailureStage.Download,
        });
        return false;
      }
    })().finally(() => {
      this.downloadingPromise = null;
    });

    return this.downloadingPromise;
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
    // Velopack Rust downloads are atomic transfers; keep current state cleanly.
    return this.getState();
  }

  resumeDownload(): AppUpdateRuntimeState {
    return this.getState();
  }

  cancelDownload(): AppUpdateRuntimeState {
    this.downloadAttemptId += 1;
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
    const canInstall =
      this.state.status === AppUpdateStatus.Ready ||
      (this.state.status === AppUpdateStatus.Error &&
        this.state.failureStage === AppUpdateFailureStage.Install);
    if (!canInstall || !target) {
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
      this.onTelemetryEvent?.(TelemetryEvent.UpdateFailed, AppUpdateFailureStage.Install);
      this.setState({
        status: AppUpdateStatus.Error,
        errorMessage: message,
        failureStage: AppUpdateFailureStage.Install,
      });
      return { success: false, state: this.getState(), error: message };
    }
  }

  async shutdown(): Promise<void> {
    this.downloadAttemptId += 1;
    this.downloadingPromise = null;
    this.checkingPromise = null;
  }

  dispose(): void {
    this.downloadAttemptId += 1;
    this.activeClient = null;
    this.activeChannelName = null;
    this.pendingUpdateInfo = null;
    this.pendingAsset = null;
    this.downloadingPromise = null;
    this.checkingPromise = null;
  }
}
