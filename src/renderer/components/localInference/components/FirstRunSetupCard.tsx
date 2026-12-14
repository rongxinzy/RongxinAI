import { Button } from '@shared/components/ui/button';
import { ArrowRight, Cpu, FilePlus2, Settings2 } from 'lucide-react';

import type {
  LlamaCppRuntimeInstallSnapshot,
  LlamaCppStatusSnapshot,
} from '../../../../shared/llamacpp';
import type { MarketplaceHardwareProfile } from '../../../../shared/marketplace/scoring';
import { i18nService } from '../../../services/i18n';
import type { LocalInferenceToastKind } from '../types';
import { RuntimeInstallCard } from './RuntimeInstallCard';

type FirstRunSetupCardProps = {
  status?: LlamaCppStatusSnapshot | null;
  hardwareSummary?: MarketplaceHardwareProfile;
  hardwareSummaryReady?: boolean;
  hasModels: boolean;
  loading: boolean;
  runtimeInstallSnapshot?: LlamaCppRuntimeInstallSnapshot;
  onNotify?: (message: string, kind: LocalInferenceToastKind, autoDismiss?: boolean) => void;
  onOpenMarketplace?: () => void;
  onImportModelFiles?: () => void;
  onOpenModelSettings?: () => void;
};

export function FirstRunSetupCard({
  status,
  hardwareSummary,
  hardwareSummaryReady = false,
  hasModels,
  loading,
  runtimeInstallSnapshot,
  onNotify,
  onOpenMarketplace,
  onImportModelFiles,
  onOpenModelSettings,
}: FirstRunSetupCardProps) {
  const hasNvidiaGpu = Boolean(hardwareSummary && hardwareSummary.gpuCount > 0);
  const missingGpu = hardwareSummaryReady && !hasNvidiaGpu;
  const needsEngineInstall =
    status?.status === 'not-installed' || (status?.status === 'installing' && !hasModels);

  if (missingGpu && !hasModels) {
    return (
      <section
        data-local-inference-first-run="no-gpu"
        className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5"
      >
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-muted-foreground"
          >
            <Cpu className="size-4" strokeWidth={1.75} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h2 className="text-base font-semibold text-foreground">
              {i18nService.t('localInferenceFirstRunNoGpuTitle')}
            </h2>
            <p className="text-sm text-muted-foreground">
              {i18nService.t('localInferenceFirstRunNoGpuDescription')}
            </p>
          </div>
        </div>
        {onOpenModelSettings ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={onOpenModelSettings}>
              <Settings2 data-icon="inline-start" className="size-4" strokeWidth={1.75} />
              {i18nService.t('localInferenceConfigureCloudModels')}
            </Button>
          </div>
        ) : null}
      </section>
    );
  }

  if (needsEngineInstall && runtimeInstallSnapshot) {
    return (
      <section
        data-local-inference-first-run="install-engine"
        className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5"
      >
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold text-foreground">
            {i18nService.t('localInferenceFirstRunStep1Title')}
          </h2>
          <p className="text-sm text-muted-foreground">
            {i18nService.t('localInferenceFirstRunStep1Description')}
          </p>
        </div>
        <RuntimeInstallCard
          runtimeInstallSnapshot={runtimeInstallSnapshot}
          hasCudaGpu={!hardwareSummaryReady || hasNvidiaGpu}
          hideTitle
          onNotify={onNotify}
        />
      </section>
    );
  }

  if (!hasModels) {
    return (
      <section
        data-local-inference-first-run="first-model"
        className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5"
      >
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold text-foreground">
            {i18nService.t('localInferenceFirstRunStep2Title')}
          </h2>
          <p className="text-sm text-muted-foreground">
            {i18nService.t('localInferenceFirstRunStep2Description')}
          </p>
        </div>
        {onOpenMarketplace || onImportModelFiles ? (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {onOpenMarketplace ? (
                <Button type="button" variant="default" size="sm" onClick={onOpenMarketplace}>
                  {i18nService.t('localInferenceBrowseRecommendedModels')}
                  <ArrowRight data-icon="inline-end" className="size-4" strokeWidth={1.75} />
                </Button>
              ) : null}
              {onImportModelFiles ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={loading}
                  onClick={onImportModelFiles}
                >
                  <FilePlus2 data-icon="inline-start" className="size-4" strokeWidth={1.75} />
                  {i18nService.t('localInferenceImportModels')}
                </Button>
              ) : null}
            </div>
            {onImportModelFiles ? (
              <p className="text-xs text-muted-foreground">
                {i18nService.t('localInferenceImportMmprojHint')}
              </p>
            ) : null}
          </div>
        ) : null}
      </section>
    );
  }

  return null;
}
