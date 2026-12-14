import { ModelPickerContent } from '@shared/components/model-picker/ModelPicker';
import { Button } from '@shared/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover';
import { ChevronRight, Cpu } from 'lucide-react';
import { useMemo, useState } from 'react';
import { LlamaCppAgentEligibilityReason } from '../../../shared/llamacpp';
import { LOCAL_GPU_MAGPIE_PROVIDER_ID } from '../../../shared/magpie/constants';
import { isLocalProviderName } from '../../../shared/providers';
import { i18nService } from '../../services/i18n';
import {
  getModelPickerLabels,
  getRecentModelIds,
  recordRecentModelId,
  toModelPickerItem,
} from '../../services/modelSettings/modelCapabilities';
import type { Model } from '../../store/slices/modelSlice';
import { PromptSelectorButton } from './PromptSelectorButton';
import { SelectorOptionContent } from './SelectorOptionContent';
import { getPreferredReadyLocalModel } from './preferredLocalModel';

type CoworkModelPickerProps = {
  models: Model[];
  selectedModel: Model | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (model: Model) => void;
  compact?: boolean;
  onManageModels?: () => void;
  onOpenLocalModels?: () => void;
};

function isLocalCatalogModel(model: Model): boolean {
  return (
    isLocalProviderName(model.providerKey) ||
    model.providerKey === LOCAL_GPU_MAGPIE_PROVIDER_ID ||
    Boolean(model.llamaCppAgentEligibility)
  );
}

function getIneligibleLocalModelHintKey(reason: LlamaCppAgentEligibilityReason): string {
  switch (reason) {
    case LlamaCppAgentEligibilityReason.TrainedContextTooSmall:
      return 'agentLlamaCppTrainedContextTooSmallHint';
    case LlamaCppAgentEligibilityReason.RuntimeContextUnknown:
      return 'agentLlamaCppContextUnknownHint';
    case LlamaCppAgentEligibilityReason.RuntimeContextTooSmall:
    default:
      return 'agentLlamaCppContextTooSmallHint';
  }
}

export function CoworkModelPicker({
  models,
  selectedModel,
  open,
  onOpenChange,
  onSelect,
  compact = false,
  onManageModels,
  onOpenLocalModels,
}: CoworkModelPickerProps) {
  const displayedSelectedModel = models.find(model => model.id === selectedModel?.id) ?? null;
  const readyLocalModel = getPreferredReadyLocalModel(models, selectedModel);
  const ineligibleLocalModel =
    models.find(model => model.llamaCppAgentEligibility?.eligible === false) ?? null;
  const hasAnyLocalModel = models.some(isLocalCatalogModel);
  const [searchQuery, setSearchQuery] = useState('');

  const items = useMemo(
    () =>
      models.map(model => {
        const item = toModelPickerItem(model);
        if (!isLocalCatalogModel(model)) return item;
        const eligibility = model.llamaCppAgentEligibility;
        const contextCue =
          eligibility && !eligibility.eligible
            ? i18nService.t(getIneligibleLocalModelHintKey(eligibility.reason))
            : undefined;
        return {
          ...item,
          isLocal: true,
          ...(contextCue
            ? {
                capabilitiesSummary: [contextCue, item.capabilitiesSummary]
                  .filter(Boolean)
                  .join(' · '),
              }
            : {}),
        };
      }),
    [models],
  );
  const recentIds = useMemo(() => (open ? getRecentModelIds() : []), [open]);
  const labels = useMemo(() => getModelPickerLabels(), []);

  const handleOpenChange = (nextOpen: boolean) => {
    onOpenChange(nextOpen);
    if (!nextOpen) {
      setSearchQuery('');
    }
  };

  const handlePickModel = (model: Model) => {
    recordRecentModelId(model.id);
    onSelect(model);
    handleOpenChange(false);
  };

  const handleOpenLocalInference = () => {
    handleOpenChange(false);
    if (onOpenLocalModels) {
      onOpenLocalModels();
      return;
    }
    window.dispatchEvent(new CustomEvent('app:show-local-inference'));
  };

  const showLocalInferenceAction =
    !searchQuery.trim() && !readyLocalModel && (Boolean(ineligibleLocalModel) || !hasAnyLocalModel);
  const localActionTitle = ineligibleLocalModel
    ? ineligibleLocalModel.name
    : i18nService.t('llamaCppProviderOpenLocalInference');
  const localActionDescription = ineligibleLocalModel?.llamaCppAgentEligibility
    ? i18nService.t(
        getIneligibleLocalModelHintKey(ineligibleLocalModel.llamaCppAgentEligibility.reason),
      )
    : i18nService.t('llamaCppProviderToggleHint');

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        nativeButton={true}
        render={
          <PromptSelectorButton
            compact={compact}
            label={displayedSelectedModel?.name ?? i18nService.t('selectModel')}
          />
        }
      />
      <PopoverContent
        className="theme-model-menu w-80 max-w-[calc(100vw-2rem)]"
        side="bottom"
        align="start"
        sideOffset={4}
      >
        <ModelPickerContent
          items={items}
          selectedId={displayedSelectedModel?.id ?? null}
          recentIds={recentIds}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          labels={labels}
          onSelect={item => {
            const matched = models.find(model => model.id === item.id);
            if (matched) handlePickModel(matched);
          }}
          onManageModels={
            onManageModels
              ? () => {
                  handleOpenChange(false);
                  onManageModels();
                }
              : undefined
          }
        />
        {showLocalInferenceAction && (
          <div className="border-t border-border p-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-auto w-full justify-between gap-2 whitespace-normal py-1.5 text-left"
              onClick={handleOpenLocalInference}
            >
              <SelectorOptionContent
                icon={<Cpu className="size-4" />}
                title={localActionTitle}
                description={localActionDescription}
              />
              <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
