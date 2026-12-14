import { Button } from '@shared/components/ui/button';
import { Progress } from '@shared/components/ui/progress';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@shared/components/ui/sheet';
import { cn } from '@shared/lib/utils';
import {
  BadgeCheck,
  Check,
  CheckCircle2,
  Circle,
  Download,
  MessageSquare,
  Play,
  RotateCcw,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';

import type { LlamaCppInstallProgress } from '../../../../shared/llamacpp';
import type { MarketplaceModel } from '../../../../shared/marketplace';
import { i18nService } from '../../../services/i18n';
import {
  getMarketplaceDisplayName,
  groupMarketplaceVariants,
  MARKETPLACE_GGUF_FORMAT,
} from '../utils/marketplace';
import {
  formatBytes,
  formatPullProgress,
  isPullInProgress,
  progressBarPercent,
} from '../utils/progress';

const MarketplaceDownloadProgressPhase = {
  Cancelled: 'cancelled',
  Detecting: 'detecting',
  Done: 'done',
  Failed: 'failed',
} as const;

const MarketplaceDownloadStageStatus = {
  Active: 'active',
  Complete: 'complete',
  Failed: 'failed',
  Pending: 'pending',
} as const;

type MarketplaceDownloadStageStatus =
  (typeof MarketplaceDownloadStageStatus)[keyof typeof MarketplaceDownloadStageStatus];

export interface MarketplaceDownloadSidebarProps {
  visible?: boolean;
  open?: boolean;
  model: MarketplaceModel | null;
  progress?: LlamaCppInstallProgress;
  pullProgress?: LlamaCppInstallProgress;
  onClose?: () => void;
  onOpenChange?: (open: boolean) => void;
  onCancel: (modelId: string) => void;
  onRetry?: () => void;
  onLoadModel?: (model: MarketplaceModel) => void;
  onLoadAndChat?: (modelName: string) => void;
}

export function MarketplaceDownloadSidebar({
  visible,
  open,
  model,
  progress,
  pullProgress,
  onClose,
  onOpenChange,
  onCancel,
  onRetry,
  onLoadModel,
  onLoadAndChat,
}: MarketplaceDownloadSidebarProps) {
  const isOpen = Boolean((open ?? visible ?? false) && model !== null);
  const resolvedProgress = progress ?? pullProgress;

  const handleOpenChange = (nextOpen: boolean) => {
    onOpenChange?.(nextOpen);
    if (!nextOpen) onClose?.();
  };

  return (
    <Sheet open={isOpen} onOpenChange={handleOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        data-marketplace-download-sidebar="true"
        className="w-full p-0 sm:max-w-lg data-[side=right]:sm:max-w-lg"
      >
        {model ? (
          <MarketplaceDownloadSidebarContent
            model={model}
            progress={resolvedProgress}
            onClose={() => handleOpenChange(false)}
            onCancel={onCancel}
            onRetry={onRetry}
            onLoadModel={onLoadModel}
            onLoadAndChat={onLoadAndChat}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function MarketplaceDownloadSidebarContent({
  model,
  progress,
  onClose,
  onCancel,
  onRetry,
  onLoadModel,
  onLoadAndChat,
}: {
  model: MarketplaceModel;
  progress?: LlamaCppInstallProgress;
  onClose: () => void;
  onCancel: (modelId: string) => void;
  onRetry?: () => void;
  onLoadModel?: (model: MarketplaceModel) => void;
  onLoadAndChat?: (modelName: string) => void;
}) {
  const displayName = getMarketplaceDisplayName(model.repoId);
  const variants = groupMarketplaceVariants(model.files);
  const selectedVariant =
    variants.find(variant => variant.files.some(file => file.path === model.filePath)) ??
    variants[0];
  const phase = progress?.phase;
  const hasFailed =
    phase === MarketplaceDownloadProgressPhase.Failed ||
    phase === MarketplaceDownloadProgressPhase.Cancelled;
  const isComplete = phase === MarketplaceDownloadProgressPhase.Done;
  const isVerifying = phase === MarketplaceDownloadProgressPhase.Detecting;

  const downloadStatus =
    isComplete || isVerifying
      ? MarketplaceDownloadStageStatus.Complete
      : hasFailed
        ? MarketplaceDownloadStageStatus.Failed
        : MarketplaceDownloadStageStatus.Active;
  const verificationStatus = isComplete
    ? MarketplaceDownloadStageStatus.Complete
    : hasFailed
      ? MarketplaceDownloadStageStatus.Pending
      : isVerifying
        ? MarketplaceDownloadStageStatus.Active
        : MarketplaceDownloadStageStatus.Pending;
  const readyStatus = isComplete
    ? MarketplaceDownloadStageStatus.Complete
    : MarketplaceDownloadStageStatus.Pending;

  const isCancellable = isPullInProgress(progress);
  const sizeLabel = selectedVariant?.totalSizeBytes
    ? formatBytes(selectedVariant.totalSizeBytes)
    : model.sizes[0]?.trim();
  const metadataLine = [MARKETPLACE_GGUF_FORMAT, selectedVariant?.quantization, sizeLabel]
    .filter((value): value is string => Boolean(value))
    .join(' · ');
  const resolvedModelName = progress?.modelName || model.name || displayName || model.repoId;
  const downloadDetail = progress
    ? formatPullProgress(progress)
    : i18nService.t('marketplaceInstallPulling');

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <SheetHeader className="flex flex-row items-start justify-between gap-3 border-b border-border px-6 py-4">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <SheetTitle className="truncate text-base font-semibold leading-6 text-foreground">
              {displayName}
            </SheetTitle>
            {model.metadataStatus === 'verified' ? (
              <BadgeCheck
                className="size-4 shrink-0 text-muted-foreground"
                strokeWidth={1.75}
                aria-label={i18nService.t('marketplaceDownloadVerified')}
              />
            ) : null}
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{model.repoId}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={i18nService.t('close')}
          onClick={onClose}
        >
          <X />
        </Button>
      </SheetHeader>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        {metadataLine ? (
          <p className="font-mono text-xs tabular-nums text-muted-foreground">{metadataLine}</p>
        ) : null}

        <div
          className="mt-6 flex flex-col"
          aria-label={i18nService.t('marketplaceDownloadPipeline')}
        >
          <MarketplaceDownloadStage
            status={downloadStatus}
            icon={Download}
            title={i18nService.t('marketplaceDownloadStageDownload')}
            detail={downloadDetail}
            progress={hasFailed ? undefined : progressBarPercent(progress)}
            showConnector
          />
          <MarketplaceDownloadStage
            status={verificationStatus}
            icon={ShieldCheck}
            title={i18nService.t('marketplaceDownloadStageVerification')}
            detail={getVerificationDetail(verificationStatus)}
            showConnector
          />
          <MarketplaceDownloadStage
            status={readyStatus}
            icon={Check}
            title={i18nService.t('marketplaceDownloadStageReady')}
            detail={getReadyDetail(readyStatus)}
          />
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
          {isCancellable ? (
            <Button type="button" variant="secondary" onClick={() => onCancel(model.repoId)}>
              <X data-icon="inline-start" className="size-4" strokeWidth={1.75} />
              {i18nService.t('marketplaceCancelInstall')}
            </Button>
          ) : hasFailed && onRetry ? (
            <Button type="button" variant="default" onClick={onRetry}>
              <RotateCcw data-icon="inline-start" className="size-4" strokeWidth={1.75} />
              {i18nService.t('marketplaceDownloadRetry')}
            </Button>
          ) : isComplete && onLoadAndChat ? (
            <>
              {onLoadModel ? (
                <Button type="button" variant="secondary" onClick={() => onLoadModel(model)}>
                  <Play data-icon="inline-start" className="size-4" strokeWidth={1.75} />
                  {i18nService.t('marketplaceDownloadLoadModel')}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="default"
                onClick={() => onLoadAndChat(resolvedModelName)}
              >
                <MessageSquare data-icon="inline-start" className="size-4" strokeWidth={1.75} />
                {i18nService.t('marketplaceDownloadLoadAndChat')}
              </Button>
            </>
          ) : isComplete && onLoadModel ? (
            <Button type="button" variant="default" onClick={() => onLoadModel(model)}>
              <Play data-icon="inline-start" className="size-4" strokeWidth={1.75} />
              {i18nService.t('marketplaceDownloadLoadModel')}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function MarketplaceDownloadStage({
  status,
  icon: ActiveIcon,
  title,
  detail,
  progress,
  showConnector = false,
}: {
  status: MarketplaceDownloadStageStatus;
  icon: typeof Download;
  title: string;
  detail: string;
  progress?: number;
  showConnector?: boolean;
}) {
  const isFailed = status === MarketplaceDownloadStageStatus.Failed;
  const isComplete = status === MarketplaceDownloadStageStatus.Complete;
  const isPending = status === MarketplaceDownloadStageStatus.Pending;

  const StatusIcon = isComplete
    ? CheckCircle2
    : isFailed
      ? XCircle
      : isPending
        ? Circle
        : ActiveIcon;
  const iconToneClass = isComplete
    ? 'text-success'
    : isFailed
      ? 'text-destructive'
      : isPending
        ? 'text-muted-foreground/50'
        : 'text-foreground';

  return (
    <div className="relative flex gap-3 pb-6 last:pb-0">
      <div className="relative flex w-4 shrink-0 flex-col items-center pt-0.5">
        <StatusIcon
          className={cn('size-4 shrink-0', iconToneClass)}
          strokeWidth={1.75}
          aria-hidden="true"
        />
        {showConnector ? (
          <span aria-hidden="true" className="mt-1.5 w-px flex-1 bg-border" />
        ) : null}
      </div>
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            'text-sm font-medium',
            isPending ? 'text-muted-foreground' : 'text-foreground',
          )}
        >
          {title}
        </div>
        <div
          className={cn(
            'mt-0.5 break-words text-xs',
            isFailed ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {detail}
        </div>
        {progress !== undefined ? <Progress className="mt-2.5" value={progress} /> : null}
      </div>
    </div>
  );
}

function getVerificationDetail(status: MarketplaceDownloadStageStatus): string {
  if (status === MarketplaceDownloadStageStatus.Active)
    return i18nService.t('localInferenceInstallVerifying');
  if (status === MarketplaceDownloadStageStatus.Complete)
    return i18nService.t('marketplaceDownloadCompleted');
  if (status === MarketplaceDownloadStageStatus.Failed)
    return i18nService.t('marketplaceInstallFailed');
  return i18nService.t('marketplaceDownloadQueued');
}

function getReadyDetail(status: MarketplaceDownloadStageStatus): string {
  if (status === MarketplaceDownloadStageStatus.Complete)
    return i18nService.t('marketplaceInstalled');
  if (status === MarketplaceDownloadStageStatus.Failed)
    return i18nService.t('marketplaceInstallFailed');
  return i18nService.t('marketplaceDownloadWaiting');
}
