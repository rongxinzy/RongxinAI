import fs from 'node:fs';
import { app, BrowserWindow } from 'electron';
import {
  HttpSource,
  UpdateManager,
  type UpdateInfo,
  type UpdateOptions,
  type VelopackAsset,
  type VelopackLocatorConfig,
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
import {
  isStagedVerificationOk,
  matchesPendingAsset,
  resolveCandidatePackagesDirs,
  sameRelease,
  verifyStagedPackageFile,
  type StagedVerificationResult,
} from './stagedPackageVerifier';
import { getRestartedUpdateVersion } from './velopackBootstrap';

const VELOPACK_FEED_BASE_URL = 'https://updates.rongxzyai.com/v2/velopack';
const SUPPORTED_VELOPACK_PLATFORMS = new Set<NodeJS.Platform>(['win32', 'darwin']);
const MAX_DELTAS_BEFORE_FALLBACK = 10;
const DEFAULT_VELOPACK_HTTP_TIMEOUT_MS = 30_000;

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
  onlineUpdateEnabled?: boolean;
  feedBaseUrl?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  edition?: string;
  httpTimeoutMs?: number;
  locator?: VelopackLocatorConfig;
  packagesDir?: string;
  createClient?: (feedUrl: string, options: UpdateOptions) => VelopackClient;
  quitApp?: () => void;
  hideWindows?: () => void;
  restoreWindows?: () => void;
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

type DownloadOutcome = 'ready' | 'newer' | 'failed' | 'aborted';

/**
 * Thin greenfield update coordinator backed directly by Velopack's `UpdateManager`.
 * Keeps the existing `AppUpdateIpc` state contract intact (`progress.percent` in `0..1`).
 */
export class VelopackUpdateCoordinator implements AppUpdateCoordinatorPort {
  private readonly store: SqliteStore;
  private readonly onlineUpdateEnabled: boolean;
  private readonly feedBaseUrl: string;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly edition: string;
  private readonly httpTimeoutMs: number;
  private readonly locator?: VelopackLocatorConfig;
  private readonly explicitPackagesDir?: string;
  private readonly createClient: (feedUrl: string, options: UpdateOptions) => VelopackClient;
  private readonly quitApp: () => void;
  private readonly hideWindows: () => void;
  private readonly restoreWindows: () => void;
  private readonly broadcastState: (state: AppUpdateRuntimeState) => void;
  private readonly onTelemetryEvent?: (event: TelemetryEvent, detail?: string) => void;

  private state: AppUpdateRuntimeState = createInitialState();
  private pendingUpdateInfo: UpdateInfo | null = null;
  private pendingAsset: VelopackAsset | null = null;
  private activeClient: VelopackClient | null = null;
  private activeChannelName: string | null = null;
  private activeFeedUrl: string | null = null;
  private checkingPromise: Promise<AppUpdateCheckResult> | null = null;
  private downloadingPromise: Promise<DownloadOutcome> | null = null;
  private operationGeneration = 0;
  private disposed = false;
  private handedOff = false;
  private installingInFlight = false;
  private cancelledDownloadVersion: string | null = null;
  private hiddenWindows: BrowserWindow[] = [];

  constructor(store: SqliteStore, options: VelopackUpdaterOptions = {}) {
    this.store = store;
    this.onlineUpdateEnabled = options.onlineUpdateEnabled ?? true;
    this.feedBaseUrl = options.feedBaseUrl ?? resolveVelopackFeedBaseUrl();
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.edition = options.edition ?? resolveBuildVariant();
    this.httpTimeoutMs = options.httpTimeoutMs ?? DEFAULT_VELOPACK_HTTP_TIMEOUT_MS;
    this.locator = options.locator;
    this.explicitPackagesDir = options.packagesDir ?? options.locator?.PackagesDir;
    this.createClient =
      options.createClient ??
      ((feedUrl, updateOptions) =>
        new UpdateManager(
          new HttpSource(feedUrl, {
            Headers: [],
            TimeoutMilliseconds: this.httpTimeoutMs,
          }),
          updateOptions,
          this.locator,
        ));
    this.quitApp =
      options.quitApp ??
      (() => {
        recordAppQuitOrigin(AppQuitOrigin.UpdateInstall);
        app.quit();
      });
    this.hideWindows =
      options.hideWindows ??
      (() => {
        try {
          const visible: BrowserWindow[] = [];
          for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed() && win.isVisible()) {
              win.hide();
              visible.push(win);
            }
          }
          this.hiddenWindows = visible;
        } catch {
          // Renderer windows may not exist in headless or test runs.
        }
      });
    this.restoreWindows =
      options.restoreWindows ??
      (() => {
        try {
          for (const win of this.hiddenWindows) {
            if (!win.isDestroyed()) {
              win.show();
            }
          }
        } catch {
          // Renderer windows may not exist in headless or test runs.
        } finally {
          this.hiddenWindows = [];
        }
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

  private isGenerationActive(generation: number): boolean {
    return !this.disposed && !this.handedOff && generation === this.operationGeneration;
  }

  private getLifecycleBlockReason(): string | null {
    if (this.handedOff) return 'Update handoff is already in progress.';
    if (this.disposed) return 'Update coordinator has been disposed.';
    if (this.installingInFlight || this.state.status === AppUpdateStatus.Installing) {
      return 'Update installation is already in progress.';
    }
    return null;
  }

  private abortedCheckResult(): AppUpdateCheckResult {
    return {
      success: false,
      state: this.getState(),
      updateFound: false,
      error: 'Update check was superseded or cancelled.',
    };
  }

  private transitionToUpToDate(source?: AppUpdateSource): void {
    this.pendingUpdateInfo = null;
    this.pendingAsset = null;
    this.setState({
      status: AppUpdateStatus.UpToDate,
      ...(source !== undefined ? { source } : {}),
      info: null,
      progress: null,
      lastCheckedAt: Date.now(),
      errorMessage: null,
      failureStage: null,
    });
  }

  private transitionToAvailable(
    latestInfo: UpdateInfo,
    feedUrl: string,
    channelName: string,
    source?: AppUpdateSource,
  ): void {
    const asset = latestInfo.TargetFullRelease;
    this.pendingUpdateInfo = latestInfo;
    this.pendingAsset = asset;
    this.setState({
      status: AppUpdateStatus.Available,
      ...(source !== undefined ? { source } : {}),
      info: toAppUpdateInfo(asset, feedUrl, channelName, this.platform),
      progress: null,
      lastCheckedAt: Date.now(),
      errorMessage: null,
      failureStage: null,
    });
  }

  private verifyAssetOnDisk(asset: VelopackAsset): Promise<StagedVerificationResult> {
    const dirs = resolveCandidatePackagesDirs(
      this.platform,
      asset.PackageId,
      this.explicitPackagesDir,
    );
    return verifyStagedPackageFile(asset, dirs);
  }

  private setState(patch: Partial<AppUpdateRuntimeState>): void {
    const next: AppUpdateRuntimeState = { ...this.state, ...patch };
    if (next.status !== AppUpdateStatus.Ready) {
      next.readyFilePath = null;
      next.readyFileHash = null;
    }
    this.state = next;
    this.broadcastState(this.getState());
  }

  getChannelPreference(): AppUpdateChannelPreference {
    return readChannelPreference(this.store);
  }

  setChannelPreference(channel: AppUpdateChannelPreference): void {
    if (this.handedOff || this.installingInFlight || this.disposed) return;
    writeChannelPreference(this.store, channel);
    this.operationGeneration += 1;
    this.activeClient = null;
    this.activeChannelName = null;
    this.activeFeedUrl = null;
    this.pendingUpdateInfo = null;
    this.pendingAsset = null;
    this.cancelledDownloadVersion = null;
    this.checkingPromise = null;
    this.downloadingPromise = null;
    this.setState({
      status: AppUpdateStatus.Idle,
      source: null,
      info: null,
      progress: null,
      lastCheckedAt: null,
      errorMessage: null,
      failureStage: null,
    });
  }

  getState(): AppUpdateRuntimeState {
    return { ...this.state };
  }

  private resolveClient(): {
    client: VelopackClient;
    feedUrl: string;
    channelName: string;
    previousChannelName: string | null;
  } {
    const previousChannelName = this.activeChannelName;
    const channel = this.getChannelPreference();
    const channelOpts = {
      platform: this.platform,
      arch: this.arch,
      edition: this.edition,
      channel,
    };
    const channelName = buildVelopackChannelName(channelOpts);
    const feedUrl = buildVelopackFeedUrl(channelOpts, this.feedBaseUrl);
    const updateOptions: UpdateOptions = {
      AllowVersionDowngrade: false,
      ExplicitChannel: channelName,
      MaximumDeltasBeforeFallback: MAX_DELTAS_BEFORE_FALLBACK,
    };
    const client = this.createClient(feedUrl, updateOptions);
    this.activeClient = client;
    this.activeChannelName = channelName;
    this.activeFeedUrl = feedUrl;
    return { client, feedUrl, channelName, previousChannelName };
  }

  async checkNow(options: AppUpdateCheckOptions = {}): Promise<AppUpdateCheckResult> {
    const blocked = this.getLifecycleBlockReason();
    if (blocked) {
      return { success: false, state: this.getState(), updateFound: false, error: blocked };
    }

    const source =
      options.source ?? (options.manual ? AppUpdateSource.Manual : AppUpdateSource.Auto);

    if (!this.onlineUpdateEnabled || !SUPPORTED_VELOPACK_PLATFORMS.has(this.platform)) {
      this.transitionToUpToDate(source);
      return { success: true, state: this.getState(), updateFound: false };
    }

    if (this.checkingPromise) {
      return this.checkingPromise;
    }

    if (
      this.downloadingPromise ||
      this.state.status === AppUpdateStatus.Downloading ||
      this.state.status === AppUpdateStatus.Verifying
    ) {
      return {
        success: false,
        state: this.getState(),
        updateFound: Boolean(this.state.info),
        error: 'Update download is already in progress.',
      };
    }

    const generation = this.operationGeneration;
    const current = this.runCheck(source, generation).finally(() => {
      if (this.checkingPromise === current) this.checkingPromise = null;
    });
    this.checkingPromise = current;
    return current;
  }

  private async runCheck(
    source: AppUpdateSource,
    generation: number,
  ): Promise<AppUpdateCheckResult> {
    if (!this.isGenerationActive(generation)) return this.abortedCheckResult();

    this.setState({
      status: AppUpdateStatus.Checking,
      source,
      errorMessage: null,
      failureStage: null,
    });

    try {
      const { client, feedUrl, channelName, previousChannelName } = this.resolveClient();

      // Always query the live feed first so channel switches and newly published releases are never masked by disk state.
      const updateInfo = await client.checkForUpdatesAsync();
      if (!this.isGenerationActive(generation)) return this.abortedCheckResult();

      if (!updateInfo) {
        this.transitionToUpToDate(source);
        return { success: true, state: this.getState(), updateFound: false };
      }

      const targetAsset = updateInfo.TargetFullRelease;
      const mappedInfo = toAppUpdateInfo(targetAsset, feedUrl, channelName, this.platform);

      // Reuse a disk-pending asset only on the same channel, when not cancelled, matching live feed version & SHA-256.
      const alreadyPending =
        previousChannelName === channelName && this.cancelledDownloadVersion !== targetAsset.Version
          ? client.getUpdatePendingRestart()
          : null;
      if (alreadyPending && matchesPendingAsset(alreadyPending, targetAsset)) {
        const doneProgress: NonNullable<AppUpdateRuntimeState['progress']> = {
          received: targetAsset.Size,
          total: targetAsset.Size,
          percent: 1,
          speed: undefined,
        };
        this.setState({
          status: AppUpdateStatus.Verifying,
          source,
          info: mappedInfo,
          progress: doneProgress,
          lastCheckedAt: Date.now(),
          errorMessage: null,
          failureStage: null,
        });
        const verified = await this.verifyAssetOnDisk(targetAsset);
        if (!this.isGenerationActive(generation)) return this.abortedCheckResult();
        if (isStagedVerificationOk(verified)) {
          this.pendingUpdateInfo = null;
          this.pendingAsset = targetAsset;
          this.setState({
            status: AppUpdateStatus.Ready,
            source,
            info: mappedInfo,
            progress: doneProgress,
            lastCheckedAt: Date.now(),
            readyFilePath: verified.filePath,
            readyFileHash: verified.sha256,
            errorMessage: null,
            failureStage: null,
          });
          return { success: true, state: this.getState(), updateFound: true };
        }
        if (verified.reason === 'mismatch' && verified.filePath) {
          await fs.promises.unlink(verified.filePath).catch(() => {});
        }
      }

      this.transitionToAvailable(updateInfo, feedUrl, channelName, source);
      const downloadOutcome = await this.downloadUpdate(
        client,
        updateInfo,
        feedUrl,
        channelName,
        generation,
      );
      const currentState = this.getState();
      if (downloadOutcome === 'ready' || downloadOutcome === 'newer') {
        return { success: true, state: currentState, updateFound: true };
      }
      if (downloadOutcome === 'aborted') return this.abortedCheckResult();
      return {
        success: false,
        state: currentState,
        updateFound: true,
        error: currentState.errorMessage ?? 'Update download failed',
      };
    } catch (error) {
      if (!this.isGenerationActive(generation)) return this.abortedCheckResult();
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
      return { success: false, state: this.getState(), updateFound: false, error: message };
    }
  }

  private async downloadUpdate(
    client: VelopackClient,
    updateInfo: UpdateInfo,
    feedUrl: string,
    channelName: string,
    generation: number,
  ): Promise<DownloadOutcome> {
    if (!this.isGenerationActive(generation) || this.installingInFlight) return 'aborted';
    if (this.downloadingPromise) return this.downloadingPromise;

    this.cancelledDownloadVersion = null;
    const targetAsset = updateInfo.TargetFullRelease;
    const total = resolveDownloadSize(updateInfo);
    this.setState({
      status: AppUpdateStatus.Downloading,
      progress: { received: 0, total, percent: 0, speed: undefined },
      errorMessage: null,
      failureStage: null,
    });

    const current = (async (): Promise<DownloadOutcome> => {
      try {
        const preExisting = await this.verifyAssetOnDisk(targetAsset);
        if (!this.isGenerationActive(generation)) return 'aborted';
        if (
          !isStagedVerificationOk(preExisting) &&
          preExisting.reason === 'mismatch' &&
          preExisting.filePath
        ) {
          await fs.promises.unlink(preExisting.filePath).catch(() => {});
        }

        await client.downloadUpdateAsync(updateInfo, percent => {
          if (!this.isGenerationActive(generation)) return;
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

        if (!this.isGenerationActive(generation)) return 'aborted';

        const doneProgress: NonNullable<AppUpdateRuntimeState['progress']> = {
          received: total,
          total,
          percent: 1,
          speed: undefined,
        };
        this.setState({
          status: AppUpdateStatus.Verifying,
          progress: doneProgress,
          errorMessage: null,
          failureStage: null,
        });

        const verified = await this.verifyAssetOnDisk(targetAsset);
        if (!this.isGenerationActive(generation)) return 'aborted';
        if (!isStagedVerificationOk(verified)) {
          console.warn(`[VelopackUpdater] package verification failed: ${verified.message}`);
          this.onTelemetryEvent?.(TelemetryEvent.UpdateFailed, AppUpdateFailureStage.Verify);
          this.setState({
            status: AppUpdateStatus.Error,
            errorMessage: verified.message,
            failureStage: AppUpdateFailureStage.Verify,
          });
          return 'failed';
        }

        // Post-download freshness check (VerifySame / VerifyNewer).
        const latestInfo = await client.checkForUpdatesAsync();
        if (!this.isGenerationActive(generation)) return 'aborted';
        if (!latestInfo) {
          this.transitionToUpToDate();
          return 'newer';
        }
        if (!sameRelease(latestInfo.TargetFullRelease, targetAsset)) {
          this.transitionToAvailable(latestInfo, feedUrl, channelName);
          return 'newer';
        }

        this.pendingUpdateInfo = updateInfo;
        this.pendingAsset = targetAsset;
        this.setState({
          status: AppUpdateStatus.Ready,
          progress: doneProgress,
          readyFilePath: verified.filePath,
          readyFileHash: verified.sha256,
          errorMessage: null,
          failureStage: null,
        });
        return 'ready';
      } catch (error) {
        if (!this.isGenerationActive(generation)) return 'aborted';
        const message = error instanceof Error ? error.message : String(error);
        const failureStage =
          this.state.status === AppUpdateStatus.Verifying
            ? AppUpdateFailureStage.Verify
            : AppUpdateFailureStage.Download;
        console.warn('[VelopackUpdater] download failed:', error);
        this.onTelemetryEvent?.(TelemetryEvent.UpdateFailed, failureStage);
        this.setState({ status: AppUpdateStatus.Error, errorMessage: message, failureStage });
        return 'failed';
      }
    })().finally(() => {
      if (this.downloadingPromise === current) this.downloadingPromise = null;
    });

    this.downloadingPromise = current;
    return current;
  }

  async retryDownload(): Promise<AppUpdateRuntimeState> {
    if (this.handedOff || this.disposed || this.installingInFlight) return this.getState();
    if (this.downloadingPromise) {
      await this.downloadingPromise;
      return this.getState();
    }
    if (this.checkingPromise) {
      await this.checkingPromise;
      return this.getState();
    }
    if (
      this.pendingUpdateInfo &&
      this.activeClient &&
      this.activeFeedUrl &&
      this.activeChannelName
    ) {
      await this.downloadUpdate(
        this.activeClient,
        this.pendingUpdateInfo,
        this.activeFeedUrl,
        this.activeChannelName,
        this.operationGeneration,
      );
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
    if (this.handedOff || this.disposed || this.installingInFlight) return this.getState();
    const cancellable =
      this.state.status === AppUpdateStatus.Downloading ||
      this.state.status === AppUpdateStatus.Paused ||
      this.state.status === AppUpdateStatus.Verifying;
    if (!cancellable) return this.getState();

    this.operationGeneration += 1;
    this.downloadingPromise = null;
    this.checkingPromise = null;
    this.cancelledDownloadVersion =
      this.pendingAsset?.Version ??
      this.pendingUpdateInfo?.TargetFullRelease.Version ??
      this.state.info?.latestVersion ??
      null;

    const hasKnownTarget = Boolean(
      this.state.info && (this.pendingUpdateInfo || this.pendingAsset),
    );
    this.setState({
      status: hasKnownTarget ? AppUpdateStatus.Available : AppUpdateStatus.Idle,
      progress: null,
      errorMessage: null,
      failureStage: null,
    });
    return this.getState();
  }

  async installReadyUpdate(): Promise<{
    success: boolean;
    state: AppUpdateRuntimeState;
    error?: string;
  }> {
    const blocked = this.getLifecycleBlockReason();
    if (blocked) return { success: false, state: this.getState(), error: blocked };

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

    const targetAsset = 'TargetFullRelease' in target ? target.TargetFullRelease : target;
    const installGen = this.operationGeneration;
    this.installingInFlight = true;
    let windowsHidden = false;

    const restoreWindowsIfHidden = (): void => {
      if (!windowsHidden) return;
      windowsHidden = false;
      try {
        this.restoreWindows();
      } catch (restoreError) {
        console.error(
          '[VelopackUpdater] failed to restore windows after install failure:',
          restoreError,
        );
      }
    };

    try {
      this.setState({ status: AppUpdateStatus.Installing, errorMessage: null, failureStage: null });
      this.hideWindows();
      windowsHidden = true;

      const resolved =
        this.activeClient && this.activeFeedUrl && this.activeChannelName
          ? {
              client: this.activeClient,
              feedUrl: this.activeFeedUrl,
              channelName: this.activeChannelName,
            }
          : this.resolveClient();

      // Pre-handoff live freshness check (HandoffTargetsCurrentManifest).
      const latestInfo = await resolved.client.checkForUpdatesAsync();
      if (!this.isGenerationActive(installGen)) {
        restoreWindowsIfHidden();
        return {
          success: false,
          state: this.getState(),
          error: 'Update installation was cancelled or superseded.',
        };
      }
      if (!latestInfo) {
        restoreWindowsIfHidden();
        this.transitionToUpToDate();
        return {
          success: false,
          state: this.getState(),
          error: 'Update is no longer available on the release feed.',
        };
      }
      if (!sameRelease(latestInfo.TargetFullRelease, targetAsset)) {
        restoreWindowsIfHidden();
        this.transitionToAvailable(latestInfo, resolved.feedUrl, resolved.channelName);
        return { success: false, state: this.getState(), error: 'A newer update is available.' };
      }

      // Pre-handoff staged package SHA-256 verification (ReadyMeansVerified).
      const verified = await this.verifyAssetOnDisk(targetAsset);
      if (!this.isGenerationActive(installGen)) {
        restoreWindowsIfHidden();
        return {
          success: false,
          state: this.getState(),
          error: 'Update installation was cancelled or superseded.',
        };
      }
      if (!isStagedVerificationOk(verified)) {
        restoreWindowsIfHidden();
        console.error(`[VelopackUpdater] pre-handoff verification failed: ${verified.message}`);
        this.onTelemetryEvent?.(TelemetryEvent.UpdateFailed, AppUpdateFailureStage.Verify);
        this.setState({
          status: AppUpdateStatus.Error,
          errorMessage: verified.message,
          failureStage: AppUpdateFailureStage.Verify,
        });
        return { success: false, state: this.getState(), error: verified.message };
      }

      resolved.client.waitExitThenApplyUpdate(target, false, true);
      // Latch terminal handoff lock immediately once Velopack apply handoff succeeds.
      this.handedOff = true;
      windowsHidden = false;
    } catch (error) {
      restoreWindowsIfHidden();
      const message = error instanceof Error ? error.message : String(error);
      console.error('[VelopackUpdater] failed to hand off update to Velopack:', error);
      this.onTelemetryEvent?.(TelemetryEvent.UpdateFailed, AppUpdateFailureStage.Install);
      this.setState({
        status: AppUpdateStatus.Error,
        errorMessage: message,
        failureStage: AppUpdateFailureStage.Install,
      });
      return { success: false, state: this.getState(), error: message };
    } finally {
      this.installingInFlight = false;
      if (!this.handedOff) restoreWindowsIfHidden();
    }

    // quitApp runs AFTER handoff succeeded; a throw must NOT revert status to error.
    try {
      this.quitApp();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[VelopackUpdater] quitApp failed after Velopack handoff succeeded:', error);
      return { success: false, state: this.getState(), error: message };
    }
    return { success: true, state: this.getState() };
  }

  async shutdown(): Promise<void> {
    this.disposed = true;
    this.operationGeneration += 1;
    this.downloadingPromise = null;
    this.checkingPromise = null;
  }

  dispose(): void {
    this.disposed = true;
    this.operationGeneration += 1;
    this.activeClient = null;
    this.activeChannelName = null;
    this.activeFeedUrl = null;
    this.pendingUpdateInfo = null;
    this.pendingAsset = null;
    this.cancelledDownloadVersion = null;
    this.downloadingPromise = null;
    this.checkingPromise = null;
  }
}
