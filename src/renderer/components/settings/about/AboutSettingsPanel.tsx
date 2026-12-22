import { getBranding } from '@shared/branding';
import { Button } from '@shared/components/ui/button';
import { Card } from '@shared/components/ui/card';
import { Progress } from '@shared/components/ui/progress';
import { Switch } from '@shared/components/ui/switch';
import { cn } from '@shared/lib/utils';
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import {
  AppUpdateChannelPreference,
  AppUpdateFailureStage,
  AppUpdateInstallOutcome,
  AppUpdateStatus,
} from '../../../../shared/appUpdate/constants';
import { TELEMETRY_ENABLED_STORE_KEY } from '../../../../shared/telemetry/constants';
import { useAppUpdateState } from '../../../app/useAppUpdateState';
import { normalizeError } from '../../../services/errorNormalization';
import {
  GITHUB_REPO_URL,
  openGitHubRepository,
  shouldShowGitHubLinks,
} from '../../../services/githubStarPrompt';
import { i18nService } from '../../../services/i18n';
import { localStore } from '../../../services/store';
import { showAppToast } from '../../../services/toastNotification';
import { useIsEnterpriseBuild } from '../useIsEnterpriseBuild';
import { resolveUpdateViewModel, UpdateRetryAction, UpdateViewMode } from './updateViewModel';

const OFFICIAL_WEBSITE_URL = 'https://www.rongxzyai.com';

const formatBytes = (value: number) =>
  value < 1024 * 1024
    ? `${Math.round(value / 1024)} KB`
    : `${(value / (1024 * 1024)).toFixed(1)} MB`;

interface AboutSettingsPanelProps {
  setError: (message: string | null) => void;
  setNoticeMessage: (message: string | null) => void;
  hasEnterpriseConfig?: boolean;
  managedModelsOnly?: boolean;
}

export default function AboutSettingsPanel({
  setError,
  setNoticeMessage,
  hasEnterpriseConfig = false,
  managedModelsOnly = false,
}: AboutSettingsPanelProps) {
  const update = useAppUpdateState();
  const vm = resolveUpdateViewModel(update);
  const [appVersion, setAppVersion] = useState('');
  const isEnterpriseBuild = useIsEnterpriseBuild();
  const showGitHubLinks = shouldShowGitHubLinks({
    isEnterpriseBuild,
    hasEnterpriseConfig,
    managedModelsOnly,
  });
  const [isExportingLogs, setIsExportingLogs] = useState(false);
  const [betaChannelEnabled, setBetaChannelEnabled] = useState(false);
  const [telemetryEnabled, setTelemetryEnabled] = useState(true);
  const [isInstallStarting, setIsInstallStarting] = useState(false);

  useEffect(() => {
    void window.electron.appInfo.getVersion().then(setAppVersion);
    void window.electron.appUpdate
      .getChannel()
      .then(channel => setBetaChannelEnabled(channel === AppUpdateChannelPreference.Beta))
      .catch(() => setBetaChannelEnabled(false));
    void localStore
      .getItem<boolean>(TELEMETRY_ENABLED_STORE_KEY)
      .then(enabled => setTelemetryEnabled(enabled !== false))
      .catch(() => setTelemetryEnabled(true));
  }, []);

  useEffect(() => {
    if (update.status !== AppUpdateStatus.Ready && update.status !== AppUpdateStatus.Installing) {
      setIsInstallStarting(false);
    }
  }, [update.status]);

  const handleInstall = useCallback(() => {
    if (isInstallStarting) return;
    setIsInstallStarting(true);
    void window.electron.appUpdate
      .installReady()
      .then(result => {
        if (!result.success) {
          setIsInstallStarting(false);
          showAppToast({
            message: normalizeError(result.error || i18nService.t('updateInstallFailed')),
            isError: true,
          });
        }
      })
      .catch(error => {
        setIsInstallStarting(false);
        showAppToast({
          message: normalizeError(error || i18nService.t('updateInstallFailed')),
          isError: true,
        });
      });
  }, [isInstallStarting]);

  const handleErrorAction = useCallback(() => {
    if (vm.retryAction === UpdateRetryAction.Install) {
      handleInstall();
    } else if (vm.retryAction === UpdateRetryAction.Download) {
      void window.electron.appUpdate.retryDownload();
    } else {
      void window.electron.appUpdate.checkNow({ manual: true });
    }
  }, [handleInstall, vm.retryAction]);

  const handleExportLogs = useCallback(async () => {
    if (isExportingLogs) {
      return;
    }

    setError(null);
    setNoticeMessage(null);
    setIsExportingLogs(true);
    try {
      const result = await window.electron.log.exportZip();
      if (!result.success) {
        setError(result.error || i18nService.t('aboutExportLogsFailed'));
        return;
      }
      if (result.canceled) {
        return;
      }

      if (result.path) {
        await window.electron.shell.showItemInFolder(result.path);
      }

      if ((result.missingEntries?.length ?? 0) > 0) {
        const missingList = result.missingEntries?.join(', ') || '';
        setNoticeMessage(`${i18nService.t('aboutExportLogsPartial')}: ${missingList}`);
      } else {
        setNoticeMessage(i18nService.t('aboutExportLogsSuccess'));
      }
    } catch (exportError) {
      setError(
        exportError instanceof Error ? exportError.message : i18nService.t('aboutExportLogsFailed'),
      );
    } finally {
      setIsExportingLogs(false);
    }
  }, [isExportingLogs, setError, setNoticeMessage]);

  const progress = update.progress;
  const isDownloading = vm.mode === UpdateViewMode.Downloading;
  const isPaused = vm.mode === UpdateViewMode.Paused;
  const failureLabel =
    update.failureStage === AppUpdateFailureStage.Download
      ? i18nService.t('updateDownloadFailed')
      : update.failureStage === AppUpdateFailureStage.Verify
        ? i18nService.t('updateVerifyFailed')
        : update.failureStage === AppUpdateFailureStage.Install
          ? i18nService.t('updateInstallFailed')
          : i18nService.t('updateCheckFailed');
  const retryLabel =
    vm.retryAction === UpdateRetryAction.Install
      ? i18nService.t('updateInstallRetry')
      : vm.retryAction === UpdateRetryAction.Check
        ? i18nService.t('updateCheckNow')
        : i18nService.t('updateRetry');

  const updateSubtitle = (() => {
    switch (vm.mode) {
      case UpdateViewMode.Idle:
        return i18nService.t('updateNotChecked');
      case UpdateViewMode.UpToDate:
        return update.lastCheckedAt
          ? `${i18nService.t('updateUpToDate')} · ${i18nService.t('updateLastChecked')}${new Date(update.lastCheckedAt).toLocaleString()}`
          : i18nService.t('updateUpToDate');
      case UpdateViewMode.Checking:
        return i18nService.t('updateChecking');
      case UpdateViewMode.Available: {
        const base = `${i18nService.t('updateAvailablePill')} v${vm.latestVersion}`;
        return vm.manualDownloadOnly ? `${base} · ${i18nService.t('updateManualOnlyHint')}` : base;
      }
      case UpdateViewMode.Downloading:
        return vm.latestVersion
          ? i18nService.t('updateDownloadingVersion').replace('{version}', vm.latestVersion)
          : i18nService.t('updateDownloading');
      case UpdateViewMode.Paused:
        return vm.latestVersion
          ? i18nService.t('updatePausedVersion').replace('{version}', vm.latestVersion)
          : i18nService.t('updatePaused');
      case UpdateViewMode.Verifying:
        return vm.latestVersion
          ? i18nService.t('updateVerifyingVersion').replace('{version}', vm.latestVersion)
          : i18nService.t('updateVerifying');
      case UpdateViewMode.Ready:
        return vm.latestVersion
          ? i18nService.t('updateReadyVersion').replace('{version}', vm.latestVersion)
          : i18nService.t('updateReadyTitle');
      case UpdateViewMode.Installing:
        return i18nService.t('updateInstalling');
      case UpdateViewMode.Error: {
        const errorDetail = update.errorMessage ? normalizeError(update.errorMessage) : null;
        return errorDetail
          ? `${failureLabel}：${errorDetail}`
          : `${failureLabel} · ${i18nService.t('updateFailureHint')}`;
      }
    }
  })();

  const busyButtonLabel =
    vm.mode === UpdateViewMode.Checking
      ? i18nService.t('updateChecking')
      : vm.mode === UpdateViewMode.Verifying
        ? i18nService.t('updateVerifyingShort')
        : i18nService.t('updateInstallingShort');

  return (
    <div className="flex min-h-full flex-col items-center pt-6 pb-3">
      {/* Product identity. The sidebar owns the only brand mark. */}
      <span className="text-xl font-semibold text-foreground">{getBranding().productName}</span>
      <span className="text-xs text-muted-foreground mt-1">
        {getBranding().englishName} · v{appVersion}
      </span>
      <span className="text-xs text-muted-foreground mt-0.5">{i18nService.t('aboutTagline')}</span>

      {/* Info Card */}
      <Card className="w-full mt-8 py-0 gap-0">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <span className="text-sm text-foreground">{i18nService.t('aboutVersion')}</span>
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">{appVersion}</span>
          </div>
        </div>
        {!isEnterpriseBuild && (
          <>
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border">
              <div className="min-w-0">
                <div className="text-sm text-foreground">
                  {i18nService.t('aboutUpdateBetaChannel')}
                </div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  {i18nService.t('aboutUpdateBetaChannelHint')}
                </div>
              </div>
              <Switch
                checked={betaChannelEnabled}
                disabled={vm.isBusy || isDownloading || isPaused}
                aria-label={i18nService.t('aboutUpdateBetaChannel')}
                onCheckedChange={checked => {
                  const channel = checked
                    ? AppUpdateChannelPreference.Beta
                    : AppUpdateChannelPreference.Stable;
                  void window.electron.appUpdate.setChannel(channel).then(next => {
                    setBetaChannelEnabled(next === AppUpdateChannelPreference.Beta);
                    void window.electron.appUpdate.checkNow({ manual: true });
                  });
                }}
              />
            </div>
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border">
              <div className="min-w-0">
                <div className="text-sm text-foreground">
                  {i18nService.t('aboutTelemetryEnabled')}
                </div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  {i18nService.t('aboutTelemetryEnabledHint')}
                </div>
              </div>
              <Switch
                checked={telemetryEnabled}
                aria-label={i18nService.t('aboutTelemetryEnabled')}
                onCheckedChange={checked => {
                  setTelemetryEnabled(checked);
                  void localStore.setItem(TELEMETRY_ENABLED_STORE_KEY, checked);
                }}
              />
            </div>
            <div className="px-4 py-3 border-b border-border">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-sm text-foreground">
                    {i18nService.t('updateSectionTitle')}
                  </div>
                  <div
                    className={cn(
                      'text-xs mt-0.5',
                      vm.mode === UpdateViewMode.Error
                        ? 'text-destructive'
                        : 'text-muted-foreground',
                    )}
                    role={vm.isBusy ? 'status' : undefined}
                  >
                    {updateSubtitle}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {vm.canCheck ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void window.electron.appUpdate.checkNow({ manual: true })}
                    >
                      {i18nService.t('updateCheckNow')}
                    </Button>
                  ) : vm.isBusy ? (
                    <Button variant="outline" size="sm" disabled>
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                      {busyButtonLabel}
                    </Button>
                  ) : vm.mode === UpdateViewMode.Available ? (
                    <Button
                      size="sm"
                      onClick={() => void window.electron.appUpdate.retryDownload()}
                    >
                      {i18nService.t(
                        vm.manualDownloadOnly ? 'updateOpenDownloadPage' : 'updateDownloadNow',
                      )}
                    </Button>
                  ) : isDownloading ? (
                    <Button variant="outline" size="sm" disabled>
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                      {i18nService.t('updateDownloadingPill')}
                    </Button>
                  ) : vm.mode === UpdateViewMode.Ready ? (
                    <Button
                      size="sm"
                      disabled={isInstallStarting}
                      aria-busy={isInstallStarting}
                      onClick={handleInstall}
                    >
                      {i18nService.t('updateReadyConfirm')}
                    </Button>
                  ) : (
                    <>
                      {vm.canDownloadStandalone ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            const url = update.info?.url || OFFICIAL_WEBSITE_URL;
                            void window.electron.shell.openExternal(url);
                          }}
                        >
                          {i18nService.t('updateDownloadStandalone')}
                        </Button>
                      ) : null}
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={vm.retryAction === UpdateRetryAction.Install && isInstallStarting}
                        onClick={handleErrorAction}
                      >
                        {retryLabel}
                      </Button>
                    </>
                  )}
                </div>
              </div>
              {isDownloading || isPaused ? (
                <div className="mt-3 space-y-1.5">
                  <Progress
                    value={
                      progress?.percent === undefined
                        ? null
                        : Math.min(100, Math.max(0, progress.percent * 100))
                    }
                  />
                  <div className="flex justify-between text-xs tabular-nums text-muted-foreground">
                    <span>
                      {isPaused
                        ? i18nService.t('updatePaused')
                        : progress
                          ? progress.percent !== undefined && progress.total
                            ? `${formatBytes(progress.received)} / ${formatBytes(progress.total)}`
                            : formatBytes(progress.received)
                          : i18nService.t('updateDownloading')}
                    </span>
                    <span>
                      {progress?.percent !== undefined
                        ? `${Math.round(progress.percent * 100)}%`
                        : ''}
                      {isDownloading && progress?.speed
                        ? ` · ${formatBytes(progress.speed)}/s`
                        : ''}
                    </span>
                  </div>
                </div>
              ) : null}
              {vm.hasVisibleLastInstallResult && update.lastInstallResult ? (
                <div className="text-xs text-muted-foreground mt-2" role="status">
                  {update.lastInstallResult.outcome === AppUpdateInstallOutcome.Succeeded
                    ? i18nService
                        .t('updatePreviousInstallSucceeded')
                        .replace('{version}', update.lastInstallResult.targetVersion)
                    : `${i18nService.t('updatePreviousInstallFailed')}${update.lastInstallResult.detail ? `: ${normalizeError(update.lastInstallResult.detail)}` : ''}`}
                </div>
              ) : null}
            </div>
            {showGitHubLinks && (
              <div className="flex items-center justify-between px-4 py-3 border-b border-border">
                <span className="text-sm text-foreground">GitHub</span>
                <a
                  href={GITHUB_REPO_URL}
                  onClick={event => {
                    event.preventDefault();
                    void openGitHubRepository();
                  }}
                  rel="noopener noreferrer"
                  className="theme-surface-settings-link"
                >
                  {i18nService.t('aboutStarOnGithub')}
                </a>
              </div>
            )}
          </>
        )}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <span className="text-sm text-foreground">{i18nService.t('aboutOfficialWebsite')}</span>
          <a
            href={OFFICIAL_WEBSITE_URL}
            onClick={event => {
              event.preventDefault();
              void window.electron.shell.openExternal(OFFICIAL_WEBSITE_URL);
            }}
            rel="noopener noreferrer"
            className="theme-surface-settings-link"
          >
            {OFFICIAL_WEBSITE_URL}
          </a>
        </div>
        <div className="flex items-center justify-between px-4 py-3">
          <span className="text-sm text-foreground">{i18nService.t('aboutUsLabel')}</span>
          <a
            href="http://www.rongxzy.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="theme-surface-settings-link"
          >
            {i18nService.t('aboutCompanyName')}
          </a>
        </div>
        <div className="flex items-center justify-between px-4 py-3 border-t border-border">
          <span className="text-sm text-foreground">{i18nService.t('aboutDiagnosticLogs')}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={e => {
              e.stopPropagation();
              void handleExportLogs();
            }}
            disabled={isExportingLogs}
          >
            {isExportingLogs
              ? i18nService.t('aboutExportingLogs')
              : i18nService.t('aboutExportLogs')}
          </Button>
        </div>
      </Card>
    </div>
  );
}
