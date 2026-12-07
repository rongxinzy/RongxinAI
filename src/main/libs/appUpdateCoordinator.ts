import { app, BrowserWindow, net, shell } from 'electron';
import fs from 'fs';
import { gt, lt, valid } from 'semver';

import {
  type AppUpdateCheckResult,
  type AppUpdateChannelPreference,
  type AppUpdateDownloadProgress,
  AppUpdateFailureStage,
  type AppUpdateInfo,
  AppUpdateInstallOutcome,
  AppUpdateIpc,
  type AppUpdateRuntimeState,
  AppUpdateSource,
  AppUpdateStatus,
} from '../../shared/appUpdate/constants';
import type { SqliteStore } from '../sqliteStore';
import { isDesyncAutoUpdateEnabled, resolveBuildVariant } from './appUpdateBuildFlavor';
import {
  manifestCacheKeyForChannel,
  readChannelPreference,
  writeChannelPreference,
} from './appUpdateChannelPreference';
import {
  type AppUpdateDownloader,
  type DesyncDownloadHandle,
  DesyncUpdateDownloader,
  DownloadInterruptedError,
} from './appUpdateDesyncDownloader';
import { installStagedDirectory } from './appUpdateInstaller';
import {
  cleanupReadyUpdateAfterSuccess,
  consumeInstallReceipt,
  readInstallResult,
} from './appUpdateInstallReceipt';
import {
  type AppUpdateInstallCoordinatorResult as AppUpdateInstallResult,
  canProceedOfflineWithReadyUpdate,
  hideWindowsForInstall,
  initialAppUpdateState as initialState,
  isReadyUpdateStale,
  type PendingReadyUpdate,
  restoreHiddenWindows,
  type VerifiedUpdate,
  verifyReadyUpdateDirectory,
} from './appUpdateInstallSupport';
import { AppUpdateReleaseChannel, toUpdateInfo, type UpdateTarget } from './appUpdateManifest';
import {
  readReadyUpdateCache,
  type ReadyUpdateCache,
  type RestoredReadyUpdate,
} from './appUpdateReadyCache';
import { verifyAndDecodeUpdateManifest } from './appUpdateSignedManifest';

const UPDATE_ENDPOINT = 'https://updates.rongxzyai.com/v1/updates/latest';
const READY_UPDATE_CACHE_KEY = 'app_update_ready_v3';
const SUPPORTED_UPDATE_PLATFORMS = new Set(['win32', 'darwin']);
const SUPPORTED_UPDATE_ARCHITECTURES = new Set(['x64', 'arm64']);

type CachedSignedManifest = {
  etag: string;
  envelope: unknown;
};

export interface AppUpdateCoordinatorOptions {
  /**
   * Enterprise builds receive updates through the enterprise distribution
   * channel, so the client never checks for, downloads, or installs online updates.
   */
  readonly enterpriseBuild?: boolean;
  /** Injectable installer handoff for deterministic unit testing. */
  readonly installDirectory?: (stagingDir: string, targetVersion: string) => Promise<void>;
}

const ENTERPRISE_BUILD_UPDATE_DISABLED_MESSAGE =
  'This enterprise build does not provide online updates';

/**
 * Coordinates online application updates using the Ed25519-signed v1 manifest
 * as the trust root and `desync` (`.caidx`) for directory-level incremental
 * downloads with chunk-level resumability.
 */
export class AppUpdateCoordinator {
  private state: AppUpdateRuntimeState = initialState();
  private readonly store: SqliteStore;
  private readonly downloader: AppUpdateDownloader;
  private readonly openExternal: (url: string) => Promise<unknown>;
  private readonly installDirectory: (stagingDir: string, targetVersion: string) => Promise<void>;
  private readonly enterpriseBuild: boolean;
  private checkPromise: Promise<AppUpdateCheckResult> | null = null;
  private downloadPromise: Promise<void> | null = null;
  private activeDownload: DesyncDownloadHandle | null = null;
  private installPromise: Promise<AppUpdateInstallResult> | null = null;
  private currentSignedEnvelope: unknown | null = null;
  private readyIndexPath: string | null = null;
  private pendingReadyUpdate: PendingReadyUpdate | null = null;
  private transientGeneration = 0;
  private readyFreshnessPromise: Promise<VerifiedUpdate | null> | null = null;
  private hiddenWindowsForInstall: BrowserWindow[] = [];
  private pendingInstallResultTimer: NodeJS.Timeout | null = null;

  constructor(
    store: SqliteStore,
    downloader: AppUpdateDownloader = new DesyncUpdateDownloader(),
    openExternal: (url: string) => Promise<unknown> = url => shell.openExternal(url),
    options: AppUpdateCoordinatorOptions = {},
  ) {
    this.store = store;
    this.downloader = downloader;
    this.openExternal = openExternal;
    this.installDirectory = options.installDirectory ?? installStagedDirectory;
    this.enterpriseBuild = options.enterpriseBuild === true;

    this.state.lastInstallResult = readInstallResult(app.getVersion());
    if (this.state.lastInstallResult?.outcome === AppUpdateInstallOutcome.Succeeded) {
      if (
        valid(app.getVersion()) &&
        valid(this.state.lastInstallResult.targetVersion) &&
        !lt(app.getVersion(), this.state.lastInstallResult.targetVersion)
      ) {
        consumeInstallReceipt();
        cleanupReadyUpdateAfterSuccess(this.store, app.getVersion(), () =>
          this.downloader.cleanupAfterSuccess(),
        );
      }
    } else if (this.state.lastInstallResult?.outcome === AppUpdateInstallOutcome.Pending) {
      const delay = Math.max(0, this.state.lastInstallResult.recordedAt + 5 * 60_000 - Date.now());
      this.pendingInstallResultTimer = setTimeout(() => {
        this.pendingInstallResultTimer = null;
        const result = readInstallResult(app.getVersion());
        if (result?.outcome === AppUpdateInstallOutcome.Failed) {
          this.setState({ ...this.state, lastInstallResult: result });
        }
      }, delay + 1);
      this.pendingInstallResultTimer.unref();
    }

    this.restoreReadyUpdate();
    if (this.pendingReadyUpdate) {
      void this.recheckPendingReadyUpdate().then(update => this.startSupersedingUpdate(update));
    }
  }

  dispose(): void {
    if (this.pendingInstallResultTimer) clearTimeout(this.pendingInstallResultTimer);
    this.activeDownload?.pause();
    this.activeDownload = null;
  }

  async shutdown(): Promise<void> {
    this.dispose();
    if (this.downloadPromise) {
      await this.downloadPromise.catch((): undefined => undefined);
    }
  }

  getState(): AppUpdateRuntimeState {
    this.clearStateIfUpdatesDisabled();
    return { ...this.state };
  }

  async checkNow(options: { manual?: boolean } = {}): Promise<AppUpdateCheckResult> {
    if (this.clearStateIfUpdatesDisabled()) {
      if (this.enterpriseBuild && options.manual) {
        return {
          success: false,
          state: { ...this.state },
          updateFound: false,
          error: ENTERPRISE_BUILD_UPDATE_DISABLED_MESSAGE,
        };
      }
      return { success: true, state: { ...this.state }, updateFound: false };
    }
    if (this.readyFreshnessPromise) {
      await this.readyFreshnessPromise;
      const state = this.getState();
      return {
        success: state.status !== AppUpdateStatus.Error,
        state,
        updateFound: state.info !== null,
        ...(state.status === AppUpdateStatus.Error && state.errorMessage
          ? { error: state.errorMessage }
          : {}),
      };
    }
    if (this.checkPromise) return this.checkPromise;
    if (
      this.downloadPromise &&
      (this.state.status === AppUpdateStatus.Downloading ||
        this.state.status === AppUpdateStatus.Verifying)
    ) {
      return {
        success: true,
        state: this.getState(),
        updateFound: this.state.info !== null,
      };
    }

    const source = options.manual ? AppUpdateSource.Manual : AppUpdateSource.Auto;
    this.checkPromise = this.checkForUpdate(source).finally(() => {
      this.checkPromise = null;
    });
    return this.checkPromise;
  }

  async retryDownload(): Promise<AppUpdateRuntimeState> {
    if (this.clearStateIfUpdatesDisabled()) return { ...this.state };
    if (
      this.state.failureStage === AppUpdateFailureStage.Check ||
      (this.state.status === AppUpdateStatus.Error && !this.state.info)
    ) {
      return (await this.checkNow({ manual: true })).state;
    }
    if (this.pendingReadyUpdate) {
      const update = await this.recheckPendingReadyUpdate();
      this.startSupersedingUpdate(update);
      return this.getState();
    }
    if (
      this.state.failureStage === AppUpdateFailureStage.Install &&
      this.state.readyFilePath &&
      this.state.readyFileHash &&
      this.readyIndexPath
    ) {
      const existingDir = await fs.promises.stat(this.state.readyFilePath).catch((): null => null);
      if (existingDir?.isDirectory()) {
        return this.setState({
          ...this.state,
          status: AppUpdateStatus.Ready,
          errorMessage: null,
          failureStage: null,
        });
      }
    }
    const info = this.state.info;
    const target = this.resolveUpdateTarget();
    if (!info || !target || this.state.status === AppUpdateStatus.Installing) {
      return this.getState();
    }
    if (this.downloadPromise) {
      await this.downloadPromise;
      const currentState = this.getState();
      if (
        currentState.info?.latestVersion !== info.latestVersion ||
        currentState.status === AppUpdateStatus.Downloading ||
        currentState.status === AppUpdateStatus.Ready ||
        currentState.status === AppUpdateStatus.Installing
      ) {
        return currentState;
      }
    }
    if (info.manualDownloadOnly) {
      try {
        await this.openExternal(info.url);
        return this.getState();
      } catch (error) {
        return this.setState({
          ...this.state,
          status: AppUpdateStatus.Error,
          errorMessage:
            error instanceof Error ? error.message : 'Unable to open the update download page',
          failureStage: AppUpdateFailureStage.Download,
        });
      }
    }
    if (!this.currentSignedEnvelope) {
      void this.checkNow({ manual: true });
      return this.getState();
    }
    this.startBackgroundDownload(
      { info, target, envelope: this.currentSignedEnvelope },
      this.state.source ?? AppUpdateSource.Manual,
    );
    return this.getState();
  }

  pauseDownload(): AppUpdateRuntimeState {
    if (this.state.status === AppUpdateStatus.Downloading && this.activeDownload) {
      this.activeDownload.pause();
      this.activeDownload = null;
      this.setState({
        ...this.state,
        status: AppUpdateStatus.Paused,
        progress: this.state.progress ? { ...this.state.progress, speed: undefined } : null,
        errorMessage: null,
        failureStage: null,
      });
    }
    return this.getState();
  }

  resumeDownload(): AppUpdateRuntimeState {
    if (this.clearStateIfUpdatesDisabled()) return { ...this.state };
    if (this.state.status !== AppUpdateStatus.Paused) {
      return this.getState();
    }
    const info = this.state.info;
    const target = this.resolveUpdateTarget();
    if (!info || !target || info.manualDownloadOnly) {
      return this.getState();
    }
    if (!this.currentSignedEnvelope) {
      void this.checkNow({ manual: true });
      return this.getState();
    }
    const envelope = this.currentSignedEnvelope;
    const source = this.state.source ?? AppUpdateSource.Manual;
    const resume = () => {
      if (
        this.state.status !== AppUpdateStatus.Paused ||
        this.state.info?.latestVersion !== info.latestVersion
      ) {
        return;
      }
      this.startBackgroundDownload({ info, target, envelope }, source);
    };
    if (this.downloadPromise) {
      void this.downloadPromise.finally(resume);
    } else {
      resume();
    }
    return this.getState();
  }

  cancelDownload(): AppUpdateRuntimeState {
    if (
      (this.state.status === AppUpdateStatus.Downloading ||
        this.state.status === AppUpdateStatus.Paused) &&
      this.state.info
    ) {
      this.activeDownload?.cancel();
      this.activeDownload = null;
      this.readyIndexPath = null;
      this.setState({
        ...initialState(),
        status: AppUpdateStatus.Available,
        source: this.state.source,
        info: this.state.info,
        lastCheckedAt: this.state.lastCheckedAt,
      });
    }
    return this.getState();
  }

  async installReadyUpdate(): Promise<AppUpdateInstallResult> {
    if (this.clearStateIfUpdatesDisabled()) {
      return {
        success: false,
        state: { ...this.state },
        error: this.updateDisabledMessage(),
      };
    }
    if (this.installPromise) return this.installPromise;
    const promise = this.performInstallReadyUpdate();
    this.installPromise = promise;
    void promise
      .catch((): undefined => undefined)
      .finally(() => {
        if (this.installPromise === promise) this.installPromise = null;
      });
    return promise;
  }

  private async performInstallReadyUpdate(): Promise<AppUpdateInstallResult> {
    const { info, readyFileHash, readyFilePath } = this.state;
    const indexPath = this.readyIndexPath;
    const canInstall =
      this.state.status === AppUpdateStatus.Ready ||
      (this.state.status === AppUpdateStatus.Error &&
        this.state.failureStage === AppUpdateFailureStage.Install);
    if (!canInstall || !info || !readyFileHash || !readyFilePath || !indexPath) {
      return { success: false, state: this.getState(), error: 'No verified update is ready' };
    }

    const generation = this.transientGeneration;
    const targetVersion = info.latestVersion;
    const isCurrent = () =>
      this.transientGeneration === generation &&
      this.state.status === AppUpdateStatus.Installing &&
      this.state.info?.latestVersion === targetVersion;
    const cancelled = (): AppUpdateInstallResult => ({
      success: false,
      state: this.getState(),
      error: 'Update installation was cancelled',
    });

    this.state.lastInstallResult = null;
    this.setState({
      ...this.state,
      status: AppUpdateStatus.Installing,
      progress: null,
      errorMessage: null,
      failureStage: null,
    });

    try {
      if (isReadyUpdateStale(this.state.lastCheckedAt)) {
        let newer: VerifiedUpdate | null = null;
        try {
          const ready = this.state.info;
          const latest = await this.fetchUpdateInfo(this.resolveCurrentVersion());
          if (!isCurrent()) return cancelled();
          newer = ready && latest && !this.isSameUpdate(ready, latest.info) ? latest : null;
        } catch (error) {
          const canProceedOffline = await canProceedOfflineWithReadyUpdate(
            readyFilePath,
            indexPath,
            info,
            readyFileHash,
          );
          if (!canProceedOffline) {
            throw new Error(
              `Unable to confirm the latest update: ${
                error instanceof Error ? error.message : 'update check failed'
              }`,
            );
          }
        }
        if (newer) {
          const source = this.state.source ?? AppUpdateSource.Manual;
          this.currentSignedEnvelope = newer.envelope;
          this.readyIndexPath = null;
          this.setState({
            ...initialState(),
            status: AppUpdateStatus.Available,
            source,
            info: newer.info,
            lastCheckedAt: Date.now(),
          });
          this.startBackgroundDownload(newer, source);
          return {
            success: false,
            state: this.getState(),
            error: 'A newer update is available and must be downloaded before installation',
          };
        }
      }

      await verifyReadyUpdateDirectory(readyFilePath, indexPath, info, readyFileHash);
      if (!isCurrent()) return cancelled();
      this.hiddenWindowsForInstall = hideWindowsForInstall();
      await this.installDirectory(readyFilePath, info.latestVersion);
      return { success: true, state: this.getState() };
    } catch (error) {
      if (!isCurrent()) return cancelled();
      const message = error instanceof Error ? error.message : 'Update installation failed';
      restoreHiddenWindows(this.hiddenWindowsForInstall);
      this.hiddenWindowsForInstall = [];
      const state = this.setState({
        ...this.state,
        status: AppUpdateStatus.Error,
        errorMessage: message,
        failureStage: AppUpdateFailureStage.Install,
      });
      return { success: false, state, error: message };
    }
  }

  private async checkForUpdate(source: AppUpdateSource): Promise<AppUpdateCheckResult> {
    const previousState = this.getState();
    const previousReady = this.state.status === AppUpdateStatus.Ready ? this.getState() : null;
    const previousEnvelope = this.currentSignedEnvelope;
    const previousIndexPath = this.readyIndexPath;
    this.setState({
      ...initialState(),
      status: AppUpdateStatus.Checking,
      source,
      lastCheckedAt: previousState.lastCheckedAt,
    });
    try {
      const currentVersion = this.resolveCurrentVersion();
      const update = await this.fetchUpdateInfo(currentVersion);
      if (!update) {
        this.currentSignedEnvelope = null;
        this.readyIndexPath = null;
        this.store.delete(READY_UPDATE_CACHE_KEY);
        const state = this.setState({
          ...initialState(),
          status: AppUpdateStatus.UpToDate,
          lastCheckedAt: Date.now(),
        });
        return { success: true, state, updateFound: false };
      }

      this.currentSignedEnvelope = update.envelope;
      if (update.info.manualDownloadOnly) {
        const state = this.setState({
          ...initialState(),
          status: AppUpdateStatus.Available,
          source,
          info: update.info,
          lastCheckedAt: Date.now(),
        });
        return { success: true, state, updateFound: true };
      }

      if (
        previousReady?.info &&
        this.isSameUpdate(previousReady.info, update.info) &&
        previousReady.readyFileHash === update.info.desync.indexSha256 &&
        previousReady.readyFilePath &&
        previousIndexPath
      ) {
        this.currentSignedEnvelope = update.envelope;
        this.readyIndexPath = previousIndexPath;
        return {
          success: true,
          state: this.setState({ ...previousReady, lastCheckedAt: Date.now() }),
          updateFound: true,
        };
      }

      this.setState({
        ...initialState(),
        status: AppUpdateStatus.Available,
        source,
        info: update.info,
        lastCheckedAt: Date.now(),
      });
      this.startBackgroundDownload(update, source);
      return { success: true, state: this.getState(), updateFound: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Update check failed';
      console.warn('[AppUpdate] update check failed:', message);
      if (source === AppUpdateSource.Auto) {
        this.currentSignedEnvelope = previousEnvelope;
        this.readyIndexPath = previousIndexPath;
        const restoredState = this.setState(previousReady ?? previousState);
        return {
          success: false,
          state: restoredState,
          updateFound: false,
          error: message,
        };
      }
      if (previousReady) {
        this.currentSignedEnvelope = previousEnvelope;
        this.readyIndexPath = previousIndexPath;
      }
      const state = this.setState(
        previousReady ?? {
          ...initialState(),
          status: AppUpdateStatus.Error,
          source,
          lastCheckedAt: previousState.lastCheckedAt,
          errorMessage: message,
          failureStage: AppUpdateFailureStage.Check,
        },
      );
      return {
        success: false,
        state,
        updateFound: false,
        error: message,
      };
    }
  }

  private startBackgroundDownload(update: VerifiedUpdate, source: AppUpdateSource): void {
    if (this.downloadPromise) return;
    const { envelope, info } = update;
    const previousProgress =
      this.state.status === AppUpdateStatus.Paused &&
      this.state.info?.latestVersion === info.latestVersion
        ? this.state.progress
        : null;

    this.setState({
      ...initialState(),
      status: AppUpdateStatus.Downloading,
      source,
      info,
      progress: previousProgress,
      lastCheckedAt: this.state.lastCheckedAt,
    });

    const handle = this.downloader.startDownload(info, progress => {
      this.handleDownloadProgress(progress, info.latestVersion);
    });
    this.activeDownload = handle;

    let supersedingUpdate: VerifiedUpdate | null = null;
    this.downloadPromise = handle.promise
      .then(async result => {
        if (
          this.activeDownload !== handle ||
          this.state.status !== AppUpdateStatus.Downloading ||
          this.state.info?.latestVersion !== info.latestVersion
        ) {
          return;
        }
        this.setState({
          ...initialState(),
          status: AppUpdateStatus.Verifying,
          source,
          info,
          lastCheckedAt: this.state.lastCheckedAt,
        });

        await verifyReadyUpdateDirectory(
          result.stagingDir,
          result.indexPath,
          info,
          result.indexSha256,
        );
        if (
          this.currentStatus() !== AppUpdateStatus.Verifying ||
          this.state.info?.latestVersion !== info.latestVersion
        ) {
          return;
        }

        const readyUpdate: ReadyUpdateCache = {
          envelope,
          stagingDir: result.stagingDir,
          indexPath: result.indexPath,
          indexSha256: result.indexSha256,
        };
        this.readyIndexPath = result.indexPath;
        this.pendingReadyUpdate = { ...readyUpdate, info, source };
        supersedingUpdate = await this.recheckPendingReadyUpdate();
      })
      .catch(error => {
        if (error instanceof DownloadInterruptedError) {
          return;
        }
        if (
          (this.state.status !== AppUpdateStatus.Downloading &&
            this.state.status !== AppUpdateStatus.Verifying) ||
          this.state.info?.latestVersion !== info.latestVersion
        ) {
          return;
        }
        const message = error instanceof Error ? error.message : 'Update download failed';
        console.warn('[AppUpdate] background download failed:', message);
        this.setState({
          ...initialState(),
          status: AppUpdateStatus.Error,
          source,
          info,
          errorMessage: message,
          failureStage:
            this.state.status === AppUpdateStatus.Verifying
              ? AppUpdateFailureStage.Verify
              : AppUpdateFailureStage.Download,
        });
      })
      .finally(() => {
        if (this.activeDownload === handle) this.activeDownload = null;
        this.downloadPromise = null;
        this.startSupersedingUpdate(supersedingUpdate);
      });
  }

  private recheckPendingReadyUpdate(): Promise<VerifiedUpdate | null> {
    if (this.readyFreshnessPromise) return this.readyFreshnessPromise;
    this.readyFreshnessPromise = this.performPendingReadyRecheck().finally(() => {
      this.readyFreshnessPromise = null;
    });
    return this.readyFreshnessPromise;
  }

  private async performPendingReadyRecheck(): Promise<VerifiedUpdate | null> {
    const pending = this.pendingReadyUpdate;
    if (!pending) return null;
    this.setState({
      ...initialState(),
      status: AppUpdateStatus.Verifying,
      source: pending.source,
      info: pending.info,
      lastCheckedAt: this.state.lastCheckedAt,
    });
    try {
      const latest = await this.fetchUpdateInfo(this.resolveCurrentVersion());
      if (this.pendingReadyUpdate !== pending) return null;
      if (!latest) {
        this.pendingReadyUpdate = null;
        this.currentSignedEnvelope = null;
        this.readyIndexPath = null;
        this.store.delete(READY_UPDATE_CACHE_KEY);
        this.setState({
          ...initialState(),
          status: AppUpdateStatus.UpToDate,
          lastCheckedAt: Date.now(),
        });
        return null;
      }
      if (this.isSameUpdate(pending.info, latest.info)) {
        const readyUpdate: ReadyUpdateCache = {
          envelope: latest.envelope,
          stagingDir: pending.stagingDir,
          indexPath: pending.indexPath,
          indexSha256: pending.indexSha256,
        };
        this.store.set<ReadyUpdateCache>(READY_UPDATE_CACHE_KEY, readyUpdate);
        this.pendingReadyUpdate = null;
        this.currentSignedEnvelope = latest.envelope;
        this.readyIndexPath = pending.indexPath;
        this.setState({
          ...initialState(),
          status: AppUpdateStatus.Ready,
          source: pending.source,
          info: latest.info,
          lastCheckedAt: Date.now(),
          readyFilePath: pending.stagingDir,
          readyFileHash: pending.indexSha256,
        });
        return null;
      }

      this.pendingReadyUpdate = null;
      this.currentSignedEnvelope = latest.envelope;
      this.readyIndexPath = null;
      this.store.delete(READY_UPDATE_CACHE_KEY);
      this.setState({
        ...initialState(),
        status: AppUpdateStatus.Available,
        source: pending.source,
        info: latest.info,
        lastCheckedAt: Date.now(),
      });
      return latest;
    } catch (error) {
      if (this.pendingReadyUpdate === pending) {
        const message = error instanceof Error ? error.message : 'Update freshness check failed';
        console.warn('[AppUpdate] ready update freshness check failed:', message);
        this.setState({
          ...initialState(),
          status: AppUpdateStatus.Error,
          source: pending.source,
          info: pending.info,
          lastCheckedAt: this.state.lastCheckedAt,
          errorMessage: `Unable to confirm the latest update: ${message}`,
          failureStage: AppUpdateFailureStage.Verify,
        });
      }
      return null;
    }
  }

  private startSupersedingUpdate(update: VerifiedUpdate | null): void {
    if (!update || update.info.manualDownloadOnly) return;
    if (
      this.state.status !== AppUpdateStatus.Available ||
      this.state.info?.latestVersion !== update.info.latestVersion
    ) {
      return;
    }
    this.startBackgroundDownload(update, this.state.source ?? AppUpdateSource.Auto);
  }

  private isSameUpdate(left: AppUpdateInfo, right: AppUpdateInfo): boolean {
    return (
      left.latestVersion === right.latestVersion &&
      left.desync.indexSha256 === right.desync.indexSha256 &&
      left.manualDownloadOnly === right.manualDownloadOnly
    );
  }

  private currentStatus(): AppUpdateStatus {
    return this.state.status;
  }

  private handleDownloadProgress(progress: AppUpdateDownloadProgress, version: string): void {
    if (
      this.currentStatus() !== AppUpdateStatus.Downloading ||
      this.state.info?.latestVersion !== version
    ) {
      return;
    }
    this.setState({ ...this.state, progress });
  }

  getChannelPreference(): AppUpdateReleaseChannel {
    return readChannelPreference(this.store);
  }

  setChannelPreference(channel: AppUpdateChannelPreference): void {
    writeChannelPreference(this.store, channel);
    this.clearTransientUpdateState();
  }

  private resolveReleaseChannel(): AppUpdateReleaseChannel {
    return readChannelPreference(this.store);
  }

  private manifestCacheKey(target: UpdateTarget): string {
    return manifestCacheKeyForChannel(this.resolveReleaseChannel(), target);
  }

  private clearTransientUpdateState(): void {
    this.transientGeneration += 1;
    this.activeDownload?.cancel();
    this.activeDownload = null;
    this.currentSignedEnvelope = null;
    this.readyIndexPath = null;
    this.pendingReadyUpdate = null;
    this.setState(initialState());
  }

  private restoreReadyUpdate(): void {
    if (this.isUpdateDisabled()) {
      this.store.delete(READY_UPDATE_CACHE_KEY);
      return;
    }
    let restored: RestoredReadyUpdate | null = null;
    try {
      restored = readReadyUpdateCache({
        cached: this.store.get<unknown>(READY_UPDATE_CACHE_KEY),
        target: this.resolveUpdateTarget(),
        channel: this.resolveReleaseChannel(),
        currentVersion: this.resolveCurrentVersion(),
      });
    } catch {
      restored = null;
    }
    if (!restored) {
      this.store.delete(READY_UPDATE_CACHE_KEY);
      return;
    }
    this.currentSignedEnvelope = restored.envelope;
    this.readyIndexPath = restored.indexPath;
    this.pendingReadyUpdate = { ...restored, source: AppUpdateSource.Auto };
    this.state = {
      ...initialState(),
      status: AppUpdateStatus.Verifying,
      source: AppUpdateSource.Auto,
      info: restored.info,
    };
  }

  private async fetchUpdateInfo(currentVersion: string): Promise<VerifiedUpdate | null> {
    const target = this.resolveUpdateTarget();
    if (!target) return null;
    const { platform, arch, variant } = target;
    const channel = this.resolveReleaseChannel();
    const cacheKey = this.manifestCacheKey(target);
    const cachedManifest = this.readCachedManifest(cacheKey);
    const url = new URL(UPDATE_ENDPOINT);
    url.searchParams.set('channel', channel);
    url.searchParams.set('platform', platform);
    url.searchParams.set('arch', arch);
    url.searchParams.set('variant', variant);

    const fetchImpl = typeof net?.fetch === 'function' ? net.fetch.bind(net) : fetch;
    const response = await fetchImpl(url.toString(), {
      headers: cachedManifest
        ? { 'if-none-match': cachedManifest.etag, accept: 'application/json' }
        : { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 404) {
      this.store.delete(cacheKey);
      return null;
    }
    if (response.status === 304 && !cachedManifest) {
      throw new Error('Update service returned 304 without a cached manifest');
    }
    if (response.status !== 304 && !response.ok) {
      throw new Error(`Update service returned HTTP ${response.status}`);
    }
    const envelope: unknown =
      response.status === 304 ? cachedManifest?.envelope : await response.json();
    const payload = verifyAndDecodeUpdateManifest(envelope);
    const info = toUpdateInfo(payload, target, isDesyncAutoUpdateEnabled(target.platform), channel);
    if (response.status !== 304) {
      const receivedEtag = response.headers.get('etag');
      if (receivedEtag)
        this.store.set<CachedSignedManifest>(cacheKey, { etag: receivedEtag, envelope });
      else this.store.delete(cacheKey);
    }
    if (!info || !gt(info.latestVersion, currentVersion)) return null;
    return { envelope, info, target };
  }

  private resolveUpdateTarget(): UpdateTarget | null {
    const platform = process.platform;
    const arch = process.arch;
    if (!SUPPORTED_UPDATE_PLATFORMS.has(platform) || !SUPPORTED_UPDATE_ARCHITECTURES.has(arch)) {
      return null;
    }
    return { platform, arch, variant: resolveBuildVariant() };
  }

  private readCachedManifest(key: string): CachedSignedManifest | null {
    const value = this.store.get<unknown>(key);
    if (
      !value ||
      typeof value !== 'object' ||
      typeof (value as CachedSignedManifest).etag !== 'string' ||
      !(value as CachedSignedManifest).etag ||
      !('envelope' in value)
    ) {
      return null;
    }
    return value as CachedSignedManifest;
  }

  private isUpdateDisabled(): boolean {
    return (
      this.enterpriseBuild ||
      this.store.get<{ disableUpdate?: boolean }>('enterprise_config')?.disableUpdate === true
    );
  }

  private updateDisabledMessage(): string {
    return this.enterpriseBuild
      ? ENTERPRISE_BUILD_UPDATE_DISABLED_MESSAGE
      : 'Updates are disabled by enterprise policy';
  }

  private clearStateIfUpdatesDisabled(): boolean {
    if (!this.isUpdateDisabled()) return false;
    this.transientGeneration += 1;
    this.activeDownload?.cancel();
    this.activeDownload = null;
    this.currentSignedEnvelope = null;
    this.readyIndexPath = null;
    this.pendingReadyUpdate = null;
    this.store.delete(READY_UPDATE_CACHE_KEY);
    if (this.state.status !== AppUpdateStatus.Idle || this.state.info !== null) {
      this.setState(initialState());
    }
    return true;
  }

  private resolveCurrentVersion(): string {
    const version = app.getVersion();
    if (!valid(version)) throw new Error(`Current application version is not SemVer: ${version}`);
    return version;
  }

  isMandatoryForCurrentVersion(): boolean {
    const info = this.state.info;
    return Boolean(
      info?.mandatory &&
      info.minimumSupportedVersion &&
      lt(this.resolveCurrentVersion(), info.minimumSupportedVersion),
    );
  }

  private setState(nextState: AppUpdateRuntimeState): AppUpdateRuntimeState {
    this.state = {
      ...nextState,
      lastInstallResult: nextState.lastInstallResult ?? this.state.lastInstallResult,
    };
    const snapshot = this.getState();
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(AppUpdateIpc.StateChanged, snapshot);
    }
    return snapshot;
  }
}
