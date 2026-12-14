import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@shared/components/ui/select';
import { cn } from '@shared/lib/utils';
import {
  AlertTriangle,
  BadgeCheck,
  Ban,
  Check,
  CheckCircle2,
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
  hardwareSummary?: MarketplaceHardwareProfile;
  isInstalled?: boolean;
  onSelectVariant: (id: string) => void;
  loading: boolean;
  installable: boolean;
  isDownloadActive: boolean;
  onOpenDownload: () => void;
  onInstall: () => void;
  onOpenModel: () => void;
}

const fitPresentation = {
  excellent: { icon: CheckCircle2, tone: 'text-success', bar: 'bg-success', fallbackPct: 35 },
  good: {
    icon: ThumbsUp,
    tone: 'text-muted-foreground',
    bar: 'bg-muted-foreground/50',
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

function variantLabel(variant: MarketplaceVariant) {
  return `${variant.quantization ?? MARKETPLACE_GGUF_FORMAT} · ${formatBytes(variant.totalSizeBytes)}${variant.isSplit ? ` · ${variant.files.length}${i18nService.t('marketplaceVariantParts')}` : ''}`;
}

function getDeviceCapacityMiB(hardwareSummary?: MarketplaceHardwareProfile): number {
  if (!hardwareSummary) return 0;
  if (hardwareSummary.gpuCount > 0 && hardwareSummary.totalVramMiB > 0) {
    return hardwareSummary.totalVramMiB;
  }
  return hardwareSummary.systemMemoryMiB;
}

function formatMiBAsGiB(mib: number): string {
  const gib = mib / 1024;
  return `${gib >= 10 ? gib.toFixed(1) : gib.toFixed(1)} GB`;
}

/** Stateless editorial spec-index row: selection and download orchestration stay in the controller. */
export function MarketplaceModelCardView({
  model,
  details,
  variants,
  selectedVariant,
  hardwareSummary,
  isInstalled = false,
  onSelectVariant,
  loading,
  installable,
  isDownloadActive,
  onOpenDownload,
  onInstall,
  onOpenModel,
}: MarketplaceModelCardViewProps) {
  const displayName = getMarketplaceDisplayName(model.repoId);
  const publisher = getMarketplacePublisher(model.repoId);
  const capabilities = getMarketplaceCapabilityTags(model);
  const fitStatus = model.fit?.status ?? 'unknown';
  const { icon: FitIcon, tone, bar, fallbackPct } = fitPresentation[fitStatus];

  const isHybridRamOffload = Boolean(model.fit?.hybridRamOffload);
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
                className="truncate text-sm font-medium text-foreground hover:underline"
                onClick={event => {
                  event.preventDefault();
                  onOpenModel();
                }}
              >
                {displayName}
              </a>
            ) : (
              <span className="truncate text-sm font-medium text-foreground" title={displayName}>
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
            {publisher ? (
              <Badge
                variant="outline"
                className="hidden max-w-28 truncate text-xs font-normal sm:inline-flex"
              >
                {publisher}
              </Badge>
            ) : null}
            {isHybridRamOffload ? (
              <Badge
                variant="outline"
                className="shrink-0 gap-1 text-xs font-normal text-muted-foreground"
                data-marketplace-hybrid-moe-badge="true"
              >
                <Layers className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                {i18nService.t('marketplaceHybridMoeBadge')}
              </Badge>
            ) : null}
            {model.fit?.requiresRuntimeUpgrade && model.fit?.requiredLlamaCppBuild ? (
              <Badge
                variant="outline"
                className="shrink-0 gap-1 text-xs font-normal text-warning"
                data-marketplace-runtime-warning="true"
              >
                <AlertTriangle className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                {i18nService
                  .t('marketplaceRuntimeUpgradeRequired')
                  .replace('{build}', String(model.fit.requiredLlamaCppBuild))}
              </Badge>
            ) : null}
          </div>
          <p
            className="mt-0.5 truncate text-xs text-muted-foreground"
            title={model.description || capabilities.map(capabilityLabel).join(' · ')}
          >
            {model.description || capabilities.map(capabilityLabel).join(' · ')}
          </p>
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
              className="h-8 w-full min-w-0 font-mono text-xs tabular-nums"
            >
              <SelectValue className="min-w-0 truncate">
                {selectedVariant ? variantLabel(selectedVariant) : fallbackQuant}
              </SelectValue>
            </SelectTrigger>
            <SelectContent
              side="bottom"
              sideOffset={4}
              alignItemWithTrigger={false}
              data-marketplace-model-select="true"
              className="max-h-48"
            >
              <SelectGroup>
                {variants.map(variant => (
                  <SelectItem
                    key={variant.id}
                    value={variant.id}
                    className="font-mono text-xs tabular-nums"
                  >
                    {variantLabel(variant)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        ) : (
          <Badge variant="outline" className="font-mono text-xs font-normal">
            {fallbackQuant}
          </Badge>
        )}
      </div>

      <div role="cell" className="flex min-w-0 flex-col gap-1">
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className={cn('inline-flex min-w-0 items-center gap-1 truncate', tone)}>
            <FitIcon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="truncate">
              {model.fit?.gpuRequired
                ? i18nService.t('marketplaceCudaGpuRequired')
                : marketplaceFitLabel(model.fit?.status)}
            </span>
            {model.fit?.requiresDualGpuSplit && !isHybridRamOffload ? (
              <span className="shrink-0 text-muted-foreground">
                · {i18nService.t('marketplaceDualGpuSplitBadge')}
              </span>
            ) : null}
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
            className={cn('h-full rounded-full transition-[width] duration-150 ease-out', bar)}
            style={{ width: `${fitBarPercent}%` }}
          />
        </div>
        {isHybridRamOffload && estimatedRamMiB && estimatedRamMiB > 0 ? (
          <span
            className="truncate font-mono text-xs tabular-nums text-muted-foreground"
            data-marketplace-hybrid-ram-usage="true"
          >
            {i18nService
              .t('marketplaceHybridRamUsage')
              .replace('{ram}', formatMiBAsGiB(estimatedRamMiB))}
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
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="min-w-20"
            onClick={onOpenDownload}
          >
            <Download data-icon="inline-start" className="size-4" strokeWidth={1.75} />
            {i18nService.t('marketplaceDownloadInProgress')}
          </Button>
        ) : isInstalled ? (
          <Badge
            variant="outline"
            className="h-8 gap-1 rounded-lg px-2.5 text-xs font-medium text-success"
          >
            <Check className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            {i18nService.t('marketplaceInstalled')}
          </Badge>
        ) : (
          <Button
            type="button"
            variant={installable && fitStatus === 'excellent' ? 'default' : 'outline'}
            size="sm"
            className="min-w-20"
            disabled={loading}
            onClick={onInstall}
          >
            <Download data-icon="inline-start" className="size-4" strokeWidth={1.75} />
            {installable
              ? i18nService.t('marketplaceInstall')
              : i18nService.t('marketplaceVerifyAndInstall')}
          </Button>
        )}
      </div>
    </MarketplaceCardLayout>
  );
}
