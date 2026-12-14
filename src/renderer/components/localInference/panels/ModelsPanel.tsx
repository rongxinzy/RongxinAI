import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import { DestructiveConfirmDialog } from '@shared/components/ui/destructive-confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@shared/components/ui/dropdown-menu';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@shared/components/ui/empty';
import { Spinner } from '@shared/components/ui/spinner';
import { cn } from '@shared/lib/utils';
import {
  ArrowRight,
  Box,
  Clock3,
  Ellipsis,
  FilePlus2,
  PanelRightOpen,
  ScrollText,
  Trash2,
} from 'lucide-react';
import {
  type ComponentType,
  type DragEvent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';

import type {
  LlamaCppModel,
  LlamaCppModelPreference,
  LlamaCppModelPreferences,
  LlamaCppRunningModel,
  LlamaCppStatusSnapshot,
} from '../../../../shared/llamacpp';
import type { MarketplaceHardwareProfile } from '../../../../shared/marketplace/scoring';
import { ProviderName } from '../../../../shared/providers';
import { i18nService } from '../../../services/i18n';
import { ListPagination } from '../../common/ListPagination';
import {
  AnthropicIcon,
  DeepSeekIcon,
  GeminiIcon,
  MiniMaxIcon,
  MoonshotIcon,
  OpenAIIcon,
  QianfanIcon,
  QwenIcon,
  StepfunIcon,
  VolcengineIcon,
  XiaomiIcon,
  ZhipuIcon,
} from '../../icons/providers';
import { HardwareTelemetryStrip } from '../components/HardwareTelemetryStrip';
import {
  readLocalModelOrder,
  reconcileLocalModelOrder,
  reorderLocalModelOrder,
  writeLocalModelOrder,
} from '../utils/modelOrder';
import { type LocalModelProvider, resolveLocalModelProvider } from '../utils/modelProvider';
import { formatBytes, formatDate } from '../utils/progress';

const modelProviderIconMap = {
  [ProviderName.Anthropic]: AnthropicIcon,
  [ProviderName.DeepSeek]: DeepSeekIcon,
  [ProviderName.Gemini]: GeminiIcon,
  [ProviderName.Minimax]: MiniMaxIcon,
  [ProviderName.Moonshot]: MoonshotIcon,
  [ProviderName.OpenAI]: OpenAIIcon,
  [ProviderName.Qianfan]: QianfanIcon,
  [ProviderName.Qwen]: QwenIcon,
  [ProviderName.StepFun]: StepfunIcon,
  [ProviderName.Volcengine]: VolcengineIcon,
  [ProviderName.Xiaomi]: XiaomiIcon,
  [ProviderName.Zhipu]: ZhipuIcon,
} satisfies Record<LocalModelProvider, ComponentType<{ className?: string }>>;

const MODEL_PAGE_SIZE = 16;
const MODEL_PAGE_SIZE_WITH_LOG = 8;

const rackGridColumnsClass =
  'grid grid-cols-[minmax(180px,2fr)_88px_84px_minmax(128px,auto)] md:grid-cols-[minmax(200px,2fr)_72px_92px_84px_72px_minmax(136px,auto)] items-center gap-3 px-3';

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
  onLoadModel: (model: LlamaCppModel) => void;
  onCancelModelLoad: (modelName: string) => void;
  onUnload: (modelName: string) => void;
  onDelete: (modelName: string) => void;
  onOpenInspector?: (model: LlamaCppModel) => void;
  onOpenMarketplace?: () => void;
  onOpenLaunchLog?: (model: LlamaCppModel) => void;
  onOpenLibrarySettings?: () => void;
  onOpenMemorySettings?: () => void;
  onOpenRuntimeSettings?: () => void;
  onImportModelFiles?: () => void;
  renderLoadButton?: (
    model: LlamaCppModel,
    props: { disabled: boolean; onClick: () => void },
  ) => React.ReactNode;
  showRegisteredModelsTitle?: boolean;
  logPanelVisible?: boolean;
  logPanelModelName?: string | null;
};

type ModelRackEntry = {
  model: LlamaCppModel;
  runningModel?: LlamaCppRunningModel;
};

type ModelRackRowProps = {
  model: LlamaCppModel;
  runningModel?: LlamaCppRunningModel;
  preference?: LlamaCppModelPreference;
  loading: boolean;
  loadingModel: boolean;
  cancellingModelLoad: boolean;
  unloading: boolean;
  dragging: boolean;
  onLoadModel: (model: LlamaCppModel) => void;
  onCancelModelLoad: (modelName: string) => void;
  onOpenInspector: (model: LlamaCppModel) => void;
  onUnload: (modelName: string) => void;
  onDelete: (model: LlamaCppModel) => void;
  onDragStart: (event: DragEvent<HTMLDivElement>, modelName: string) => void;
  onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  onDrop: (event: DragEvent<HTMLDivElement>, modelName: string) => void;
  onDragEnd: () => void;
  renderLoadButton?: (
    model: LlamaCppModel,
    props: { disabled: boolean; onClick: () => void },
  ) => React.ReactNode;
  onOpenLaunchLog: (model: LlamaCppModel) => void;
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
  onLoadModel,
  onCancelModelLoad,
  onUnload,
  onDelete,
  onOpenInspector,
  onOpenMarketplace,
  onOpenLaunchLog,
  onOpenLibrarySettings,
  onOpenMemorySettings,
  onOpenRuntimeSettings,
  onImportModelFiles,
  renderLoadButton,
  showRegisteredModelsTitle = true,
  logPanelVisible = false,
  logPanelModelName = null,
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
    () =>
      rackEntries.filter((entry): entry is Required<ModelRackEntry> => Boolean(entry.runningModel)),
    [rackEntries],
  );

  const modelsPerPage = logPanelVisible ? MODEL_PAGE_SIZE_WITH_LOG : MODEL_PAGE_SIZE;
  const totalModelPages = Math.max(1, Math.ceil(rackEntries.length / modelsPerPage));
  const currentModelPage = Math.min(modelPage, totalModelPages);
  const visibleRackEntries = rackEntries.slice(
    (currentModelPage - 1) * modelsPerPage,
    currentModelPage * modelsPerPage,
  );

  useEffect(() => {
    if (!logPanelModelName) return;
    const anchorIndex = rackEntries.findIndex(({ model }) => model.name === logPanelModelName);
    if (anchorIndex >= 0) {
      setModelPage(Math.floor(anchorIndex / modelsPerPage) + 1);
    }
  }, [logPanelModelName, modelsPerPage, rackEntries]);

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
    ? i18nService.t('localInferenceDeleteRunningBlocked')
    : i18nService
        .t('localInferenceDeleteConfirmMessage')
        .replace('{name}', pendingDeleteDisplayName);
  const pendingDeleteBusy =
    loading || (!!pendingDeleteModel && unloadingModelName === pendingDeleteModel.name);

  const handleConfirmDelete = () => {
    if (!pendingDeleteModel || pendingDeleteRunningModel) return;
    const modelName = pendingDeleteModel.name;
    setPendingDeleteModel(null);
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

  return (
    <div className="flex flex-col gap-5">
      <HardwareTelemetryStrip
        status={status}
        hardwareSummary={hardwareSummary}
        hardwareSummaryReady={hardwareSummaryReady}
        runningModels={runningModels}
        onOpenLibrarySettings={onOpenLibrarySettings}
        onOpenMemorySettings={onOpenMemorySettings}
        onOpenRuntimeSettings={onOpenRuntimeSettings}
      />

      {rackEntries.length > 0 ? (
        <>
          <section
            aria-label={i18nService.t('localInferenceStatus_running')}
            className="flex flex-col gap-2"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span>{i18nService.t('localInferenceStatus_running')}</span>
                <span className="font-mono tabular-nums">({activeEntries.length})</span>
              </span>
            </div>
            <div
              data-local-inference-active-slots="true"
              className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card"
            >
              {activeEntries.length > 0 ? (
                activeEntries.map(({ model, runningModel }) => {
                  const displayName = getModelDisplayName(model.name);
                  const quantization = model.details?.quantization_level?.trim();
                  const contextValue = getPreferredContext(
                    model,
                    runningModel,
                    modelPreferences[model.name],
                  );
                  const footprintBytes =
                    runningModel.size_vram && runningModel.size_vram > 0
                      ? runningModel.size_vram
                      : model.size;
                  const unloading = unloadingModelName === model.name;
                  const buttonsDisabled = loading || unloading;

                  return (
                    <div
                      key={model.name}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <span
                          aria-hidden="true"
                          className="size-1.5 shrink-0 rounded-full bg-primary"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium text-foreground">
                              {displayName}
                            </span>
                            {quantization ? (
                              <Badge variant="outline" className="font-mono text-xs font-normal">
                                {quantization}
                              </Badge>
                            ) : null}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs font-mono tabular-nums text-muted-foreground">
                            {footprintBytes ? <span>{formatBytes(footprintBytes)}</span> : null}
                            {footprintBytes && contextValue ? (
                              <span aria-hidden="true">·</span>
                            ) : null}
                            {contextValue ? (
                              <span>
                                {formatContextValue(contextValue)}{' '}
                                {i18nService.t('localInferenceContextShort')}
                              </span>
                            ) : null}
                            {model.details?.parameter_size ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{model.details.parameter_size}</span>
                              </>
                            ) : null}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={buttonsDisabled}
                          onClick={() => openInspector(model)}
                        >
                          <PanelRightOpen
                            className="size-4"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                          <span>{i18nService.t('localInferenceOpenInspector')}</span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={buttonsDisabled}
                          data-local-inference-unload-button="true"
                          onClick={() => onUnload(model.name)}
                        >
                          {unloading ? (
                            <Spinner
                              className="size-3.5"
                              aria-label={i18nService.t('localInferenceModelClosing')}
                            />
                          ) : null}
                          <span>
                            {i18nService.t(unloading ? 'localInferenceModelClosing' : 'close')}
                          </span>
                        </Button>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="px-4 py-3 text-xs text-muted-foreground">
                  {i18nService.t('localInferenceEmptyChat')}
                </div>
              )}
            </div>
          </section>

          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-3 text-xs font-semibold text-muted-foreground">
              {showRegisteredModelsTitle ? (
                <h2 className="text-xs font-semibold text-muted-foreground">
                  {i18nService.t('localInferenceRegisteredModels')}{' '}
                  <span className="font-mono tabular-nums">({rackEntries.length})</span>
                </h2>
              ) : (
                <span className="inline-flex items-center gap-1.5">
                  <span>{i18nService.t('localInferenceRegisteredModels')}</span>
                  <span className="font-mono tabular-nums">({rackEntries.length})</span>
                </span>
              )}
              {onImportModelFiles ? (
                <Button
                  type="button"
                  variant="outline"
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
              aria-label={i18nService.t('localInferenceRegisteredModels')}
              data-local-inference-model-rack="true"
              className="overflow-hidden rounded-xl border border-border bg-background"
            >
              <div
                role="row"
                className={cn(
                  rackGridColumnsClass,
                  'border-b border-border bg-surface py-2 text-xs font-medium text-muted-foreground',
                )}
              >
                <div role="columnheader">{i18nService.t('localInferenceModel')}</div>
                <div role="columnheader" className="hidden text-right md:block">
                  {i18nService.t('localInferenceInspectorOverview')}
                </div>
                <div role="columnheader" className="text-right">
                  {i18nService.t('localInferenceQuantization')}
                </div>
                <div role="columnheader" className="text-right">
                  {i18nService.t('localInferenceSize')}
                </div>
                <div role="columnheader" className="hidden text-right md:block">
                  {i18nService.t('localInferenceContextShort')}
                </div>
                <div role="columnheader" className="text-right">
                  {i18nService.t('managedMemoryColumnActions')}
                </div>
              </div>

              <div role="rowgroup" className="divide-y divide-border">
                {visibleRackEntries.map(({ model, runningModel }) => (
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
                    onLoadModel={onLoadModel}
                    onCancelModelLoad={onCancelModelLoad}
                    onOpenInspector={openInspector}
                    onUnload={onUnload}
                    onDelete={setPendingDeleteModel}
                    onDragStart={handleRowDragStart}
                    onDragOver={preventRowDragOver}
                    onDrop={handleRowDrop}
                    onDragEnd={handleRowDragEnd}
                    renderLoadButton={renderLoadButton}
                    onOpenLaunchLog={openLaunchLog}
                  />
                ))}
              </div>
            </div>

            <ListPagination
              page={currentModelPage}
              totalPages={totalModelPages}
              onPageChange={setModelPage}
              className="pt-1"
            />
          </section>
        </>
      ) : (
        <Empty className="theme-scene-model-empty mx-auto min-h-80 w-full max-w-[800px]">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Box className="size-5" strokeWidth={1.75} />
            </EmptyMedia>
            <EmptyTitle className="theme-scene-model-empty-title">
              {i18nService.t('localInferenceLocalModelsEmptyTitle')}
            </EmptyTitle>
            <EmptyDescription>
              {i18nService.t('localInferenceLocalModelsEmptyDescription')}
            </EmptyDescription>
          </EmptyHeader>
          {onOpenMarketplace || onImportModelFiles ? (
            <EmptyContent>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {onImportModelFiles ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={loading}
                    onClick={onImportModelFiles}
                  >
                    <FilePlus2 data-icon="inline-start" className="size-4" strokeWidth={1.75} />
                    {i18nService.t('localInferenceImportModels')}
                  </Button>
                ) : null}
                {onOpenMarketplace ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-w-28"
                    onClick={onOpenMarketplace}
                  >
                    {i18nService.t('localInferenceLocalModelsEmptyAction')}
                    <ArrowRight data-icon="inline-end" className="size-4" strokeWidth={1.75} />
                  </Button>
                ) : null}
              </div>
            </EmptyContent>
          ) : null}
        </Empty>
      )}

      {pendingDeleteModel ? (
        <DestructiveConfirmDialog
          open
          title={i18nService.t('confirmDelete')}
          description={deleteConfirmationMessage}
          cancelLabel={i18nService.t('cancel')}
          confirmLabel={i18nService.t('delete')}
          confirmDisabled={pendingDeleteBusy || Boolean(pendingDeleteRunningModel)}
          onCancel={() => setPendingDeleteModel(null)}
          onConfirm={handleConfirmDelete}
        />
      ) : null}
    </div>
  );
}

const ModelRackRow = memo(function ModelRackRow({
  model,
  runningModel,
  preference,
  loading,
  loadingModel,
  cancellingModelLoad,
  unloading,
  dragging,
  onLoadModel,
  onCancelModelLoad,
  onOpenInspector,
  onUnload,
  onDelete,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  renderLoadButton,
  onOpenLaunchLog,
}: ModelRackRowProps) {
  const isRunning = Boolean(runningModel);
  const buttonsDisabled = loading || unloading;
  const displayName = getModelDisplayName(model.name);
  const provider = resolveLocalModelProvider(model);
  const ProviderIcon = provider ? modelProviderIconMap[provider] : Box;
  const quantization = model.details?.quantization_level?.trim();
  const parameterSize = model.details?.parameter_size?.trim();
  const contextValue = getPreferredContext(model, runningModel, preference);
  const modifiedDate = model.modified_at ? formatModelDate(model.modified_at) : null;
  const handleLoadModel = () => onLoadModel(model);

  return (
    <div
      role="row"
      data-local-inference-model-card-frame="true"
      draggable={!loadingModel && !unloading}
      onDragStart={event => onDragStart(event, model.name)}
      onDragOver={onDragOver}
      onDrop={event => onDrop(event, model.name)}
      onDragEnd={onDragEnd}
      className={cn(
        rackGridColumnsClass,
        'relative min-h-14 py-2.5 transition-colors duration-150 hover:bg-accent',
        dragging && 'opacity-50',
      )}
    >
      {loadingModel || unloading ? (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-end gap-2 bg-background/95 px-3">
          <Button
            type="button"
            disabled
            size="sm"
            variant={unloading ? 'destructive' : 'secondary'}
            data-local-inference-unload-button={unloading ? 'true' : undefined}
          >
            <Spinner
              aria-label={i18nService.t(
                unloading ? 'localInferenceModelClosing' : 'localInferenceModelLoading',
              )}
              data-icon="inline-start"
              className="[animation-duration:2s]"
            />
            <span>
              {i18nService.t(
                unloading ? 'localInferenceModelClosing' : 'localInferenceModelLoading',
              )}
            </span>
          </Button>
          {loadingModel ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="pointer-events-auto"
              onClick={() => onOpenLaunchLog(model)}
            >
              <ScrollText data-icon="inline-start" className="size-4" strokeWidth={1.75} />
              {i18nService.t('localInferenceModelLaunchLogAction')}
            </Button>
          ) : null}
          {loadingModel ? (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              className="pointer-events-auto"
              disabled={cancellingModelLoad}
              data-local-inference-cancel-load-button="true"
              onClick={() => onCancelModelLoad(model.name)}
            >
              {i18nService.t(
                cancellingModelLoad
                  ? 'localInferenceModelCancelling'
                  : 'localInferenceCancelModelLoad',
              )}
            </Button>
          ) : null}
        </div>
      ) : null}

      <div role="cell" className="flex min-w-0 items-center gap-2.5">
        <span
          aria-hidden="true"
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            isRunning ? 'bg-primary' : 'bg-muted-foreground/30',
          )}
        />
        <span
          aria-hidden="true"
          className="flex size-7 shrink-0 items-center justify-center rounded-md bg-accent text-foreground"
        >
          <ProviderIcon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <button
            type="button"
            className="block max-w-full truncate text-left text-sm font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:underline"
            onClick={() => onOpenInspector(model)}
          >
            {displayName}
          </button>
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {provider ? <span className="truncate">{provider}</span> : null}
            {provider && modifiedDate ? <span aria-hidden="true">·</span> : null}
            {modifiedDate ? (
              <span className="inline-flex shrink-0 items-center gap-1 font-mono tabular-nums">
                <Clock3 aria-hidden="true" className="size-3 shrink-0" strokeWidth={1.75} />
                <span>{modifiedDate}</span>
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div
        role="cell"
        className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block"
      >
        {parameterSize || '—'}
      </div>

      <div role="cell" className="text-right font-mono text-xs tabular-nums">
        {quantization ? (
          <Badge variant="outline" className="font-mono text-xs font-normal">
            {quantization}
          </Badge>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </div>

      <div role="cell" className="text-right font-mono text-xs tabular-nums text-muted-foreground">
        {model.size ? formatBytes(model.size) : '—'}
      </div>

      <div
        role="cell"
        className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block"
      >
        {contextValue ? formatContextValue(contextValue) : '—'}
      </div>

      <div role="cell" className="flex items-center justify-end gap-1">
        {loadingModel ? null : isRunning ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-w-16"
            disabled={buttonsDisabled}
            data-local-inference-model-action-button="true"
            data-local-inference-unload-button="true"
            onClick={() => onUnload(model.name)}
          >
            {i18nService.t('close')}
          </Button>
        ) : renderLoadButton ? (
          renderLoadButton(model, { disabled: buttonsDisabled, onClick: handleLoadModel })
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-w-16"
            disabled={buttonsDisabled}
            data-local-inference-model-action-button="true"
            onClick={handleLoadModel}
          >
            {i18nService.t('start')}
          </Button>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={buttonsDisabled}
                aria-label={i18nService.t('coworkSessionActions')}
                title={i18nService.t('coworkSessionActions')}
                data-local-inference-model-actions-button="true"
              >
                <Ellipsis className="size-4" strokeWidth={1.75} />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="min-w-44">
            <DropdownMenuItem onClick={() => onOpenInspector(model)}>
              <PanelRightOpen className="size-4" strokeWidth={1.75} />
              {i18nService.t('localInferenceOpenInspector')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onOpenLaunchLog(model)}>
              <ScrollText className="size-4" strokeWidth={1.75} />
              {i18nService.t('localInferenceModelLaunchLogs')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              data-local-inference-delete-button="true"
              onClick={() => onDelete(model)}
            >
              <Trash2 className="size-4" strokeWidth={1.75} />
              {i18nService.t('delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
});

function getModelDisplayName(name: string): string {
  return name
    .replace(/\.gguf$/i, '')
    .replace(/[-_.\s]?gguf$/i, '')
    .trim();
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

function getPreferredContext(
  model: LlamaCppModel,
  runningModel?: LlamaCppRunningModel,
  preference?: LlamaCppModelPreference,
): number | undefined {
  return (
    runningModel?.runtime_context_length ??
    preference?.ctxSize ??
    model.runtime_context_length ??
    model.trained_context_length ??
    model.details?.context_length
  );
}

function formatContextValue(value: number): string {
  if (value >= 1024) {
    const normalized = value / 1024;
    const display = Number.isInteger(normalized) ? normalized.toString() : normalized.toFixed(1);
    return `${display}K`;
  }
  return String(value);
}

function formatModelDate(value: string): string {
  const isoDateMatch = value.match(/^\d{4}-\d{2}-\d{2}/);
  if (isoDateMatch) return isoDateMatch[0];

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return formatDate(value);

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
