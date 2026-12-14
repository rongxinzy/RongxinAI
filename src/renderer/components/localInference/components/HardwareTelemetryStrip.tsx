import { Button } from '@shared/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { cn } from '@shared/lib/utils';
import { Cpu, Download } from 'lucide-react';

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

const SEGMENT_TONES = ['bg-foreground', 'bg-foreground/55', 'bg-foreground/30'] as const;
const MIN_RAM_SPILL_MIB = 102; // 0.1 GiB threshold avoids noise from rounding.

type HardwareTelemetryStripProps = {
  status?: LlamaCppStatusSnapshot | null;
  hardwareSummary?: MarketplaceHardwareProfile;
  hardwareSummaryReady?: boolean;
  runningModels: LlamaCppRunningModel[];
  hideRuntimeCta?: boolean;
  onOpenRuntimeSettings?: () => void;
};

function getStatusDotClass(serverStatus?: LlamaCppServerStatus, hasRunning = false): string {
  switch (serverStatus) {
    case 'running':
      return hasRunning ? 'bg-success' : 'bg-muted-foreground/40';
    case 'starting':
    case 'installing':
      return 'bg-warning';
    case 'error':
      return 'bg-destructive';
    default:
      return 'bg-muted-foreground/40';
  }
}

function getStatusLabel(serverStatus?: LlamaCppServerStatus, hasRunning = false): string {
  if (serverStatus === 'running' && !hasRunning) {
    return i18nService.t('localInferenceStatus_installed');
  }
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

function getRunningModelVramBytes(model: LlamaCppRunningModel): number {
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
  hideRuntimeCta = false,
  onOpenRuntimeSettings,
}: HardwareTelemetryStripProps) {
  const parts = formatMarketplaceHardwareSummaryParts(hardwareSummary);
  const hasGpuVram = Boolean(
    hardwareSummary && hardwareSummary.gpuCount > 0 && hardwareSummary.totalVramMiB > 0,
  );
  const totalCapacityMiB = hasGpuVram
    ? (hardwareSummary?.totalVramMiB ?? 0)
    : (hardwareSummary?.systemMemoryMiB ?? 0);

  const rawSegments = runningModels.map((model, index) => {
    const vramBytes = getRunningModelVramBytes(model);
    const totalBytes = model.size && model.size > vramBytes ? model.size : vramBytes;
    const mib = vramBytes / (1024 * 1024);
    const rawRatio = totalCapacityMiB > 0 ? mib / totalCapacityMiB : 0;
    return {
      key: model.id || model.name || String(index),
      name: getRunningModelShortName(model),
      bytes: vramBytes,
      totalBytes,
      mib,
      rawRatio,
      toneClass: SEGMENT_TONES[index % SEGMENT_TONES.length],
    };
  });

  const totalLoadedMiB = rawSegments.reduce((sum, seg) => sum + seg.mib, 0);
  const cappedVramMiB =
    totalCapacityMiB > 0 ? Math.min(totalLoadedMiB, totalCapacityMiB) : totalLoadedMiB;
  const cappedVramBytes = cappedVramMiB * 1024 * 1024;
  const headroomMiB = Math.max(0, totalCapacityMiB - totalLoadedMiB);

  // Hybrid MoE spill: either VRAM demand exceeds total VRAM or model total footprint exceeds VRAM allocation.
  const overflowVramMiB = hasGpuVram ? Math.max(0, totalLoadedMiB - totalCapacityMiB) : 0;
  const explicitRamSpillMiB = hasGpuVram
    ? rawSegments.reduce(
        (sum, seg) => sum + Math.max(0, seg.totalBytes - seg.bytes) / (1024 * 1024),
        0,
      )
    : 0;
  const ramSpillMiB = Math.max(overflowVramMiB, explicitRamSpillMiB);
  const hasRamSpill = hasGpuVram && ramSpillMiB >= MIN_RAM_SPILL_MIB;

  // Normalize segment ratios cleanly to <= 1.0 and compute GPU-only transform positions.
  const totalRawRatio = rawSegments.reduce((sum, seg) => sum + seg.rawRatio, 0);
  const ratioScale = totalRawRatio > 1 ? 1 / totalRawRatio : 1;
  let runningOffset = 0;
  const barSegments = rawSegments.map(segment => {
    const normalizedFraction =
      segment.bytes > 0 ? Math.max(0.02, Math.min(1, segment.rawRatio * ratioScale)) : 0;
    const clampedFraction = Math.max(0, Math.min(normalizedFraction, 1 - runningOffset));
    const offsetPct = runningOffset * 100;
    runningOffset += clampedFraction;
    return {
      ...segment,
      offsetPct,
      fraction: clampedFraction,
    };
  });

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

  const hasRunning = runningModels.length > 0;
  const showInstallEngineCta =
    !hideRuntimeCta && status?.status === 'not-installed' && Boolean(onOpenRuntimeSettings);

  const gpuInfoContent = (
    <>
      <Cpu
        className="size-4 shrink-0 text-muted-foreground"
        strokeWidth={1.75}
        aria-hidden="true"
      />
      <span className={cn('truncate', hasGpuVram && 'font-mono tabular-nums')}>
        {hardwarePrimaryLabel}
      </span>
      {gpuMemoryPoolSuffix ? (
        <span
          className="shrink-0 font-mono text-xs font-normal tabular-nums text-muted-foreground"
          data-local-inference-memory-pool="true"
        >
          {gpuMemoryPoolSuffix}
        </span>
      ) : null}
    </>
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
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                getStatusDotClass(status?.status, hasRunning),
              )}
            />
            <span>{getStatusLabel(status?.status, hasRunning)}</span>
          </span>
          <span aria-hidden="true" className="text-border">
            |
          </span>
          {hasGpuVram && parts.gpus.length > 0 ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={i18nService.t('localInferenceHardwareDetails')}
                    className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-left text-sm font-medium text-foreground transition-colors duration-150 hover:text-foreground/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {gpuInfoContent}
                  </button>
                }
              />
              <TooltipContent side="bottom" align="start">
                <div className="flex flex-col gap-1 font-mono text-xs tabular-nums">
                  {parts.gpus.map(gpu => (
                    <div key={gpu.index} className="flex items-center justify-between gap-4">
                      <span>
                        GPU {gpu.index} · {gpu.name}
                      </span>
                      <span className="text-current/70">
                        {formatExactGiBFromMiB(gpu.freeVramMiB)}{' '}
                        {i18nService.t('marketplaceHardwarePerGpuFree')} /{' '}
                        {formatGiBFromMiB(gpu.totalVramMiB)}
                      </span>
                    </div>
                  ))}
                  {parts.systemMemoryGiB !== null ? (
                    <div className="flex items-center justify-between gap-4 border-t border-current/15 pt-1 text-current/70">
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
            <span className="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
              {gpuInfoContent}
            </span>
          )}
          {!hasGpuVram && parts.systemMemoryGiB !== null ? (
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {parts.systemMemoryGiB} GB {i18nService.t('localInferenceTelemetryRamUnit')}
            </span>
          ) : null}
        </div>

        {showInstallEngineCta ? (
          <Button type="button" variant="default" size="sm" onClick={onOpenRuntimeSettings}>
            <Download data-icon="inline-start" className="size-4" strokeWidth={1.75} />
            {i18nService.t('localInferenceInstallEngine')}
          </Button>
        ) : (
          <div className="flex shrink-0 flex-wrap items-center gap-2 font-mono text-xs tabular-nums text-muted-foreground">
            <span>
              {cappedVramBytes > 0 ? formatBytes(cappedVramBytes) : '0 GB'}
              {totalCapacityMiB > 0 ? ` / ${formatGiBFromMiB(totalCapacityMiB)}` : ''}
            </span>
            {hasRamSpill ? (
              <span data-local-inference-ram-spill="true" className="text-foreground">
                {i18nService
                  .t('localInferenceTelemetryRamSpill')
                  .replace('{size}', formatGiBFromMiB(ramSpillMiB))}
              </span>
            ) : totalCapacityMiB > 0 ? (
              <span className="text-foreground">
                ·{' '}
                {i18nService
                  .t('localInferenceTelemetryFree')
                  .replace('{size}', formatGiBFromMiB(headroomMiB))}
              </span>
            ) : null}
          </div>
        )}
      </div>

      <div
        role="img"
        aria-label={i18nService.t('localInferenceInspectorEstimatedVram')}
        className="relative h-1 w-full overflow-hidden rounded-full bg-sidebar-accent"
      >
        {barSegments.map(segment => (
          <div
            key={segment.key}
            data-local-inference-vram-segment="true"
            className={cn(
              'absolute inset-0 origin-left transition-transform duration-150 ease-out motion-reduce:transition-none',
              segment.toneClass,
            )}
            style={{
              transform: `translateX(${segment.offsetPct.toFixed(2)}%) scaleX(${segment.fraction.toFixed(4)})`,
            }}
          />
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {barSegments.length > 0 ? (
            barSegments.map(segment => (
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
            <span>{i18nService.t('localInferenceTelemetryIdle')}</span>
          )}
        </div>
      </div>
    </section>
  );
}
