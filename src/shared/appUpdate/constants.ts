export const AppUpdateStatus = {
  Idle: 'idle',
  Checking: 'checking',
  Available: 'available',
  Downloading: 'downloading',
  Paused: 'paused',
  /** The installer bytes are on disk; the signed-manifest checksum and freshness checks are running. */
  Verifying: 'verifying',
  Ready: 'ready',
  Installing: 'installing',
  UpToDate: 'up_to_date',
  Error: 'error',
} as const;

export type AppUpdateStatus = (typeof AppUpdateStatus)[keyof typeof AppUpdateStatus];

export const AppUpdateFailureStage = {
  Check: 'check',
  Download: 'download',
  Verify: 'verify',
  Install: 'install',
} as const;
export type AppUpdateFailureStage =
  (typeof AppUpdateFailureStage)[keyof typeof AppUpdateFailureStage];

export const AppUpdateSource = {
  Auto: 'auto',
  Manual: 'manual',
} as const;

export type AppUpdateSource = (typeof AppUpdateSource)[keyof typeof AppUpdateSource];

export const AppUpdateChannelPreference = {
  Stable: 'stable',
  Beta: 'beta',
} as const;
export type AppUpdateChannelPreference =
  (typeof AppUpdateChannelPreference)[keyof typeof AppUpdateChannelPreference];

export const AppUpdateIpc = {
  GetChannel: 'appUpdate:getChannel',
  SetChannel: 'appUpdate:setChannel',
  GetState: 'appUpdate:getState',
  CheckNow: 'appUpdate:checkNow',
  RetryDownload: 'appUpdate:retryDownload',
  PauseDownload: 'appUpdate:pauseDownload',
  ResumeDownload: 'appUpdate:resumeDownload',
  CancelDownload: 'appUpdate:cancelDownload',
  InstallReady: 'appUpdate:installReady',
  RevealDownload: 'appUpdate:revealDownload',
  StateChanged: 'appUpdate:stateChanged',
} as const;

export interface AppUpdateDownloadProgress {
  received: number;
  total: number | undefined;
  percent: number | undefined;
  speed: number | undefined;
}

export const AppUpdateInstallOutcome = {
  Pending: 'pending',
  Succeeded: 'succeeded',
  Failed: 'failed',
} as const;
export type AppUpdateInstallOutcome =
  (typeof AppUpdateInstallOutcome)[keyof typeof AppUpdateInstallOutcome];
export interface AppUpdateInstallResult {
  outcome: AppUpdateInstallOutcome;
  targetVersion: string;
  detail: string | null;
  recordedAt: number;
}

export interface AppUpdateDesyncInfo {
  format: 'caidx';
  /** HTTPS URL of the immutable `.caidx` directory index on the download CDN. */
  indexUrl: string;
  indexSize: number;
  /** Lowercase hex SHA-256 of the `.caidx` index file, authorized by the Ed25519 manifest. */
  indexSha256: string;
  /** Content-addressable chunk store base URLs (e.g. `https://downloads.rongxzyai.com/chunks/`). */
  chunkStores: string[];
  /** Total unpacked application directory size in bytes for progress and disk-space checks. */
  unpackedSize: number;
}

export interface AppUpdateInfo {
  latestVersion: string;
  url: string;
  expectedSize: number;
  expectedSha256: string;
  /** Content-addressable directory update metadata authorized by the signed manifest. */
  desync: AppUpdateDesyncInfo;
  /** The current build must open the installer URL instead of running in-place desync updates. */
  manualDownloadOnly: boolean;
  mandatory: boolean;
  minimumSupportedVersion: string | null;
}

export interface AppUpdateRuntimeState {
  status: AppUpdateStatus;
  source: AppUpdateSource | null;
  info: AppUpdateInfo | null;
  progress: AppUpdateDownloadProgress | null;
  lastCheckedAt: number | null;
  readyFilePath: string | null;
  readyFileHash: string | null;
  errorMessage: string | null;
  failureStage: AppUpdateFailureStage | null;
  lastInstallResult: AppUpdateInstallResult | null;
}

export interface AppUpdateCheckResult {
  success: boolean;
  state: AppUpdateRuntimeState;
  updateFound: boolean;
  error?: string;
}

export const APP_UPDATE_POLL_INTERVAL_MS = 12 * 60 * 60 * 1000;
export const APP_UPDATE_STARTUP_DELAY_MIN_MS = 30 * 1000;
export const APP_UPDATE_STARTUP_DELAY_JITTER_MS = 60 * 1000;
