import { Button } from '@shared/components/ui/button';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@shared/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { cn } from '@shared/lib/utils';
import {
  AlertTriangle,
  BadgeCheck,
  Ban,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  Download,
  Gauge,
  Layers,
  ThumbsUp,
} from 'lucide-react';
import type { MarketplaceModel } from '../../../../shared/marketplace';
import {
  computeSafeHybridSystemRamMiB,
  type MarketplaceHardwareProfile,
} from '../../../../shared/marketplace/scoring';
import { i18nService } from '../../../services/i18n';
import {
  capabilityLabel,
  getMarketplaceCapabilityTags,
  getMarketplaceDisplayName,
  getMarketplacePublisher,
  getMarketplaceRecommendedQuantization,
  marketplaceFitLabel,
  MARKETPLACE_GGUF_FORMAT,
  type MarketplaceVariant,
} from '../utils/marketplace';
import { formatBytes } from '../utils/progress';
import { MarketplaceCardLayout } from './MarketplaceCardLayout';
import { MarketplaceModelDetails, type MarketplaceDetailRow } from './MarketplaceModelDetails';
import { MarketplaceModelIcon } from './MarketplaceModelIcon';

interface MarketplaceModelCardViewProps {
  model: MarketplaceModel;
  details: MarketplaceDetailRow[];
  variants: MarketplaceVariant[];
  selectedVariant?: MarketplaceVariant;
  recommendedVariantId?: string;
  hardwareSummary?: MarketplaceHardwareProfile;
  isInstalled?: boolean;
  onSelectVariant: (id: string) => void;
  loading: boolean;
  isDownloadActive: boolean;
  onOpenDownload: () => void;
  onOpenRuntimeSettings?: () => void;
  onInstall: () => void;
  onOpenModel: () => void;
}

const fitPresentation = {
  excellent: { icon: CheckCircle2, tone: 'text-success', bar: 'bg-success', fallbackPct: 35 },
  good: {
    icon: ThumbsUp,
    tone: 'text-muted-foreground',
    bar: 'bg-foreground/55',
    fallbackPct: 62,
  },
  limited: { icon: Gauge, tone: 'text-warning', bar: 'bg-warning', fallbackPct: 84 },
  unsupported: { icon: Ban, tone: 'text-destructive', bar: 'bg-destructive', fallbackPct: 100 },
  unknown: {
    icon: CircleHelp,
    tone: 'text-muted-foreground',
    bar: 'bg-muted-foreground/40',
    fallbackPct: 20,
  },
} satisfies Record<
  NonNullable<MarketplaceModel['fit']>['status'],
  { icon: typeof CheckCircle2; tone: string; bar: string; fallbackPct: number }
>;

function variantTriggerLabel(variant: MarketplaceVariant, isRecommended: boolean): string {
  const quant = variant.quantization ?? MARKETPLACE_GGUF_FORMAT;
  return isRecommended ? `${quant} · ${i18nService.t('marketplaceQuantRecommended')}` : quant;
}

function variantOptionLabel(variant: MarketplaceVariant, isRecommended: boolean): string {
  const parts = [
    variant.quantization ?? MARKETPLACE_GGUF_FORMAT,
    isRecommended ? i18nService.t('marketplaceQuantRecommended') : null,
    variant.totalSizeBytes > 0 ? formatBytes(variant.totalSizeBytes) : null,
    variant.isSplit ? `${variant.files.length}${i18nService.t('marketplaceVariantParts')}` : null,
  ].filter(Boolean);
  return parts.join(' · ');
}

function getDeviceCapacityMiB(hardwareSummary?: MarketplaceHardwareProfile): number {
  if (!hardwareSummary) return 0;
  if (hardwareSummary.gpuCount > 0 && hardwareSummary.totalVramMiB > 0) {
    return hardwareSummary.totalVramMiB;
  }
  return hardwareSummary.systemMemoryMiB;
}

function formatMiBAsGiB(mib: number): string {
  return `${(mib / 1024).toFixed(1)} GB`;
}

/** Stateless editorial spec-index row: selection and download orchestration stay in the controller. */
export function MarketplaceModelCardView({
  model,
  details,
  variants,
  selectedVariant,
  recommendedVariantId,
  hardwareSummary,
  isInstalled = false,
  onSelectVariant,
  loading,
  isDownloadActive,
  onOpenDownload,
  onOpenRuntimeSettings,
  onInstall,
  onOpenModel,
}: MarketplaceModelCardViewProps) {
  const displayName = getMarketplaceDisplayName(model.repoId);
  const publisher = getMarketplacePublisher(model.repoId);
  const capabilities = getMarketplaceCapabilityTags(model);
  const fitStatus = model.fit?.status ?? 'unknown';
  const { icon: FitIcon, tone, bar, fallbackPct } = fitPresentation[fitStatus];

  const isHybridRamOffload = Boolean(model.fit?.hybridRamOffload);
  const isGpuBlocked = Boolean(model.fit?.gpuRequired);
  const estimatedRamMiB = model.fit?.estimatedRamMiB;
  const estimatedMemoryMiB =
    model.fit?.estimatedVramMiB ??
    model.fit?.estimatedSystemMemoryMiB ??
    (selectedVariant?.totalSizeBytes ? selectedVariant.totalSizeBytes / (1024 * 1024) : undefined);
  const deviceCapacityMiB = getDeviceCapacityMiB(hardwareSummary);
  const hybridPoolCapacityMiB =
    isHybridRamOffload && hardwareSummary
      ? deviceCapacityMiB + computeSafeHybridSystemRamMiB(hardwareSummary.systemMemoryMiB)
      : deviceCapacityMiB;
  const totalEstimatedMiB =
    isHybridRamOffload && estimatedMemoryMiB && estimatedRamMiB
      ? estimatedMemoryMiB + estimatedRamMiB
      : estimatedMemoryMiB;
  const fitBarPercent =
    hybridPoolCapacityMiB > 0 && totalEstimatedMiB && totalEstimatedMiB > 0
      ? Math.min(100, Math.max(6, Math.round((totalEstimatedMiB / hybridPoolCapacityMiB) * 100)))
      : fallbackPct;
  const fitBarScale = Number((fitBarPercent / 100).toFixed(3));

  const parameterLabel =
    model.sizes[0]?.trim() ||
    (model.parameterCount && model.parameterCount > 0 ? `${model.parameterCount}B` : null);
  const fileSizeLabel = selectedVariant?.totalSizeBytes
    ? formatBytes(selectedVariant.totalSizeBytes)
    : null;
  const fallbackQuant =
    selectedVariant?.quantization ||
    getMarketplaceRecommendedQuantization(model.recommendedTag) ||
    MARKETPLACE_GGUF_FORMAT;

  const secondaryLine =
    [publisher, ...capabilities.map(capabilityLabel)].filter(Boolean).join(' · ') ||
    model.description;
  const isVariantRecommended = (variant: MarketplaceVariant) =>
    recommendedVariantId ? variant.id === recommendedVariantId : variant.isRecommended;
  const runtimeUpgradeTitle = model.fit?.requiredLlamaCppBuild
    ? i18nService
        .t('marketplaceRuntimeUpgradeRequired')
        .replace('{build}', String(model.fit.requiredLlamaCppBuild))
    : undefined;

  const installButton = (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      disabled={loading || isGpuBlocked}
      onClick={onInstall}
    >
      <Download data-icon="inline-start" className="size-4" strokeWidth={1.75} />
      {i18nService.t('marketplaceInstall')}
    </Button>
  );

  return (
    <MarketplaceCardLayout>
      <div role="cell" className="flex min-w-0 items-center gap-2.5">
        <span
          aria-hidden="true"
          className="flex size-7 shrink-0 items-center justify-center rounded-md bg-accent text-foreground"
        >
          <MarketplaceModelIcon name={displayName} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            {model.detailUrl ? (
              <a
                href={model.detailUrl}
                target="_blank"
                rel="noreferrer"
                title={displayName}
                className="min-w-0 truncate text-sm font-medium text-foreground hover:underline"
                onClick={event => {
                  event.preventDefault();
                  onOpenModel();
                }}
              >
                {displayName}
              </a>
            ) : (
              <span
                className="min-w-0 truncate text-sm font-medium text-foreground"
                title={displayName}
              >
                {displayName}
              </span>
            )}
            {model.metadataStatus === 'verified' ? (
              <BadgeCheck
                className="size-3.5 shrink-0 text-muted-foreground"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            ) : null}
          </div>
          {secondaryLine ? (
            <p className="mt-0.5 truncate text-xs text-muted-foreground" title={secondaryLine}>
              {secondaryLine}
            </p>
          ) : null}
          {model.fit?.requiresRuntimeUpgrade && model.fit?.requiredLlamaCppBuild ? (
            <button
              type="button"
              data-marketplace-runtime-warning="true"
              title={runtimeUpgradeTitle}
              aria-label={runtimeUpgradeTitle}
              onClick={() => onOpenRuntimeSettings?.()}
              disabled={!onOpenRuntimeSettings}
              className="mt-0.5 inline-flex max-w-full cursor-pointer items-center gap-1 text-xs font-medium text-warning transition-opacity duration-150 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-default disabled:hover:opacity-100"
            >
              <AlertTriangle className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span className="truncate">{i18nService.t('marketplaceRuntimeUpgradeAction')}</span>
              <ChevronRight className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      <div role="cell" className="min-w-0">
        {variants.length > 1 ? (
          <Select
            value={selectedVariant?.id ?? ''}
            onValueChange={value => {
              if (value) onSelectVariant(value);
            }}
          >
            <SelectTrigger
              size="sm"
              aria-label={i18nService.t('marketplaceSelectQuantization')}
              className="w-full min-w-0 font-mono text-xs tabular-nums"
            >
              <SelectValue className="min-w-0 truncate">
                {selectedVariant
                  ? variantTriggerLabel(selectedVariant, isVariantRecommended(selectedVariant))
                  : fallbackQuant}
              </SelectValue>
            </SelectTrigger>
            <SelectContent side="bottom" sideOffset={4} alignItemWithTrigger={false}>
              <SelectGroup>
                {variants.map(variant => (
                  <SelectItem
                    key={variant.id}
                    value={variant.id}
                    className="font-mono text-xs tabular-nums"
                  >
                    {variantOptionLabel(variant, isVariantRecommended(variant))}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        ) : (
          <span className="block truncate font-mono text-xs tabular-nums text-foreground">
            {fallbackQuant}
          </span>
        )}
      </div>

      <div role="cell" className="flex min-w-0 flex-col gap-1">
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className={cn('inline-flex min-w-0 items-center gap-1', tone)}>
            <FitIcon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="truncate">
              {isGpuBlocked
                ? i18nService.t('marketplaceCudaGpuRequired')
                : marketplaceFitLabel(model.fit?.status)}
            </span>
          </div>
          {estimatedMemoryMiB && estimatedMemoryMiB > 0 ? (
            <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
              {formatMiBAsGiB(estimatedMemoryMiB)}
            </span>
          ) : null}
        </div>
        <div
          aria-hidden="true"
          data-marketplace-vram-fit-bar="true"
          className="h-1 w-full overflow-hidden rounded-full bg-sidebar-accent"
        >
          <div
            data-fit-percent={fitBarPercent}
            className={cn(
              'h-full w-full origin-left rounded-full transition-transform duration-150 ease-out motion-reduce:transition-none',
              bar,
            )}
            style={{ transform: `scaleX(${fitBarScale})` }}
          />
        </div>
        {isHybridRamOffload ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  tabIndex={0}
                  data-marketplace-hybrid-moe-badge="true"
                  data-marketplace-hybrid-ram-usage={
                    estimatedRamMiB && estimatedRamMiB > 0 ? 'true' : undefined
                  }
                  className="inline-flex max-w-full items-center gap-1 truncate font-mono text-xs tabular-nums text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
                />
              }
            >
              <Layers className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span className="truncate">
                {i18nService.t('marketplaceHybridMoeBadge')}
                {estimatedRamMiB && estimatedRamMiB > 0
                  ? ` · ${i18nService
                      .t('marketplaceHybridRamUsage')
                      .replace('{ram}', formatMiBAsGiB(estimatedRamMiB))}`
                  : ''}
              </span>
            </TooltipTrigger>
            <TooltipContent>{i18nService.t('marketplaceHybridMoeTooltip')}</TooltipContent>
          </Tooltip>
        ) : model.fit?.requiresDualGpuSplit ? (
          <span className="truncate text-xs text-muted-foreground">
            {i18nService.t('marketplaceDualGpuSplitBadge')}
          </span>
        ) : null}
      </div>

      <div
        role="cell"
        className="hidden flex-col items-end gap-0.5 font-mono text-xs tabular-nums text-muted-foreground @4xl/marketplace:flex"
      >
        <span className="text-foreground">{parameterLabel ?? '—'}</span>
        <span>{fileSizeLabel ?? '—'}</span>
      </div>

      <div role="cell" className="flex items-center justify-end gap-1.5">
        <MarketplaceModelDetails model={model} details={details} />
        {isDownloadActive ? (
          <Button type="button" variant="secondary" size="sm" onClick={onOpenDownload}>
            <Download data-icon="inline-start" className="size-4" strokeWidth={1.75} />
            {i18nService.t('marketplaceDownloadInProgress')}
          </Button>
        ) : isInstalled ? (
          <span className="inline-flex items-center gap-1.5 px-2 text-xs font-medium whitespace-nowrap text-success">
            <Check className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            {i18nService.t('marketplaceInstalled')}
          </span>
        ) : isGpuBlocked ? (
          <Tooltip>
            <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>
              {installButton}
            </TooltipTrigger>
            <TooltipContent>{i18nService.t('marketplaceCudaGpuRequiredTooltip')}</TooltipContent>
          </Tooltip>
        ) : (
          installButton
        )}
      </div>
    </MarketplaceCardLayout>
  );
}
