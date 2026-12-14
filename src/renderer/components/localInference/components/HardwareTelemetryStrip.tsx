import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { cn } from '@shared/lib/utils';
import { Cpu, FolderOpen, SlidersHorizontal } from 'lucide-react';
import type {
  LlamaCppRunningModel,
  LlamaCppServerStatus,
  LlamaCppStatusSnapshot,
} from '../../../../shared/llamacpp';
import {
  formatMarketplaceHardwareSummaryParts,
  type MarketplaceHardwareProfile,
} from '../../../../shared/marketplace/scoring';
import { i18nService } from '../../../services/i18n';
import { formatBytes } from '../utils/progress';

const SEGMENT_TONES = ['bg-primary', 'bg-success', 'bg-warning'] as const;

type HardwareTelemetryStripProps = {
  status?: LlamaCppStatusSnapshot | null;
  hardwareSummary?: MarketplaceHardwareProfile;
  hardwareSummaryReady?: boolean;
  runningModels: LlamaCppRunningModel[];
  onOpenLibrarySettings?: () => void;
  onOpenMemorySettings?: () => void;
  onOpenRuntimeSettings?: () => void;
};

function getStatusDotClass(serverStatus?: LlamaCppServerStatus): string {
  switch (serverStatus) {
    case 'running':
      return 'bg-success';
    case 'starting':
    case 'installing':
      return 'bg-warning';
    case 'error':
      return 'bg-destructive';
    default:
      return 'bg-muted-foreground/40';
  }
}

function getStatusLabel(serverStatus?: LlamaCppServerStatus): string {
  const key = `localInferenceStatus_${serverStatus ?? 'unknown'}`;
  return i18nService.t(key);
}

function formatGiBFromMiB(mib: number): string {
  const gib = mib / 1024;
  return `${gib >= 10 ? gib.toFixed(0) : gib.toFixed(1)} GB`;
}

function formatExactGiBFromMiB(mib: number): string {
  return `${(mib / 1024).toFixed(1)} GB`;
}

function getRunningModelFootprintBytes(model: LlamaCppRunningModel): number {
  return model.size_vram && model.size_vram > 0 ? model.size_vram : (model.size ?? 0);
}

function getRunningModelShortName(model: LlamaCppRunningModel): string {
  const raw = model.name || model.model || '';
  return raw
    .replace(/\.gguf$/i, '')
    .replace(/[-_.\s]?gguf$/i, '')
    .trim();
}

function formatGpuPrimaryLabel(
  parts: ReturnType<typeof formatMarketplaceHardwareSummaryParts>,
): string {
  const gpuPrefix =
    parts.gpuCount >= 2
      ? parts.gpuNames.length === 1
        ? `${parts.gpuCount}× ${parts.gpuNames[0]}`
        : `${parts.gpuCount}× GPU`
      : parts.gpuNames[0] || `GPU ×${parts.gpuCount}`;
  return `${gpuPrefix} · ${parts.totalVramGiB} GB`;
}

export function HardwareTelemetryStrip({
  status,
  hardwareSummary,
  hardwareSummaryReady = false,
  runningModels,
  onOpenLibrarySettings,
  onOpenMemorySettings,
  onOpenRuntimeSettings,
}: HardwareTelemetryStripProps) {
  const parts = formatMarketplaceHardwareSummaryParts(hardwareSummary);
  const hasGpuVram = Boolean(
    hardwareSummary && hardwareSummary.gpuCount > 0 && hardwareSummary.totalVramMiB > 0,
  );
  const totalCapacityMiB = hasGpuVram
    ? (hardwareSummary?.totalVramMiB ?? 0)
    : (hardwareSummary?.systemMemoryMiB ?? 0);

  const loadedSegments = runningModels.map((model, index) => {
    const bytes = getRunningModelFootprintBytes(model);
    const mib = bytes / (1024 * 1024);
    const pct = totalCapacityMiB > 0 ? Math.min(100, (mib / totalCapacityMiB) * 100) : 0;
    return {
      key: model.id || model.name || String(index),
      name: getRunningModelShortName(model),
      bytes,
      mib,
      pct,
      toneClass: SEGMENT_TONES[index % SEGMENT_TONES.length],
    };
  });

  const totalLoadedMiB = loadedSegments.reduce((sum, seg) => sum + seg.mib, 0);
  const totalLoadedBytes = loadedSegments.reduce((sum, seg) => sum + seg.bytes, 0);
  const headroomMiB = Math.max(0, totalCapacityMiB - totalLoadedMiB);

  const hardwarePrimaryLabel = !hardwareSummaryReady
    ? i18nService.t('marketplaceHardwareDetecting')
    : hasGpuVram
      ? formatGpuPrimaryLabel(parts)
      : i18nService.t('localInferenceCudaGpuRequired');

  const gpuMemoryPoolSuffix = hasGpuVram
    ? parts.systemMemoryGiB !== null
      ? `${i18nService.t('localInferenceTelemetryVramUnit')} · ${parts.systemMemoryGiB} GB ${i18nService.t('localInferenceTelemetryRamUnit')}`
      : i18nService.t('localInferenceTelemetryVramUnit')
    : null;

  const gpuLabelNode = (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
      <Cpu
        className="size-4 shrink-0 text-muted-foreground"
        strokeWidth={1.75}
        aria-hidden="true"
      />
      <span className="truncate font-mono tabular-nums">{hardwarePrimaryLabel}</span>
      {gpuMemoryPoolSuffix ? (
        <span
          className="shrink-0 font-mono text-xs font-normal tabular-nums text-muted-foreground"
          data-local-inference-memory-pool="true"
        >
          {gpuMemoryPoolSuffix}
        </span>
      ) : null}
    </span>
  );

  return (
    <section
      aria-label={i18nService.t('localInferenceService')}
      data-local-inference-telemetry-strip="true"
      className="flex flex-col gap-2.5 rounded-xl border border-border bg-surface px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
            <span
              aria-hidden="true"
              className={cn('size-1.5 shrink-0 rounded-full', getStatusDotClass(status?.status))}
            />
            <span>{getStatusLabel(status?.status)}</span>
          </span>
          <span aria-hidden="true" className="text-border">
            |
          </span>
          {hasGpuVram && parts.gpus.length > 0 ? (
            <Tooltip>
              <TooltipTrigger render={gpuLabelNode} />
              <TooltipContent side="bottom" align="start">
                <div className="flex flex-col gap-1 font-mono text-xs tabular-nums">
                  {parts.gpus.map(gpu => (
                    <div key={gpu.index} className="flex items-center justify-between gap-3">
                      <span>
                        GPU {gpu.index} · {gpu.name}
                      </span>
                      <span className="text-muted-foreground">
                        {formatExactGiBFromMiB(gpu.freeVramMiB)}{' '}
                        {i18nService.t('marketplaceHardwarePerGpuFree')} /{' '}
                        {formatGiBFromMiB(gpu.totalVramMiB)}
                      </span>
                    </div>
                  ))}
                  {parts.systemMemoryGiB !== null ? (
                    <div className="flex items-center justify-between gap-3 border-t border-border pt-1 text-muted-foreground">
                      <span>{i18nService.t('localInferenceTelemetrySystemMemory')}</span>
                      <span>
                        {parts.systemMemoryGiB} GB {i18nService.t('localInferenceTelemetryRamUnit')}
                      </span>
                    </div>
                  ) : null}
                </div>
              </TooltipContent>
            </Tooltip>
          ) : (
            gpuLabelNode
          )}
          {!hasGpuVram && parts.systemMemoryGiB !== null ? (
            <Badge variant="outline" className="font-mono text-xs font-normal tabular-nums">
              {i18nService.t('localInferenceTelemetryRamUnit')} {parts.systemMemoryGiB} GB
            </Badge>
          ) : null}
          {status?.runtimeBackend ? (
            <Badge variant="secondary" className="font-mono text-xs font-normal">
              {status.runtimeBackend}
            </Badge>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onOpenLibrarySettings ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="gap-1.5"
              onClick={onOpenLibrarySettings}
            >
              <FolderOpen className="size-4" strokeWidth={1.75} aria-hidden="true" />
              <span>{i18nService.t('localInferenceLibraryMenuItem')}</span>
            </Button>
          ) : null}
          {onOpenMemorySettings ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="gap-1.5"
              onClick={onOpenMemorySettings}
            >
              <SlidersHorizontal className="size-4" strokeWidth={1.75} aria-hidden="true" />
              <span>{i18nService.t('localInferenceMemoryMenuItem')}</span>
            </Button>
          ) : null}
          {!onOpenMemorySettings && onOpenRuntimeSettings ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="gap-1.5"
              onClick={onOpenRuntimeSettings}
            >
              <SlidersHorizontal className="size-4" strokeWidth={1.75} aria-hidden="true" />
              <span>{i18nService.t('localInferenceRuntimeSettings')}</span>
            </Button>
          ) : null}
        </div>
      </div>

      <div
        role="img"
        aria-label={i18nService.t('localInferenceInspectorEstimatedMemory')}
        className="flex h-1 w-full overflow-hidden rounded-full bg-sidebar-accent gap-0.5"
      >
        {loadedSegments.map(segment => (
          <div
            key={segment.key}
            className={cn('h-full transition-[width] duration-150 ease-out', segment.toneClass)}
            style={{ width: `${Math.max(segment.pct, segment.bytes > 0 ? 2 : 0).toFixed(1)}%` }}
          />
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {loadedSegments.length > 0 ? (
            loadedSegments.map(segment => (
              <span key={segment.key} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={cn('h-1 w-2 shrink-0 rounded-full', segment.toneClass)}
                />
                <span className="max-w-44 truncate text-foreground">{segment.name}</span>
                {segment.bytes > 0 ? (
                  <span className="font-mono tabular-nums">{formatBytes(segment.bytes)}</span>
                ) : null}
              </span>
            ))
          ) : parts.gpus.length >= 2 ? (
            parts.gpus.map(gpu => (
              <span key={gpu.index} className="font-mono tabular-nums">
                GPU {gpu.index}: {formatExactGiBFromMiB(gpu.freeVramMiB)} /{' '}
                {formatGiBFromMiB(gpu.totalVramMiB)}
              </span>
            ))
          ) : (
            <span>{i18nService.t('localInferenceStatus_stopped')}</span>
          )}
        </div>

        <div className="flex items-center gap-3 font-mono tabular-nums">
          <span>
            {totalLoadedBytes > 0 ? formatBytes(totalLoadedBytes) : '0 GB'}
            {totalCapacityMiB > 0 ? ` / ${formatGiBFromMiB(totalCapacityMiB)}` : ''}
          </span>
          {totalCapacityMiB > 0 ? (
            <span className="text-foreground">{formatGiBFromMiB(headroomMiB)}</span>
          ) : null}
        </div>
      </div>
    </section>
  );
}
