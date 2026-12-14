import { Button } from '@shared/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@shared/components/ui/dropdown-menu';
import { Spinner } from '@shared/components/ui/spinner';
import { cn } from '@shared/lib/utils';
import {
  AlertCircle,
  AlertTriangle,
  Box,
  Ellipsis,
  Eye,
  MessageSquare,
  RotateCcw,
  ScrollText,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { type ComponentType, type DragEvent, memo } from 'react';

import {
  LLAMACPP_AGENT_MIN_CONTEXT_WINDOW,
  type LlamaCppModel,
  type LlamaCppModelPreference,
  type LlamaCppRunningModel,
} from '../../../../shared/llamacpp';
import { ModelCapabilityStatus, ProviderName } from '../../../../shared/providers';
import { i18nService } from '../../../services/i18n';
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
import type { ModelLoadFailure } from '../types';
import { type LocalModelProvider, resolveLocalModelProvider } from '../utils/modelProvider';
import { formatBytes } from '../utils/progress';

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

export const MODEL_RACK_GRID_COLUMNS_CLASS =
  'grid grid-cols-[minmax(160px,2fr)_80px_72px_minmax(152px,auto)] @3xl/models:grid-cols-[minmax(180px,2fr)_80px_84px_72px_64px_minmax(176px,auto)] items-center gap-3 px-4';

export type ModelRackRowProps = {
  model: LlamaCppModel;
  runningModel?: LlamaCppRunningModel;
  preference?: LlamaCppModelPreference;
  loading: boolean;
  loadingModel: boolean;
  cancellingModelLoad: boolean;
  unloading: boolean;
  dragging: boolean;
  loadFailure?: ModelLoadFailure;
  onLoadModel: (model: LlamaCppModel) => void;
  onCancelModelLoad: (modelName: string) => void;
  onOpenInspector: (model: LlamaCppModel) => void;
  onOpenLaunchLog: (model: LlamaCppModel) => void;
  onUnload: (modelName: string) => void;
  onDelete: (model: LlamaCppModel) => void;
  onChatWithModel?: (model: LlamaCppModel) => void;
  onRetryLowerContext?: (model: LlamaCppModel) => void;
  onDismissLoadFailure?: (modelName: string) => void;
  onDragStart: (event: DragEvent<HTMLDivElement>, modelName: string) => void;
  onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  onDrop: (event: DragEvent<HTMLDivElement>, modelName: string) => void;
  onDragEnd: () => void;
  renderLoadButton?: (
    model: LlamaCppModel,
    props: { disabled: boolean; onClick: () => void },
  ) => React.ReactNode;
};

export const ModelRackRow = memo(function ModelRackRow({
  model,
  runningModel,
  preference,
  loading,
  loadingModel,
  cancellingModelLoad,
  unloading,
  dragging,
  loadFailure,
  onLoadModel,
  onCancelModelLoad,
  onOpenInspector,
  onOpenLaunchLog,
  onUnload,
  onDelete,
  onChatWithModel,
  onRetryLowerContext,
  onDismissLoadFailure,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  renderLoadButton,
}: ModelRackRowProps) {
  const isRunning = Boolean(runningModel);
  const isBusyRow = loadingModel || unloading;
  const buttonsDisabled = loading || unloading;
  const displayName = getModelDisplayName(model.name);
  const provider = resolveLocalModelProvider(model);
  const ProviderIcon = provider ? modelProviderIconMap[provider] : Box;
  const quantization = model.details?.quantization_level?.trim();
  const parameterSize = model.details?.parameter_size?.trim();
  const contextValue = getPreferredContext(model, runningModel, preference);
  const hasVision = Boolean(
    model.mmprojPath || preference?.capabilities?.imageInput === ModelCapabilityStatus.Supported,
  );
  const isCoworkContextTooSmall =
    typeof contextValue === 'number' &&
    contextValue > 0 &&
    contextValue < LLAMACPP_AGENT_MIN_CONTEXT_WINDOW;
  const handleLoadModel = () => onLoadModel(model);

  return (
    <div
      role="row"
      data-local-inference-model-card-frame="true"
      draggable={!isBusyRow}
      onDragStart={event => onDragStart(event, model.name)}
      onDragOver={onDragOver}
      onDrop={event => onDrop(event, model.name)}
      onDragEnd={onDragEnd}
      className={cn('transition-colors duration-150 hover:bg-accent', dragging && 'opacity-50')}
    >
      <div className={cn(MODEL_RACK_GRID_COLUMNS_CLASS, 'min-h-14 py-2.5')}>
        <div role="cell" inert={isBusyRow} className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            data-local-inference-status-dot={isRunning ? 'running' : 'idle'}
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              isRunning ? 'bg-success' : 'bg-muted-foreground/30',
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
              disabled={isBusyRow}
              title={model.name}
              className="block max-w-full cursor-pointer truncate text-left text-sm font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:underline disabled:cursor-default disabled:no-underline"
              onClick={() => onOpenInspector(model)}
            >
              {displayName}
            </button>
            {hasVision || isCoworkContextTooSmall ? (
              <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                {hasVision ? (
                  <span className="inline-flex items-center gap-1">
                    <Eye className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    <span>{i18nService.t('localInferenceVisionSupported')}</span>
                  </span>
                ) : null}
                {isCoworkContextTooSmall ? (
                  <span className="inline-flex items-center gap-1 text-warning">
                    <AlertTriangle
                      className="size-3 shrink-0"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      {i18nService.t('localInferenceCoworkContextWarning')}
                    </span>
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        <div
          role="cell"
          className="hidden whitespace-nowrap text-right font-mono text-xs tabular-nums text-muted-foreground @3xl/models:block"
        >
          {parameterSize || '—'}
        </div>

        <div
          role="cell"
          className="truncate text-right font-mono text-xs tabular-nums text-muted-foreground"
          title={quantization}
        >
          {quantization || '—'}
        </div>

        <div
          role="cell"
          className="text-right font-mono text-xs tabular-nums text-muted-foreground"
        >
          {model.size ? formatBytes(model.size) : '—'}
        </div>

        <div
          role="cell"
          className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground @3xl/models:block"
        >
          {contextValue ? formatContextValue(contextValue) : '—'}
        </div>

        <div role="cell" className="flex items-center justify-end gap-1.5">
          {loadingModel ? (
            <>
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <Spinner
                  className="size-3.5"
                  aria-label={i18nService.t('localInferenceModelLoading')}
                />
                <span>{i18nService.t('localInferenceModelLoading')}</span>
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => onOpenLaunchLog(model)}
              >
                {i18nService.t('localInferenceModelLaunchLogAction')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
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
            </>
          ) : unloading ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <Spinner
                className="size-3.5"
                aria-label={i18nService.t('localInferenceModelUnloading')}
              />
              <span>{i18nService.t('localInferenceModelUnloading')}</span>
            </span>
          ) : (
            <>
              {isRunning ? (
                <>
                  {onChatWithModel ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={buttonsDisabled}
                      onClick={() => onChatWithModel(model)}
                    >
                      <MessageSquare
                        data-icon="inline-start"
                        className="size-3.5"
                        strokeWidth={1.75}
                      />
                      {i18nService.t('localInferenceGoToChat')}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={buttonsDisabled}
                    data-local-inference-model-action-button="true"
                    onClick={() => onUnload(model.name)}
                  >
                    {i18nService.t('localInferenceUnload')}
                  </Button>
                </>
              ) : renderLoadButton ? (
                renderLoadButton(model, { disabled: buttonsDisabled, onClick: handleLoadModel })
              ) : (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={buttonsDisabled}
                  data-local-inference-model-action-button="true"
                  onClick={handleLoadModel}
                >
                  {i18nService.t('localInferenceLoad')}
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
                    <SlidersHorizontal className="size-4" strokeWidth={1.75} />
                    {i18nService.t('localInferenceConfigureModel')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onOpenLaunchLog(model)}>
                    <ScrollText className="size-4" strokeWidth={1.75} />
                    {i18nService.t('localInferenceViewLogs')}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    data-local-inference-delete-button="true"
                    onClick={() => onDelete(model)}
                  >
                    <Trash2 className="size-4" strokeWidth={1.75} />
                    {i18nService.t(isRunning ? 'localInferenceUnloadAndDelete' : 'delete')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
        </div>
      </div>

      {loadFailure ? (
        <div
          role="alert"
          data-local-inference-load-failure="true"
          className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-4 py-2 text-xs"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2 text-destructive">
            <AlertCircle className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="truncate" title={loadFailure.message}>
              {loadFailure.message}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenLaunchLog(model)}>
              {i18nService.t('localInferenceViewLogs')}
            </Button>
            {loadFailure.canLowerContext && onRetryLowerContext ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={loading}
                onClick={() => onRetryLowerContext(model)}
              >
                <RotateCcw data-icon="inline-start" className="size-3.5" strokeWidth={1.75} />
                {i18nService.t('localInferenceLoadFailedRetryLowerCtx')}
              </Button>
            ) : null}
            {onDismissLoadFailure ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={i18nService.t('localInferenceLoadFailedDismiss')}
                onClick={() => onDismissLoadFailure(model.name)}
              >
                <X className="size-3.5" strokeWidth={1.75} />
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
});

export function getModelDisplayName(name: string): string {
  return name
    .replace(/\.gguf$/i, '')
    .replace(/[-_.\s]?gguf$/i, '')
    .trim();
}

export function getPreferredContext(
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

export function formatContextValue(value: number): string {
  if (value >= 1024) {
    const normalized = value / 1024;
    const display = Number.isInteger(normalized) ? normalized.toString() : normalized.toFixed(1);
    return `${display}K`;
  }
  return String(value);
}
