import type { LlamaCppInstallProgress } from '../../../../shared/llamacpp';
import {
  MarketplaceCapability,
  type MarketplaceModel,
  type MarketplaceModelFile,
  type MarketplaceSearchHardware,
  type MarketplaceSearchParams,
} from '../../../../shared/marketplace';
import {
  matchesMarketplaceFitFilter,
  scoreMarketplaceModel,
  type MarketplaceHardwareProfile,
} from '../../../../shared/marketplace/scoring';
import { i18nService } from '../../../services/i18n';
import {
  MARKETPLACE_INITIAL_MODEL_COUNT,
  MARKETPLACE_MAX_PAGE_ROWS,
  MARKETPLACE_PAGE_SIZE,
  MARKETPLACE_SEARCH_MAX_MODEL_COUNT,
} from '../constants';
import type { InstallProgressState } from '../types';

export const MARKETPLACE_GGUF_FORMAT = 'GGUF';

const MARKETPLACE_CAPABILITY_ORDER = [
  MarketplaceCapability.Chat,
  MarketplaceCapability.Reasoning,
  MarketplaceCapability.Code,
  MarketplaceCapability.Vision,
  MarketplaceCapability.Embedding,
] as const;

export function buildMarketplaceSearchParams(input: {
  query: string;
  pageNumber?: number;
  task?: MarketplaceSearchParams['task'];
  size?: MarketplaceSearchParams['size'];
  device?: MarketplaceSearchParams['device'];
  fit?: MarketplaceSearchParams['fit'];
  minStars?: number;
  featuredOnly?: boolean;
  limit?: number;
  hardware?: MarketplaceSearchHardware;
  installedLlamaCppBuild?: number;
}): MarketplaceSearchParams | null {
  const query = input.query.trim();
  const limit =
    input.limit ?? (query ? MARKETPLACE_SEARCH_MAX_MODEL_COUNT : MARKETPLACE_INITIAL_MODEL_COUNT);
  const hardwareFields = {
    ...(input.hardware ? { hardware: input.hardware } : {}),
    ...(input.installedLlamaCppBuild !== undefined
      ? { installedLlamaCppBuild: input.installedLlamaCppBuild }
      : {}),
  };
  if (!query) {
    return {
      limit,
      pageNumber: input.pageNumber,
      device: input.device,
      // Empty marketplace browsing uses the full catalogue and local fit scoring.
      // Task categories add their own catalogue filter.
      featuredOnly: input.featuredOnly ?? false,
      task: input.task,
      size: input.size,
      fit: input.fit ?? 'all',
      minStars: input.minStars,
      ...hardwareFields,
    };
  }
  if (!isMarketplaceSearchQuery(query)) return null;
  return {
    query,
    limit,
    pageNumber: input.pageNumber,
    device: input.device,
    task: input.task,
    size: input.size,
    fit: input.fit,
    minStars: input.minStars,
    ...hardwareFields,
  };
}

export function formatMarketplaceScore(stars?: number, confidence?: string): string {
  if (!stars || stars <= 0) return i18nService.t('marketplaceScoreUnavailable');
  return `${stars.toFixed(1)}${confidence ? ` · ${confidence}` : ''}`;
}

export function marketplaceFitLabel(
  status?: NonNullable<MarketplaceModel['fit']>['status'],
): string {
  switch (status) {
    case 'excellent':
      return i18nService.t('marketplaceFitExcellent');
    case 'good':
      return i18nService.t('marketplaceFitGood');
    case 'limited':
      return i18nService.t('marketplaceFitLimited');
    case 'unsupported':
      return i18nService.t('marketplaceFitUnsupported');
    default:
      return i18nService.t('marketplaceFitUnknown');
  }
}

function isMarketplaceSearchQuery(value: string): boolean {
  return /[\p{L}\p{N}]/u.test(value.trim());
}

export function getInstallableMarketplaceModels(
  models: MarketplaceModel[],
  installedModelPathMap: Map<string, string>,
): MarketplaceModel[] {
  const seenModelKeys = new Set<string>();
  return models.filter(model => {
    const modelKey = model.repoId.trim() || model.id.trim();
    if (!modelKey || seenModelKeys.has(modelKey)) return false;
    seenModelKeys.add(modelKey);

    const installedModelName = model.installedPath
      ? installedModelPathMap.get(model.installedPath)
      : undefined;
    return !model.installed && !installedModelName;
  });
}

export function filterMarketplaceModelsForRecommendation(
  models: MarketplaceModel[],
): MarketplaceModel[] {
  return models.filter(model => {
    const status = model.fit?.status ?? 'unknown';
    return status === 'excellent' || status === 'good' || status === 'limited';
  });
}
export function filterMarketplaceModelsForDevice(
  models: MarketplaceModel[],
  fit: MarketplaceSearchParams['fit'],
  minStars?: number,
): MarketplaceModel[] {
  return models
    .filter(model => !minStars || (model.score?.stars ?? 0) >= minStars)
    .filter(model => matchesMarketplaceFitFilter(model.fit?.status, fit));
}

export function getMarketplaceInstallProgress(
  progress: InstallProgressState,
  model: Pick<MarketplaceModel, 'id' | 'repoId'>,
): LlamaCppInstallProgress | undefined {
  // ModelScope emits repo IDs, while other marketplace sources may emit model IDs.
  return progress[model.repoId] ?? progress[model.id];
}

export function capabilityLabel(capability: MarketplaceModel['capability']): string {
  switch (capability) {
    case MarketplaceCapability.Reasoning:
      return i18nService.t('marketplaceFilterTaskReasoning');
    case MarketplaceCapability.Code:
      return i18nService.t('marketplaceFilterTaskCode');
    case MarketplaceCapability.Embedding:
      return i18nService.t('marketplaceFilterTaskEmbedding');
    case MarketplaceCapability.Vision:
      return i18nService.t('marketplaceFilterTaskVision');
    case MarketplaceCapability.Chat:
    default:
      return i18nService.t('marketplaceFilterTaskChat');
  }
}

export function getMarketplaceDisplayName(repoId: string): string {
  const repositoryName = repoId.trim().split('/').at(-1) ?? '';
  return repositoryName.replace(/(?:[-_. ]?gguf)+$/i, '') || repositoryName;
}

export function getMarketplacePublisher(repoId: string): string | null {
  const segments = repoId.trim().split('/');
  return segments.length > 1 && segments[0] ? segments[0] : null;
}

export function getMarketplaceCapabilityTags(
  model: MarketplaceModel,
): MarketplaceModel['capability'][] {
  const capabilities = new Set<MarketplaceModel['capability']>([
    model.capability,
    ...(model.capabilities ?? []),
    ...model.tags.filter(isMarketplaceCapability),
  ]);
  return MARKETPLACE_CAPABILITY_ORDER.filter(capability => capabilities.has(capability));
}

export function getMarketplaceRecommendedQuantization(recommendedTag: string): string | null {
  const normalized = recommendedTag.trim();
  return normalized && normalized.toLocaleUpperCase() !== MARKETPLACE_GGUF_FORMAT
    ? normalized
    : null;
}

function isMarketplaceCapability(value: string): value is MarketplaceModel['capability'] {
  return Object.values(MarketplaceCapability).includes(
    value.trim().toLocaleLowerCase() as MarketplaceModel['capability'],
  );
}

export async function openExternalUrl(url: string): Promise<void> {
  const result = await window.electron.shell.openExternal(url);
  if (!result.success) {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function formatDownloadCount(downloads?: number): string {
  if (!downloads || downloads <= 0) return '';
  const value =
    downloads >= 1_000_000
      ? `${(downloads / 1_000_000).toFixed(downloads >= 10_000_000 ? 0 : 1)}M`
      : downloads >= 1_000
        ? `${(downloads / 1_000).toFixed(downloads >= 100_000 ? 0 : 1)}k`
        : String(downloads);
  return i18nService.t('marketplaceDownloads').replace('{count}', value);
}

export function getMarketplacePageSize({
  availableGridHeight,
  cardHeight,
  columnCount,
  rowGap,
}: {
  availableGridHeight: number;
  cardHeight: number;
  columnCount: number;
  rowGap: number;
}): number {
  if (
    !Number.isFinite(availableGridHeight) ||
    !Number.isFinite(cardHeight) ||
    !Number.isFinite(columnCount) ||
    !Number.isFinite(rowGap) ||
    availableGridHeight <= 0 ||
    cardHeight <= 0 ||
    columnCount <= 0
  ) {
    return MARKETPLACE_PAGE_SIZE;
  }

  const rows = Math.min(
    MARKETPLACE_MAX_PAGE_ROWS,
    Math.max(1, Math.floor((availableGridHeight + rowGap) / (cardHeight + rowGap))),
  );
  return rows * Math.floor(columnCount);
}

export function getMarketplaceGridColumnCount({
  gridWidth,
  cardWidth,
  columnGap,
}: {
  gridWidth: number;
  cardWidth: number;
  columnGap: number;
}): number {
  if (
    !Number.isFinite(gridWidth) ||
    !Number.isFinite(cardWidth) ||
    !Number.isFinite(columnGap) ||
    gridWidth <= 0 ||
    cardWidth <= 0
  ) {
    return 1;
  }

  return Math.max(1, Math.round((gridWidth + columnGap) / (cardWidth + columnGap)));
}

const GGUF_SHARD_PATTERN = /-\d{5}-of-\d{5}\.gguf$/i;
const GGUF_MMPROJ_PATTERN = /(?:^|[/_.-])mmproj(?:[/_.-]|$)/i;
const QUANTIZATION_PATTERN =
  /(?:^|[-_./])((?:ud[-_])?(?:q[234568](?:_[0-9]+)?(?:_[kmst](?:_?(?:xl|[sml]))?)?|iq[1-4]_[a-z0-9]+|tq[12]_0)|mxfp4(?:_moe)?|bf16|fp16|f16|f32)(?:[-_.]|$)/i;

export type MarketplaceVariant = {
  id: string;
  quantization: string | null;
  files: MarketplaceModelFile[];
  totalSizeBytes: number;
  isSplit: boolean;
  isRecommended: boolean;
};

export function extractQuantization(filePath: string): string | null {
  const base = filePath.split('/').at(-1) ?? filePath;
  const match = base.match(QUANTIZATION_PATTERN)?.[1];
  return match ? match.toUpperCase().replace(/^UD_/, 'UD-') : null;
}

function quantizationQualityScore(quantization: string | null): number {
  const q = (quantization ?? '').toUpperCase();
  if (!q) return 50;
  if (q === 'Q8_0' || q === 'UD-Q8_K_XL') return 100;
  if (q === 'Q6_K' || q === 'UD-Q6_K_XL') return 92;
  if (q === 'Q5_K_M' || q === 'Q5_K_L' || q === 'UD-Q5_K_XL') return 86;
  if (q === 'Q5_K_S' || q === 'Q5_0' || q === 'Q5_1') return 82;
  if (q === 'Q4_K_M' || q === 'Q4_K_L' || q === 'UD-Q4_K_XL' || q.startsWith('MXFP4')) return 78;
  if (q === 'BF16' || q === 'FP16' || q === 'F16') return 75;
  if (q === 'Q4_K_S' || q === 'Q4_0' || q === 'Q4_1' || q === 'IQ4_NL') return 72;
  if (q === 'IQ4_XS') return 68;
  if (q === 'Q3_K_L' || q === 'Q3_K_M' || q === 'UD-Q3_K_XL') return 60;
  if (q === 'Q3_K_S' || q.startsWith('IQ3_')) return 54;
  if (q.startsWith('Q2_') || q.startsWith('UD-Q2_') || q.startsWith('IQ2_')) return 44;
  if (q.startsWith('TQ2') || q.startsWith('TQ1') || q.startsWith('UD-TQ') || q.startsWith('IQ1')) {
    return 32;
  }
  if (q === 'F32') return 70;
  return 55;
}

/**
 * Auto-selects the highest-quality quantization variant that fits the device's
 * VRAM budget at agent context length. Falls back to variants[0] when hardware
 * is unknown or has no CUDA GPU.
 */
export function selectBestMarketplaceVariantForHardware(
  model: MarketplaceModel,
  variants: MarketplaceVariant[],
  hardware?: MarketplaceHardwareProfile,
  installedLlamaCppBuild?: number,
): MarketplaceVariant | undefined {
  if (variants.length === 0) return undefined;
  if (variants.length === 1 || !hardware || hardware.gpuCount === 0 || hardware.totalVramMiB <= 0) {
    return variants[0];
  }
  const scored = variants.map(variant => ({
    variant,
    fit: scoreMarketplaceModel(model, {
      hardware,
      variantFiles: variant.files,
      installedLlamaCppBuild,
    }).fit,
    quality: quantizationQualityScore(variant.quantization),
  }));
  const comfortableInVram = scored.filter(
    item =>
      !item.fit.hybridRamOffload && (item.fit.status === 'excellent' || item.fit.status === 'good'),
  );
  if (comfortableInVram.length > 0) {
    comfortableInVram.sort(
      (left, right) =>
        right.quality - left.quality ||
        (left.fit.status === 'excellent' ? -1 : 1) - (right.fit.status === 'excellent' ? -1 : 1),
    );
    return comfortableInVram[0].variant;
  }
  const limitedInVram = scored.filter(
    item => !item.fit.hybridRamOffload && item.fit.status === 'limited',
  );
  if (limitedInVram.length > 0) {
    limitedInVram.sort((left, right) => right.quality - left.quality);
    return limitedInVram[0].variant;
  }
  const hybridRunnable = scored.filter(
    item =>
      item.fit.hybridRamOffload && (item.fit.status === 'good' || item.fit.status === 'limited'),
  );
  if (hybridRunnable.length > 0) {
    hybridRunnable.sort(
      (left, right) =>
        (left.fit.status === 'good' ? -1 : 1) - (right.fit.status === 'good' ? -1 : 1) ||
        right.quality - left.quality,
    );
    return hybridRunnable[0].variant;
  }
  return variants[0];
}

function shardGroupKey(filePath: string): string | null {
  const match = filePath.match(/^(.*?)-?\d{5}-of-\d{5}\.gguf$/i);
  return match ? match[1] : null;
}

/**
 * Groups a repo's GGUF files into installable variants. Standalone files are
 * one variant each; split-GGUF repos (a quantization sharded into
 * `-00001-of-N.gguf` parts, e.g. unsloth directory layouts or QwQ-32B) become
 * one variant per part group — installing a split variant downloads every part
 * so llama.cpp can load the sharded model. mmproj files are excluded: they are
 * downloaded automatically alongside a vision model, never installed alone.
 */
export function groupMarketplaceVariants(
  files: MarketplaceModelFile[] | undefined,
): MarketplaceVariant[] {
  if (!files?.length) return [];
  const shardGroups = new Map<string, MarketplaceModelFile[]>();
  const standalone: MarketplaceModelFile[] = [];
  for (const file of files) {
    if (GGUF_MMPROJ_PATTERN.test(file.path)) continue;
    if (GGUF_SHARD_PATTERN.test(file.path)) {
      const key = shardGroupKey(file.path);
      if (!key) continue;
      const group = shardGroups.get(key) ?? [];
      group.push(file);
      shardGroups.set(key, group);
      continue;
    }
    standalone.push(file);
  }
  const variants: MarketplaceVariant[] = standalone.map(file => ({
    id: file.path,
    quantization: extractQuantization(file.path) ?? (file.quantization?.trim() || null),
    files: [file],
    totalSizeBytes: file.sizeBytes ?? 0,
    isSplit: false,
    isRecommended: Boolean(file.isRecommended),
  }));
  for (const [key, group] of shardGroups) {
    const sorted = [...group].sort((left, right) =>
      left.path.localeCompare(right.path, undefined, { numeric: true }),
    );
    variants.push({
      id: key,
      quantization: extractQuantization(key) ?? (sorted[0]?.quantization?.trim() || null),
      files: sorted,
      totalSizeBytes: group.reduce((sum, file) => sum + (file.sizeBytes ?? 0), 0),
      isSplit: true,
      isRecommended: sorted.some(file => file.isRecommended),
    });
  }
  const preferences = ['Q4_K_M', 'Q5_K_M', 'Q5_0', 'Q4_0', 'Q6_K', 'Q8_0'];
  const preferenceRank = (variant: MarketplaceVariant): number => {
    const index = preferences.indexOf((variant.quantization ?? '').toUpperCase());
    return index === -1 ? preferences.length : index;
  };
  variants.sort((left, right) => {
    if (left.isRecommended !== right.isRecommended) return left.isRecommended ? -1 : 1;
    const rankDelta = preferenceRank(left) - preferenceRank(right);
    if (rankDelta !== 0) return rankDelta;
    return left.totalSizeBytes - right.totalSizeBytes;
  });
  return variants;
}
