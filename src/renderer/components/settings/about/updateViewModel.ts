import {
  AppUpdateFailureStage,
  type AppUpdateInfo,
  AppUpdateInstallOutcome,
  type AppUpdateRuntimeState,
  AppUpdateStatus,
} from '../../../../shared/appUpdate/constants';

export const UpdateViewMode = {
  Idle: 'idle',
  UpToDate: 'up_to_date',
  Checking: 'checking',
  Available: 'available',
  Downloading: 'downloading',
  Paused: 'paused',
  Verifying: 'verifying',
  Ready: 'ready',
  Installing: 'installing',
  Error: 'error',
} as const;

export type UpdateViewMode = (typeof UpdateViewMode)[keyof typeof UpdateViewMode];

export const UpdateRetryAction = {
  Check: 'check',
  Download: 'download',
  Install: 'install',
} as const;

export type UpdateRetryAction = (typeof UpdateRetryAction)[keyof typeof UpdateRetryAction];

export interface UpdateViewModel {
  mode: UpdateViewMode;
  latestVersion: string | null;
  manualDownloadOnly: boolean;
  canCheck: boolean;
  isBusy: boolean;
  retryAction: UpdateRetryAction | null;
  hasVisibleLastInstallResult: boolean;
  canDownloadStandalone: boolean;
  errorMessage: string | null;
}

export function validLatestVersion(info: AppUpdateInfo | null | undefined): string | null {
  return info?.latestVersion?.trim() || null;
}

function resolveMode(update: AppUpdateRuntimeState, latestVersion: string | null): UpdateViewMode {
  switch (update.status) {
    case AppUpdateStatus.Idle:
      return update.lastCheckedAt !== null ? UpdateViewMode.UpToDate : UpdateViewMode.Idle;
    case AppUpdateStatus.UpToDate:
      return UpdateViewMode.UpToDate;
    case AppUpdateStatus.Checking:
      return UpdateViewMode.Checking;
    case AppUpdateStatus.Available:
      return latestVersion ? UpdateViewMode.Available : UpdateViewMode.Idle;
    case AppUpdateStatus.Downloading:
      return UpdateViewMode.Downloading;
    case AppUpdateStatus.Paused:
      return UpdateViewMode.Paused;
    case AppUpdateStatus.Verifying:
      return UpdateViewMode.Verifying;
    case AppUpdateStatus.Ready:
      return latestVersion ? UpdateViewMode.Ready : UpdateViewMode.Idle;
    case AppUpdateStatus.Installing:
      return UpdateViewMode.Installing;
    case AppUpdateStatus.Error:
      return UpdateViewMode.Error;
  }
}

function resolveRetryAction(
  update: AppUpdateRuntimeState,
  mode: UpdateViewMode,
  latestVersion: string | null,
): UpdateRetryAction | null {
  if (mode !== UpdateViewMode.Error) return null;
  if (!latestVersion || update.failureStage === AppUpdateFailureStage.Check) {
    return UpdateRetryAction.Check;
  }
  if (update.failureStage === AppUpdateFailureStage.Install) {
    return UpdateRetryAction.Install;
  }
  if (
    update.failureStage === AppUpdateFailureStage.Download ||
    update.failureStage === AppUpdateFailureStage.Verify
  ) {
    return UpdateRetryAction.Download;
  }
  return UpdateRetryAction.Check;
}

export function resolveUpdateViewModel(update: AppUpdateRuntimeState): UpdateViewModel {
  const latestVersion = validLatestVersion(update.info);
  const mode = resolveMode(update, latestVersion);
  const lastResult = update.lastInstallResult;
  const hasVisibleLastInstallResult = Boolean(
    lastResult &&
    update.status !== AppUpdateStatus.Installing &&
    (lastResult.outcome === AppUpdateInstallOutcome.Failed ||
      (lastResult.outcome === AppUpdateInstallOutcome.Succeeded &&
        Boolean(lastResult.targetVersion?.trim()))),
  );
  const canDownloadStandalone = mode === UpdateViewMode.Error;
  const errorMessage = mode === UpdateViewMode.Error ? update.errorMessage?.trim() || null : null;

  return {
    mode,
    latestVersion,
    manualDownloadOnly: Boolean(update.info?.manualDownloadOnly),
    canCheck: mode === UpdateViewMode.Idle || mode === UpdateViewMode.UpToDate,
    isBusy:
      mode === UpdateViewMode.Checking ||
      mode === UpdateViewMode.Verifying ||
      mode === UpdateViewMode.Installing,
    retryAction: resolveRetryAction(update, mode, latestVersion),
    hasVisibleLastInstallResult,
    canDownloadStandalone,
    errorMessage,
  };
}
