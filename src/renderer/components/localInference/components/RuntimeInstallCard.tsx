import { Button } from '@shared/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@shared/components/ui/collapsible';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@shared/components/ui/select';
import { Skeleton } from '@shared/components/ui/skeleton';
import { Spinner } from '@shared/components/ui/spinner';
import { cn } from '@shared/lib/utils';
import { ArrowRightLeft, ChevronRight, Download, RotateCcw, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import type {
  LlamaCppBackendInfo,
  LlamaCppInstallProgress,
  LlamaCppRuntimeInstallSnapshot,
  LlamaCppStatusSnapshot,
} from '../../../../shared/llamacpp';
import { LlamaCppBackendError } from '../../../../shared/llamacpp';
import { i18nService } from '../../../services/i18n';
import { LocalInferenceToastKind } from '../types';
import { formatBytes } from '../utils/progress';
import { InstallProgressBar } from './Common';

const RuntimeMetadataStatus = {
  Loading: 'loading',
  Ready: 'ready',
  Error: 'error',
} as const;
type RuntimeMetadataStatus = (typeof RuntimeMetadataStatus)[keyof typeof RuntimeMetadataStatus];

const RuntimeDownloadPhase = {
  Downloading: 'downloading',
  DownloadingProgress: 'downloading-progress',
} as const;

function translateRuntimeError(error: string | undefined): string | undefined {
  if (error === LlamaCppBackendError.CudaRequiresNvidiaGpu) {
    return i18nService.t('localInferenceCudaRequiresNvidiaGpu');
  }
  if (error === LlamaCppBackendError.SwitchRequiresStoppedService) {
    return i18nService.t('localInferenceBackendSwitchRequiresStoppedService');
  }
  return error;
}

type RuntimeInstallCardProps = {
  runtimeInstallSnapshot: LlamaCppRuntimeInstallSnapshot;
  hasCudaGpu?: boolean;
  hideTitle?: boolean;
  onNotify?: (message: string, kind: LocalInferenceToastKind, autoDismiss?: boolean) => void;
};

function isInstalled(status: LlamaCppStatusSnapshot | null): boolean {
  return Boolean(status && ['installed', 'starting', 'running', 'stopped'].includes(status.status));
}

function isActive(progress: LlamaCppInstallProgress | null): boolean {
  return Boolean(
    progress && !['done', 'failed', 'cancelled', 'needs-manual'].includes(progress.phase),
  );
}

function canCancel(progress: LlamaCppInstallProgress | null): boolean {
  return Boolean(
    progress && ['starting', 'downloading', 'downloading-progress'].includes(progress.phase),
  );
}

function isRuntimeDownloadProgress(progress: LlamaCppInstallProgress | null): boolean {
  return Boolean(
    progress &&
    (progress.phase === RuntimeDownloadPhase.Downloading ||
      progress.phase === RuntimeDownloadPhase.DownloadingProgress),
  );
}

export function RuntimeInstallCard({
  runtimeInstallSnapshot,
  hasCudaGpu = true,
  hideTitle = false,
  onNotify,
}: RuntimeInstallCardProps) {
  const [usesBundledRuntime, setUsesBundledRuntime] = useState<boolean | null>(null);
  const [backends, setBackends] = useState<LlamaCppBackendInfo[]>([]);
  const [selectedKey, setSelectedKey] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [metadataStatus, setMetadataStatus] = useState<RuntimeMetadataStatus>(
    RuntimeMetadataStatus.Loading,
  );
  const [status, setStatus] = useState<LlamaCppStatusSnapshot | null>(null);
  const [error, setError] = useState<string>();
  const progress = runtimeInstallSnapshot.progress ?? null;
  const active = runtimeInstallSnapshot.active || isActive(progress);
  const cancellable = canCancel(progress);

  const notify = useCallback(
    (message: string, kind: LocalInferenceToastKind, autoDismiss = true) => {
      onNotify?.(message, kind, autoDismiss);
    },
    [onNotify],
  );

  const selectedBackend = useMemo(
    () => backends.find(backend => backend.versionBackend === selectedKey),
    [backends, selectedKey],
  );
  const currentBackend = useMemo(() => backends.find(backend => backend.current), [backends]);

  const loadMetadata = useCallback(async (): Promise<LlamaCppBackendInfo | undefined> => {
    const [nextStatus, list] = await Promise.all([
      window.electron.llamacpp.status(),
      window.electron.llamacpp.listBackends(),
    ]);
    setStatus(nextStatus);
    if (!list.success) {
      throw new Error(list.error || i18nService.t('localInferenceBackendListFailed'));
    }
    const compatible = list.backends.filter(
      backend =>
        backend.platform === window.electron.platform &&
        backend.arch === window.electron.arch &&
        backend.backend !== 'cpu',
    );
    setBackends(compatible);
    const preferred =
      compatible.find(backend => backend.versionBackend === list.selection?.versionBackend) ??
      compatible.find(backend => backend.versionBackend === list.recommended?.versionBackend) ??
      compatible[0];
    setSelectedKey(current =>
      compatible.some(backend => backend.versionBackend === current)
        ? current
        : (preferred?.versionBackend ?? ''),
    );
    setMetadataStatus(RuntimeMetadataStatus.Ready);
    return preferred;
  }, []);

  const startInstall = useCallback(
    async (preferredBackend?: LlamaCppBackendInfo) => {
      if (active) return;
      setError(undefined);
      try {
        const backend = preferredBackend ?? selectedBackend ?? (await loadMetadata());
        const result = backend
          ? await window.electron.llamacpp.installBackend(backend)
          : await window.electron.llamacpp.install();
        if (!result.success && !result.cancelled) {
          setError(
            translateRuntimeError(result.error) || i18nService.t('localInferenceRuntimeMissing'),
          );
        }
        await loadMetadata();
        if (result.success) {
          notify(
            backend
              ? i18nService
                  .t('localInferenceRuntimeVersionSwitched')
                  .replace('{version}', backend.versionBackend)
              : i18nService.t('localInferenceRuntimeReady'),
            LocalInferenceToastKind.Success,
          );
        }
      } catch (installError) {
        setError(
          installError instanceof Error
            ? translateRuntimeError(installError.message)
            : i18nService.t('localInferenceRuntimeMissing'),
        );
      }
    },
    [active, loadMetadata, notify, selectedBackend],
  );

  useEffect(() => {
    void loadMetadata().catch(metadataError => {
      setMetadataStatus(RuntimeMetadataStatus.Error);
      setError(metadataError instanceof Error ? metadataError.message : String(metadataError));
    });
    return window.electron.llamacpp.onStatusChanged(setStatus);
  }, [loadMetadata]);

  useEffect(() => {
    if (!error) return;
    notify(error, LocalInferenceToastKind.Error);
  }, [error, notify]);

  useEffect(() => {
    void window.electron.appInfo
      .usesBundledLlamaCppRuntime()
      .then(setUsesBundledRuntime)
      .catch(() => setUsesBundledRuntime(false));
  }, []);

  if (usesBundledRuntime) {
    return null;
  }

  const ready = isInstalled(status);
  const selectedInstalled = Boolean(selectedBackend?.installed);
  const selectedCurrent = Boolean(selectedBackend?.current);
  const metadataLoading = metadataStatus === RuntimeMetadataStatus.Loading;
  const downloading = active && isRuntimeDownloadProgress(progress);
  const downloadName = progress?.modelName || selectedBackend?.versionBackend || '';
  const downloadTotal =
    progress?.total && progress.total > 0 ? formatBytes(progress.total) : undefined;
  const downloadSpeed =
    progress?.speed && progress.speed > 0 ? formatBytes(progress.speed) : undefined;
  const downloadProgress =
    progress?.completed !== undefined && downloadTotal
      ? i18nService
          .t('localInferenceRuntimeDownloadProgress')
          .replace('{completed}', formatBytes(progress.completed))
          .replace('{total}', downloadTotal)
      : undefined;

  const serviceRunning = status?.status === 'running';
  const serviceProgramAvailable = ready || Boolean(status?.executablePath);
  const serviceStatusLabel = serviceRunning
    ? i18nService.t('localInferenceRuntimeServiceRunning')
    : serviceProgramAvailable
      ? i18nService.t('localInferenceRuntimeServiceNotRunning')
      : i18nService.t('localInferenceRuntimeServiceUnavailable');
  const serviceStatusDotClass = serviceRunning
    ? 'bg-success'
    : serviceProgramAvailable
      ? 'bg-muted-foreground/40'
      : 'bg-warning';

  const cancelInstall = async () => {
    const result = await window.electron.llamacpp.cancelRuntimeInstall();
    if (result.cancelled) {
      notify(i18nService.t('localInferenceRuntimeInstallCancelled'), LocalInferenceToastKind.Info);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        {!hideTitle ? (
          <span className="truncate text-sm font-medium text-foreground">
            {i18nService.t('localInferenceRuntimeCardTitle')}
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
            {metadataLoading ? (
              <Skeleton className="h-4 w-36" />
            ) : currentBackend ? (
              i18nService
                .t('localInferenceRuntimeReadyWithBackend')
                .replace('{backend}', currentBackend.versionBackend)
            ) : (
              i18nService.t('localInferenceRuntimeNoSelectedVersion')
            )}
          </span>
        )}
        <span
          className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
          role="status"
          aria-label={serviceStatusLabel}
        >
          {active ? (
            <Spinner className="size-3.5" aria-hidden="true" />
          ) : (
            <span
              aria-hidden="true"
              className={cn('size-1.5 shrink-0 rounded-full', serviceStatusDotClass)}
            />
          )}
          <span>{serviceStatusLabel}</span>
        </span>
      </div>

      {!hasCudaGpu ? (
        <p className="text-xs text-muted-foreground">
          {i18nService.t('localInferenceRuntimeCudaUnavailableHint')}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {downloading ? (
        <div className="flex flex-col gap-2 pt-1">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="min-w-0 truncate font-medium text-foreground">
              {i18nService.t('localInferenceRuntimeDownloading').replace('{name}', downloadName)}
            </span>
            {downloadTotal ? (
              <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                {i18nService
                  .t('localInferenceRuntimeDownloadTotal')
                  .replace('{size}', downloadTotal)}
              </span>
            ) : (
              <Skeleton className="h-4 w-20 shrink-0" />
            )}
          </div>
          <div className="flex items-center justify-between gap-3 font-mono text-xs tabular-nums text-muted-foreground">
            {downloadSpeed ? (
              <span>
                {i18nService
                  .t('localInferenceRuntimeDownloadSpeed')
                  .replace('{speed}', downloadSpeed)}
              </span>
            ) : (
              <Skeleton className="h-3 w-24" />
            )}
            {downloadProgress ? <span className="shrink-0">{downloadProgress}</span> : null}
          </div>
          <InstallProgressBar progress={progress ?? undefined} />
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        {!hideTitle ? (
          <div className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {metadataLoading ? (
              <Skeleton className="h-4 w-36" />
            ) : currentBackend ? (
              i18nService
                .t('localInferenceRuntimeReadyWithBackend')
                .replace('{backend}', currentBackend.versionBackend)
            ) : (
              i18nService.t('localInferenceRuntimeNoSelectedVersion')
            )}
          </div>
        ) : (
          <div />
        )}
        <div className="flex shrink-0 items-center gap-2">
          {active && cancellable ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void cancelInstall()}
            >
              <X data-icon="inline-start" className="size-4" strokeWidth={1.75} />
              {i18nService.t('cancel')}
            </Button>
          ) : active ? (
            <Button type="button" variant="secondary" size="sm" disabled>
              <Spinner data-icon="inline-start" className="size-3.5" />
              {i18nService.t('localInferenceStatus_installing')}
            </Button>
          ) : (
            <>
              {!selectedInstalled ? (
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  disabled={!hasCudaGpu || backends.length === 0 || metadataLoading}
                  onClick={() => void startInstall()}
                >
                  {error ? (
                    <RotateCcw data-icon="inline-start" className="size-4" strokeWidth={1.75} />
                  ) : (
                    <Download data-icon="inline-start" className="size-4" strokeWidth={1.75} />
                  )}
                  {error
                    ? i18nService.t('localInferenceRuntimeRetry')
                    : i18nService.t('localInferenceInstall')}
                </Button>
              ) : !selectedCurrent ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void startInstall()}
                >
                  <ArrowRightLeft data-icon="inline-start" className="size-4" strokeWidth={1.75} />
                  {i18nService.t('localInferenceRuntimeEnableVersion')}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </div>

      {backends.length > 0 ? (
        <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
          <CollapsibleTrigger
            render={
              <button
                type="button"
                className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronRight
                  className={cn(
                    'size-3.5 transition-transform duration-150 motion-reduce:transition-none',
                    advancedOpen && 'rotate-90',
                  )}
                  strokeWidth={1.75}
                />
                <span>{i18nService.t('localInferenceRuntimeAdvancedVersion')}</span>
              </button>
            }
          />
          <CollapsibleContent className="pt-2.5">
            <Select
              value={selectedKey}
              onValueChange={value => setSelectedKey(value ?? '')}
              disabled={active || metadataLoading || backends.length === 0}
            >
              <SelectTrigger className="w-full" aria-busy={metadataLoading}>
                {metadataLoading ? (
                  <Skeleton className="h-4 w-40" />
                ) : (
                  <SelectValue>
                    {value =>
                      value ? (
                        <>
                          <span>{value}</span>
                          {selectedBackend?.recommended ? (
                            <>
                              <span> · </span>
                              <span className="font-medium text-foreground">
                                {i18nService.t('localInferenceBackendRecommendedLabel')}
                              </span>
                            </>
                          ) : null}
                        </>
                      ) : (
                        i18nService.t('localInferenceBackendNone')
                      )
                    }
                  </SelectValue>
                )}
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false} side="bottom" sideOffset={4}>
                <SelectGroup>
                  {backends.map(backend => (
                    <SelectItem key={backend.versionBackend} value={backend.versionBackend}>
                      {backend.versionBackend}
                      {backend.recommended ? (
                        <>
                          <span> · </span>
                          <span className="font-medium text-foreground">
                            {i18nService.t('localInferenceBackendRecommendedLabel')}
                          </span>
                        </>
                      ) : null}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );
}
