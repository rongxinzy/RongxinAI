import { memo, useMemo, useState } from 'react';
import type { MarketplaceModel } from '../../../../shared/marketplace';
import {
  resolveModelMinLlamaCppBuild,
  scoreMarketplaceModel,
  type MarketplaceHardwareProfile,
} from '../../../../shared/marketplace/scoring';
import { i18nService } from '../../../services/i18n';
import {
  getMarketplaceRecommendedQuantization,
  groupMarketplaceVariants,
  MARKETPLACE_GGUF_FORMAT,
  openExternalUrl,
  selectBestMarketplaceVariantForHardware,
} from '../utils/marketplace';
import { formatBytes } from '../utils/progress';
import { MarketplaceModelCardView } from './MarketplaceModelCardView';

// Owns the existing selection and install boundary; visual modules receive
// controlled values and callbacks and never start services themselves.
export const MarketplaceModelCard = memo(function MarketplaceModelCard({
  model,
  loading,
  isDownloadActive,
  isInstalled,
  hardwareSummary,
  installedRuntimeBuild,
  onInstall,
  onOpenDownload,
}: {
  model: MarketplaceModel;
  loading: boolean;
  isDownloadActive: boolean;
  isInstalled?: boolean;
  hardwareSummary?: MarketplaceHardwareProfile;
  installedRuntimeBuild?: number;
  onInstall: (model: MarketplaceModel) => Promise<void>;
  onOpenDownload: () => void;
}) {
  const variants = useMemo(() => groupMarketplaceVariants(model.files), [model.files]);
  const defaultVariant = useMemo(
    () =>
      selectBestMarketplaceVariantForHardware(
        model,
        variants,
        hardwareSummary,
        installedRuntimeBuild,
      ) ?? variants[0],
    [hardwareSummary, installedRuntimeBuild, model, variants],
  );
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null);
  const selectedVariant =
    variants.find(variant => variant.id === selectedVariantId) ?? defaultVariant ?? variants[0];

  const effectiveModel = useMemo(() => {
    const requiredBuild = resolveModelMinLlamaCppBuild(model);
    const runtimeTooOld = Boolean(
      requiredBuild && installedRuntimeBuild && installedRuntimeBuild < requiredBuild,
    );
    const shouldRecalculate = Boolean(
      hardwareSummary &&
      selectedVariant &&
      selectedVariant.totalSizeBytes > 0 &&
      (selectedVariantId !== null || variants.length > 1 || !model.fit?.estimatedVramMiB),
    );
    if (shouldRecalculate && selectedVariant) {
      const scored = scoreMarketplaceModel(model, {
        hardware: hardwareSummary,
        variantFiles: selectedVariant.files,
        installedLlamaCppBuild: installedRuntimeBuild,
      });
      return { ...model, fit: scored.fit, score: scored.score };
    }
    if (requiredBuild && model.fit) {
      return {
        ...model,
        fit: {
          ...model.fit,
          requiredLlamaCppBuild: requiredBuild,
          ...(runtimeTooOld ? { requiresRuntimeUpgrade: true } : {}),
        },
      };
    }
    return model;
  }, [
    hardwareSummary,
    installedRuntimeBuild,
    model,
    selectedVariant,
    selectedVariantId,
    variants.length,
  ]);

  const requiredBuild =
    effectiveModel.fit?.requiredLlamaCppBuild ?? resolveModelMinLlamaCppBuild(effectiveModel);
  const details = [
    {
      label: i18nService.t('marketplaceModelSizeLabel'),
      value: selectedVariant?.totalSizeBytes
        ? formatBytes(selectedVariant.totalSizeBytes)
        : model.sizes[0]?.trim() || null,
    },
    {
      label: i18nService.t('marketplaceRecommendedQuantizationLabel'),
      value:
        selectedVariant?.quantization ||
        getMarketplaceRecommendedQuantization(model.recommendedTag),
    },
    { label: i18nService.t('marketplaceFormatLabel'), value: MARKETPLACE_GGUF_FORMAT },
    ...(effectiveModel.fit?.hybridRamOffload && effectiveModel.fit?.estimatedRamMiB
      ? [
          {
            label: i18nService.t('marketplaceHybridMemoryLabel'),
            value: i18nService
              .t('marketplaceHybridMemoryValue')
              .replace(
                '{vram}',
                formatBytes((effectiveModel.fit.estimatedVramMiB ?? 0) * 1024 * 1024),
              )
              .replace('{ram}', formatBytes(effectiveModel.fit.estimatedRamMiB * 1024 * 1024)),
          },
        ]
      : []),
    ...(requiredBuild
      ? [
          {
            label: i18nService.t('marketplaceMinRuntimeVersionLabel'),
            value: `b${requiredBuild}+`,
          },
        ]
      : []),
  ];
  const installable = Boolean(
    model.metadataStatus === 'verified' &&
    selectedVariant &&
    selectedVariant.files.length > 0 &&
    selectedVariant.files.every(
      file => file.downloadUrl && file.sha256 && (file.sizeBytes ?? 0) > 0,
    ),
  );
  return (
    <MarketplaceModelCardView
      model={effectiveModel}
      details={details}
      variants={variants}
      selectedVariant={selectedVariant}
      hardwareSummary={hardwareSummary}
      isInstalled={isInstalled ?? model.installed}
      onSelectVariant={setSelectedVariantId}
      loading={loading}
      installable={installable}
      isDownloadActive={isDownloadActive}
      onOpenDownload={onOpenDownload}
      onOpenModel={() => {
        if (model.detailUrl) void openExternalUrl(model.detailUrl);
      }}
      onInstall={() =>
        void onInstall({ ...model, filePath: selectedVariant?.files[0]?.path ?? model.filePath })
      }
    />
  );
});
