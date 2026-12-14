import { Button } from '@shared/components/ui/button';
import { DestructiveConfirmDialog } from '@shared/components/ui/destructive-confirm-dialog';
import { cn } from '@shared/lib/utils';
import { FilePlus2 } from 'lucide-react';
import { type DragEvent, useCallback, useEffect, useMemo, useState } from 'react';

import type {
  LlamaCppModel,
  LlamaCppModelPreferences,
  LlamaCppRunningModel,
  LlamaCppRuntimeInstallSnapshot,
  LlamaCppStatusSnapshot,
} from '../../../../shared/llamacpp';
import type { MarketplaceHardwareProfile } from '../../../../shared/marketplace/scoring';
import { i18nService } from '../../../services/i18n';
import { ListPagination } from '../../common/ListPagination';
import { FirstRunSetupCard } from '../components/FirstRunSetupCard';
import { HardwareTelemetryStrip } from '../components/HardwareTelemetryStrip';
import {
  getModelDisplayName,
  MODEL_RACK_GRID_COLUMNS_CLASS,
  ModelRackRow,
} from '../components/ModelRackRow';
import type { LocalInferenceToastKind, ModelLoadFailure } from '../types';
import {
  readLocalModelOrder,
  reconcileLocalModelOrder,
  reorderLocalModelOrder,
  writeLocalModelOrder,
} from '../utils/modelOrder';

const MODEL_PAGE_SIZE = 16;

function preventRowDragOver(event: DragEvent<HTMLDivElement>) {
  event.preventDefault();
}

function noopOpenLaunchLog() {
  // Launch log panel is optional; some hosts do not provide one.
}

function noopOpenInspector() {
  // Model inspector is optional; some hosts do not provide one.
}

type ModelsPanelProps = {
  loading: boolean;
  loadingModelName: string | null;
  cancellingModelLoad: boolean;
  unloadingModelName: string | null;
  localModels: LlamaCppModel[];
  runningModels: LlamaCppRunningModel[];
  modelPreferences: LlamaCppModelPreferences;
  status?: LlamaCppStatusSnapshot | null;
  hardwareSummary?: MarketplaceHardwareProfile;
  hardwareSummaryReady?: boolean;
  runtimeInstallSnapshot?: LlamaCppRuntimeInstallSnapshot;
  loadFailures?: Record<string, ModelLoadFailure>;
  onNotify?: (message: string, kind: LocalInferenceToastKind, autoDismiss?: boolean) => void;
  onLoadModel: (model: LlamaCppModel) => void;
  onCancelModelLoad: (modelName: string) => void;
  onUnload: (modelName: string) => void;
  onDelete: (modelName: string) => void;
  onUnloadAndDelete?: (modelName: string) => void;
  onChatWithModel?: (model: LlamaCppModel) => void;
  onRetryLowerContext?: (model: LlamaCppModel) => void;
  onDismissLoadFailure?: (modelName: string) => void;
  onOpenInspector?: (model: LlamaCppModel) => void;
  onOpenMarketplace?: () => void;
  onOpenLaunchLog?: (model: LlamaCppModel) => void;
  onOpenRuntimeSettings?: () => void;
  onOpenModelSettings?: () => void;
  onImportModelFiles?: () => void;
  renderLoadButton?: (
    model: LlamaCppModel,
    props: { disabled: boolean; onClick: () => void },
  ) => React.ReactNode;
};

type ModelRackEntry = {
  model: LlamaCppModel;
  runningModel?: LlamaCppRunningModel;
};

export function ModelsPanel({
  loading,
  loadingModelName,
  cancellingModelLoad,
  unloadingModelName,
  localModels,
  runningModels,
  modelPreferences,
  status,
  hardwareSummary,
  hardwareSummaryReady,
  runtimeInstallSnapshot,
  loadFailures,
  onNotify,
  onLoadModel,
  onCancelModelLoad,
  onUnload,
  onDelete,
  onUnloadAndDelete,
  onChatWithModel,
  onRetryLowerContext,
  onDismissLoadFailure,
  onOpenInspector,
  onOpenMarketplace,
  onOpenLaunchLog,
  onOpenRuntimeSettings,
  onOpenModelSettings,
  onImportModelFiles,
  renderLoadButton,
}: ModelsPanelProps) {
  const [pendingDeleteModel, setPendingDeleteModel] = useState<LlamaCppModel | null>(null);
  const [modelOrder, setModelOrder] = useState<string[]>(readLocalModelOrder);
  const [draggedModelName, setDraggedModelName] = useState<string | null>(null);
  const [modelPage, setModelPage] = useState(1);

  const availableModels = useMemo(
    () => mergeVisibleModels(localModels, runningModels),
    [localModels, runningModels],
  );
  const availableModelNames = useMemo(
    () => availableModels.map(model => model.name),
    [availableModels],
  );
  const orderedModelNames = useMemo(
    () => reconcileLocalModelOrder(availableModelNames, modelOrder),
    [availableModelNames, modelOrder],
  );
  const rackEntries = useMemo<ModelRackEntry[]>(() => {
    const modelsByName = new Map(availableModels.map(model => [model.name, model]));
    return orderedModelNames.flatMap(name => {
      const model = modelsByName.get(name);
      return model ? [{ model, runningModel: findRunningModel(runningModels, model.name) }] : [];
    });
  }, [availableModels, orderedModelNames, runningModels]);

  const activeEntries = useMemo(
    () => rackEntries.filter(entry => Boolean(entry.runningModel)),
    [rackEntries],
  );
  const idleEntries = useMemo(
    () => rackEntries.filter(entry => !entry.runningModel),
    [rackEntries],
  );

  const totalModelPages = Math.max(1, Math.ceil(idleEntries.length / MODEL_PAGE_SIZE));
  const currentModelPage = Math.min(modelPage, totalModelPages);
  const visibleIdleEntries = idleEntries.slice(
    (currentModelPage - 1) * MODEL_PAGE_SIZE,
    currentModelPage * MODEL_PAGE_SIZE,
  );

  useEffect(() => {
    if (modelPage > totalModelPages) setModelPage(totalModelPages);
  }, [modelPage, totalModelPages]);

  useEffect(() => {
    setModelOrder(currentOrder => {
      const nextOrder = reconcileLocalModelOrder(availableModelNames, currentOrder);
      if (sameModelOrder(currentOrder, nextOrder)) return currentOrder;
      writeLocalModelOrder(nextOrder);
      return nextOrder;
    });
  }, [availableModelNames]);

  const pendingDeleteRunningModel = pendingDeleteModel
    ? findRunningModel(runningModels, pendingDeleteModel.name)
    : undefined;
  const pendingDeleteDisplayName = pendingDeleteModel
    ? getModelDisplayName(pendingDeleteModel.name)
    : '';
  const deleteConfirmationMessage = pendingDeleteRunningModel
    ? i18nService
        .t('localInferenceDeleteRunningConfirmMessage')
        .replace('{name}', pendingDeleteDisplayName)
    : i18nService
        .t('localInferenceDeleteConfirmMessage')
        .replace('{name}', pendingDeleteDisplayName);
  const pendingDeleteBusy =
    loading || (Boolean(pendingDeleteModel) && unloadingModelName === pendingDeleteModel?.name);

  const handleConfirmDelete = () => {
    if (!pendingDeleteModel) return;
    const modelName = pendingDeleteModel.name;
    const wasRunning = Boolean(pendingDeleteRunningModel);
    setPendingDeleteModel(null);
    if (wasRunning && onUnloadAndDelete) {
      onUnloadAndDelete(modelName);
      return;
    }
    onDelete(modelName);
  };

  const handleRowDragStart = useCallback((event: DragEvent<HTMLDivElement>, modelName: string) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', modelName);
    setDraggedModelName(modelName);
  }, []);

  const handleRowDrop = useCallback(
    (event: DragEvent<HTMLDivElement>, targetModelName: string) => {
      event.preventDefault();
      const sourceModelName = event.dataTransfer.getData('text/plain') || draggedModelName;
      if (sourceModelName) {
        setModelOrder(currentOrder => {
          const currentVisibleOrder = reconcileLocalModelOrder(availableModelNames, currentOrder);
          const nextOrder = reorderLocalModelOrder(
            currentVisibleOrder,
            sourceModelName,
            targetModelName,
          );
          writeLocalModelOrder(nextOrder);
          return nextOrder;
        });
      }
      setDraggedModelName(null);
    },
    [availableModelNames, draggedModelName],
  );

  const handleRowDragEnd = useCallback(() => {
    setDraggedModelName(null);
  }, []);

  const openInspector = onOpenInspector ?? noopOpenInspector;
  const openLaunchLog = onOpenLaunchLog ?? noopOpenLaunchLog;

  const hasModels = rackEntries.length > 0;
  const showInlineEngineSetup =
    Boolean(runtimeInstallSnapshot) &&
    (status?.status === 'not-installed' || (status?.status === 'installing' && !hasModels));

  const renderEntryRow = ({ model, runningModel }: ModelRackEntry) => (
    <ModelRackRow
      key={model.name}
      model={model}
      runningModel={runningModel}
      preference={modelPreferences[model.name]}
      loading={loading}
      loadingModel={loadingModelName === model.name}
      cancellingModelLoad={cancellingModelLoad}
      unloading={unloadingModelName === model.name}
      dragging={draggedModelName === model.name}
      loadFailure={loadFailures?.[model.name]}
      onLoadModel={onLoadModel}
      onCancelModelLoad={onCancelModelLoad}
      onOpenInspector={openInspector}
      onOpenLaunchLog={openLaunchLog}
      onUnload={onUnload}
      onDelete={setPendingDeleteModel}
      onChatWithModel={onChatWithModel}
      onRetryLowerContext={onRetryLowerContext}
      onDismissLoadFailure={onDismissLoadFailure}
      onDragStart={handleRowDragStart}
      onDragOver={preventRowDragOver}
      onDrop={handleRowDrop}
      onDragEnd={handleRowDragEnd}
      renderLoadButton={renderLoadButton}
    />
  );

  return (
    <div className="flex flex-col gap-5">
      <HardwareTelemetryStrip
        status={status}
        hardwareSummary={hardwareSummary}
        hardwareSummaryReady={hardwareSummaryReady}
        runningModels={runningModels}
        hideRuntimeCta={showInlineEngineSetup}
        onOpenRuntimeSettings={onOpenRuntimeSettings}
      />

      <FirstRunSetupCard
        status={status}
        hardwareSummary={hardwareSummary}
        hardwareSummaryReady={hardwareSummaryReady}
        hasModels={hasModels}
        loading={loading}
        runtimeInstallSnapshot={runtimeInstallSnapshot}
        onNotify={onNotify}
        onOpenMarketplace={onOpenMarketplace}
        onImportModelFiles={onImportModelFiles}
        onOpenModelSettings={onOpenModelSettings}
      />

      {hasModels ? (
        <section className="@container/models flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-muted-foreground">
              {i18nService.t('localInferenceSectionInstalled')}{' '}
              <span className="font-mono tabular-nums">({rackEntries.length})</span>
            </span>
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

          <div
            role="table"
            aria-label={i18nService.t('localInferenceSectionInstalled')}
            data-local-inference-model-rack="true"
            className="overflow-hidden rounded-xl border border-border bg-background"
          >
            <div
              role="row"
              className={cn(
                MODEL_RACK_GRID_COLUMNS_CLASS,
                'border-b border-border bg-surface py-2 text-xs font-medium text-muted-foreground',
              )}
            >
              <div role="columnheader">{i18nService.t('localInferenceModel')}</div>
              <div role="columnheader" className="hidden text-right @3xl/models:block">
                {i18nService.t('localInferenceParams')}
              </div>
              <div role="columnheader" className="text-right">
                {i18nService.t('localInferenceQuantization')}
              </div>
              <div role="columnheader" className="text-right">
                {i18nService.t('localInferenceSize')}
              </div>
              <div role="columnheader" className="hidden text-right @3xl/models:block">
                {i18nService.t('localInferenceContextShort')}
              </div>
              <div role="columnheader" className="text-right">
                {i18nService.t('managedMemoryColumnActions')}
              </div>
            </div>

            {activeEntries.length > 0 ? (
              <div
                role="rowgroup"
                data-local-inference-running-group="true"
                className="divide-y divide-border"
              >
                <div className="bg-surface/60 px-4 py-1.5 text-xs font-medium text-muted-foreground">
                  {i18nService.t('localInferenceSectionRunning')}{' '}
                  <span className="font-mono tabular-nums">({activeEntries.length})</span>
                </div>
                {activeEntries.map(renderEntryRow)}
              </div>
            ) : null}

            {visibleIdleEntries.length > 0 ? (
              <div
                role="rowgroup"
                data-local-inference-installed-group="true"
                className={cn(
                  'divide-y divide-border',
                  activeEntries.length > 0 && 'border-t border-border',
                )}
              >
                {activeEntries.length > 0 ? (
                  <div className="bg-surface/60 px-4 py-1.5 text-xs font-medium text-muted-foreground">
                    {i18nService.t('localInferenceSectionInstalled')}{' '}
                    <span className="font-mono tabular-nums">({idleEntries.length})</span>
                  </div>
                ) : null}
                {visibleIdleEntries.map(renderEntryRow)}
              </div>
            ) : null}
          </div>

          <ListPagination
            page={currentModelPage}
            totalPages={totalModelPages}
            onPageChange={setModelPage}
            className="pt-1"
          />
        </section>
      ) : null}

      {pendingDeleteModel ? (
        <DestructiveConfirmDialog
          open
          title={i18nService.t('confirmDelete')}
          description={deleteConfirmationMessage}
          cancelLabel={i18nService.t('cancel')}
          confirmLabel={i18nService.t(
            pendingDeleteRunningModel ? 'localInferenceUnloadAndDelete' : 'delete',
          )}
          confirmDisabled={pendingDeleteBusy}
          onCancel={() => setPendingDeleteModel(null)}
          onConfirm={handleConfirmDelete}
        />
      ) : null}
    </div>
  );
}

function findRunningModel(
  runningModels: LlamaCppRunningModel[],
  modelName: string,
): LlamaCppRunningModel | undefined {
  return runningModels.find(item => matchesModelName(item, modelName));
}

function mergeVisibleModels(
  localModels: LlamaCppModel[],
  runningModels: LlamaCppRunningModel[],
): LlamaCppModel[] {
  const modelsByName = new Map(localModels.map(model => [model.name, model]));
  for (const runningModel of runningModels) {
    const modelName = runningModel.name || runningModel.model || '';
    if (!modelName || localModels.some(model => matchesModelName(model, modelName))) continue;
    modelsByName.set(modelName, toModelCardModel(runningModel));
  }
  return Array.from(modelsByName.values());
}

function sameModelOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function matchesModelName(
  model: Pick<LlamaCppModel, 'name' | 'model'>,
  modelName: string,
): boolean {
  return model.name === modelName || model.model === modelName;
}

function toModelCardModel(runningModel: LlamaCppRunningModel): LlamaCppModel {
  return {
    ...runningModel,
    name: runningModel.name || runningModel.model || 'unknown',
    id: runningModel.id || runningModel.name || runningModel.model || 'unknown',
    model: runningModel.model || runningModel.name || 'unknown',
  };
}
