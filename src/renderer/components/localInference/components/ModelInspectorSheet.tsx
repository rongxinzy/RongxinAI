import { Button } from '@shared/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@shared/components/ui/collapsible';
import { Input } from '@shared/components/ui/input';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
} from '@shared/components/ui/input-group';
import { Label } from '@shared/components/ui/label';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@shared/components/ui/select';
import { Separator } from '@shared/components/ui/separator';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@shared/components/ui/sheet';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { cn } from '@shared/lib/utils';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import {
  estimateLlamaCppModelMemory,
  LLAMACPP_AGENT_MIN_CONTEXT_WINDOW,
  LLAMACPP_MEMORY_ESTIMATE_MIB,
  type LlamaCppModel,
  type LlamaCppModelPreference,
  type LlamaCppRunningModel,
  type LlamaCppServiceConfig,
} from '../../../../shared/llamacpp';
import { i18nService } from '../../../services/i18n';
import type { LocalInferenceToastKind } from '../types';
import { formatBytes } from '../utils/progress';
import { ModelInspectorLogsPanel } from './ModelInspectorLogsPanel';
import { formatContextValue, getModelDisplayName } from './ModelRackRow';
import {
  buildInspectorSpecRows,
  formatContextKInput,
  formatResidencyValue,
  getContextPresets,
  getCustomContextError,
  getInitialContextValue,
  getModelInspectorMemoryProjection,
  getModelResidencySelectItems,
  getModelResidencySelectValue,
  getNCpuMoeError,
  isLikelyMoeModel,
  ModelResidencySelectValue,
  parseCustomContextValue,
  parseNCpuMoeValue,
  resolveModelResidency,
  type ModelResidency,
} from './modelInspectorViewModel';

export const ModelInspectorTab = {
  Config: 'config',
  Logs: 'logs',
} as const;
export type ModelInspectorTab = (typeof ModelInspectorTab)[keyof typeof ModelInspectorTab];

const ContextSelectValue = { Custom: 'custom' } as const;
const ContextMode = { Preset: 'preset', Custom: 'custom' } as const;
type ContextMode = (typeof ContextMode)[keyof typeof ContextMode];

type ContextEditorState = {
  contextSize: number;
  mode: ContextMode;
  customContextValue: string;
};

export type ModelInspectorSaveInput = {
  ctxSize?: number;
  nCpuMoe?: { value: number | undefined };
  residency?: ModelResidency;
};

type ModelInspectorSheetProps = {
  open: boolean;
  model: LlamaCppModel | null;
  runningModel?: LlamaCppRunningModel;
  preference?: LlamaCppModelPreference;
  serviceConfig: LlamaCppServiceConfig;
  initialTab?: ModelInspectorTab;
  saving?: boolean;
  onOpenChange: (open: boolean) => void;
  onSavePreferences: (input: ModelInspectorSaveInput) => Promise<boolean>;
  onValidationError: (message: string) => void;
  onNotify?: (message: string, kind: LocalInferenceToastKind, autoDismiss?: boolean) => void;
};

export function ModelInspectorSheet({
  open,
  model,
  runningModel,
  preference,
  serviceConfig,
  initialTab = ModelInspectorTab.Config,
  saving = false,
  onOpenChange,
  onSavePreferences,
  onValidationError,
  onNotify,
}: ModelInspectorSheetProps) {
  const [activeTab, setActiveTab] = useState<ModelInspectorTab>(initialTab);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [contextDraft, setContextDraft] = useState<ContextEditorState | null>(null);
  const [residencyDraft, setResidencyDraft] = useState<ModelResidency | null>(null);
  const [nCpuMoeValue, setNCpuMoeValue] = useState('');

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setAdvancedOpen(false);
    setContextDraft(null);
    setResidencyDraft(null);
  }, [initialTab, model?.name, open]);

  useEffect(() => {
    if (!open) return;
    setNCpuMoeValue(preference?.nCpuMoe === undefined ? '' : String(preference.nCpuMoe));
  }, [model?.name, open, preference?.nCpuMoe]);

  const trainedLimit = model?.trained_context_length ?? model?.details?.context_length;
  const contextPresets = useMemo(() => getContextPresets(trainedLimit), [trainedLimit]);

  if (!model) {
    return <Sheet open={false} onOpenChange={onOpenChange} />;
  }

  const baseContextSize = getInitialContextValue(
    preference?.ctxSize,
    runningModel?.runtime_context_length ?? runningModel?.context_length,
    contextPresets,
    trainedLimit,
  );
  const editorState: ContextEditorState = contextDraft ?? {
    contextSize: baseContextSize,
    mode: contextPresets.includes(baseContextSize) ? ContextMode.Preset : ContextMode.Custom,
    customContextValue: contextPresets.includes(baseContextSize)
      ? ''
      : formatContextKInput(baseContextSize),
  };

  const contextError =
    editorState.mode === ContextMode.Custom
      ? getCustomContextError(
          parseCustomContextValue(editorState.customContextValue),
          editorState.customContextValue,
          trainedLimit,
        )
      : null;

  const isMoe = isLikelyMoeModel(model, preference);
  const nCpuMoeError = isMoe ? getNCpuMoeError(nCpuMoeValue) : null;
  const savedNCpuMoeText = preference?.nCpuMoe === undefined ? '' : String(preference.nCpuMoe);
  const preferenceWithDraft = {
    ...preference,
    ...(contextDraft ? { ctxSize: contextDraft.contextSize } : {}),
    ...(residencyDraft ? { residency: residencyDraft } : {}),
  };

  const memoryProjection = getModelInspectorMemoryProjection({
    contextDraftSize: contextDraft?.contextSize,
    preference: preferenceWithDraft,
    runningModel,
    serviceContextSize: serviceConfig.ctxSize,
  });
  const estimatedMemory = estimateLlamaCppModelMemory({
    modelSizeBytes: model.size,
    contextSize: memoryProjection.contextSize ?? editorState.contextSize,
  });
  const displayVramBytes =
    !memoryProjection.useEstimatedVram && runningModel?.size_vram && runningModel.size_vram > 0
      ? runningModel.size_vram
      : estimatedMemory
        ? estimatedMemory.estimatedVramMiB * LLAMACPP_MEMORY_ESTIMATE_MIB
        : undefined;
  const displayRamBytes = estimatedMemory
    ? estimatedMemory.estimatedSystemMemoryMiB * LLAMACPP_MEMORY_ESTIMATE_MIB
    : undefined;

  const isContextBelowCoworkMin = editorState.contextSize < LLAMACPP_AGENT_MIN_CONTEXT_WINDOW;
  const specRows = buildInspectorSpecRows(model, preference, trainedLimit);

  const handleSave = () => {
    if (editorState.mode === ContextMode.Custom) {
      if (!editorState.customContextValue.trim()) {
        onValidationError(i18nService.t('localInferenceContextInvalid'));
        return;
      }
      if (contextError) {
        onValidationError(contextError);
        return;
      }
    }
    if (nCpuMoeError) {
      onValidationError(nCpuMoeError);
      return;
    }
    const nCpuMoeEdited = isMoe && nCpuMoeValue.trim() !== savedNCpuMoeText;
    void onSavePreferences({
      ...(contextDraft ? { ctxSize: editorState.contextSize } : {}),
      ...(nCpuMoeEdited ? { nCpuMoe: { value: parseNCpuMoeValue(nCpuMoeValue) } } : {}),
      ...(residencyDraft ? { residency: residencyDraft } : {}),
    }).then(saved => {
      if (saved) {
        setContextDraft(null);
        setResidencyDraft(null);
      }
    });
  };

  const residencyItems = getModelResidencySelectItems();

  return (
    <Sheet open={open} onOpenChange={nextOpen => !saving && onOpenChange(nextOpen)}>
      <SheetContent
        side="right"
        className="w-full gap-0 p-0 sm:max-w-lg data-[side=right]:sm:max-w-lg"
      >
        <SheetHeader className="flex h-12 shrink-0 flex-row items-center border-b border-border px-6 pr-12">
          <SheetTitle className="truncate text-base font-semibold" title={model.name}>
            {getModelDisplayName(model.name)}
          </SheetTitle>
        </SheetHeader>

        <div className="shrink-0 border-b border-border px-6 py-2">
          <Tabs value={activeTab} onValueChange={v => setActiveTab(v as ModelInspectorTab)}>
            <TabsList variant="line">
              <TabsTrigger value={ModelInspectorTab.Config}>
                {i18nService.t('localInferenceInspectorTabConfig')}
              </TabsTrigger>
              <TabsTrigger value={ModelInspectorTab.Logs}>
                {i18nService.t('localInferenceInspectorTabLogs')}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        {activeTab === ModelInspectorTab.Config ? (
          <>
            <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-5">
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="model-inspector-context" className="text-sm">
                    {i18nService.t('localInferenceInspectorConfiguredContext')}
                  </Label>
                  <ContextSizeControl
                    id="model-inspector-context"
                    trainedLimit={trainedLimit}
                    editorState={editorState}
                    onEditorStateChange={setContextDraft}
                    disabled={saving}
                  />
                  {contextError ? (
                    <p className="text-xs text-destructive">{contextError}</p>
                  ) : (
                    <p className="font-mono text-xs tabular-nums text-muted-foreground">
                      {i18nService.t('localInferenceInspectorEstimatedVram')}:{' '}
                      <span className="text-foreground">
                        {displayVramBytes ? formatBytes(displayVramBytes) : '—'}
                      </span>
                      {displayRamBytes ? (
                        <>
                          {' · '}
                          {i18nService.t('localInferenceInspectorEstimatedMemory')}:{' '}
                          <span className="text-foreground">{formatBytes(displayRamBytes)}</span>
                        </>
                      ) : null}
                    </p>
                  )}
                  {isContextBelowCoworkMin ? (
                    <p className="text-xs text-warning">
                      {i18nService.t('localInferenceInspectorCoworkEligibleHint')}
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="model-inspector-keep-alive" className="text-sm">
                    {i18nService.t('localInferenceInspectorKeepAlive')}
                  </Label>
                  <Select
                    items={residencyItems}
                    value={getModelResidencySelectValue(preferenceWithDraft)}
                    disabled={saving}
                    onValueChange={nextValue => {
                      if (!nextValue) return;
                      const residency = resolveModelResidency(
                        nextValue as ModelResidencySelectValue,
                      );
                      if (residency) setResidencyDraft(residency);
                    }}
                  >
                    <SelectTrigger id="model-inspector-keep-alive" className="w-full">
                      <SelectValue>{() => formatResidencyValue(preferenceWithDraft)}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {Object.entries(residencyItems).map(([value, label]) => (
                          <SelectItem key={value} value={value}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>

                {runningModel ? (
                  <p className="text-xs text-muted-foreground">
                    {i18nService.t('localInferenceInspectorSaveReloadNote')}
                  </p>
                ) : null}
              </div>

              <Separator />

              <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
                <CollapsibleTrigger
                  render={
                    <button
                      type="button"
                      className="flex w-full cursor-pointer items-center justify-between py-1 text-left text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span>{i18nService.t('localInferenceInspectorAdvancedTitle')}</span>
                      <ChevronRight
                        className={cn(
                          'size-4 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none',
                          advancedOpen && 'rotate-90',
                        )}
                        strokeWidth={1.75}
                      />
                    </button>
                  }
                />
                <CollapsibleContent className="flex flex-col gap-5 pt-4">
                  {isMoe ? (
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="model-inspector-n-cpu-moe" className="text-sm">
                        {i18nService.t('localInferenceNCpuMoeLabel')}
                      </Label>
                      <Input
                        id="model-inspector-n-cpu-moe"
                        type="number"
                        min={0}
                        step={1}
                        value={nCpuMoeValue}
                        disabled={saving}
                        aria-invalid={Boolean(nCpuMoeError)}
                        className="w-32 font-mono tabular-nums"
                        onChange={event => setNCpuMoeValue(event.target.value)}
                      />
                      <p
                        className={cn(
                          'text-xs',
                          nCpuMoeError ? 'text-destructive' : 'text-muted-foreground',
                        )}
                      >
                        {nCpuMoeError || i18nService.t('localInferenceNCpuMoeHint')}
                      </p>
                    </div>
                  ) : null}

                  <div className="flex flex-col gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      {i18nService.t('localInferenceInspectorSpecsTitle')}
                    </span>
                    <dl className="divide-y divide-border border-y border-border">
                      {specRows.map(row => (
                        <div
                          key={row.label}
                          className="flex items-center justify-between gap-4 py-2 text-sm"
                        >
                          <dt className="shrink-0 text-muted-foreground">{row.label}</dt>
                          <dd
                            className="min-w-0 truncate text-right font-mono text-xs tabular-nums text-foreground"
                            title={row.value}
                          >
                            {row.value}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                </CollapsibleContent>
              </Collapsible>
            </div>

            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-6 py-3">
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                onClick={() => onOpenChange(false)}
              >
                {i18nService.t('cancel')}
              </Button>
              <Button type="button" variant="default" disabled={saving} onClick={handleSave}>
                {i18nService.t('save')}
              </Button>
            </div>
          </>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col px-6 py-4">
            <ModelInspectorLogsPanel modelName={model.name} onNotify={onNotify} />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function ContextSizeControl({
  id,
  trainedLimit,
  editorState,
  onEditorStateChange,
  disabled,
}: {
  id: string;
  trainedLimit?: number;
  editorState: ContextEditorState;
  onEditorStateChange: (state: ContextEditorState) => void;
  disabled?: boolean;
}) {
  const contextPresets = useMemo(() => getContextPresets(trainedLimit), [trainedLimit]);
  const { contextSize, customContextValue, mode } = editorState;

  if (mode === ContextMode.Custom) {
    return (
      <InputGroup className="w-full">
        <InputGroupInput
          id={id}
          type="number"
          min={1}
          step={1}
          disabled={disabled}
          value={customContextValue}
          aria-invalid={Boolean(
            getCustomContextError(
              parseCustomContextValue(customContextValue),
              customContextValue,
              trainedLimit,
            ),
          )}
          className="appearance-none text-left font-mono tabular-nums [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          onChange={event => {
            const nextValue = event.target.value;
            const parsed = parseCustomContextValue(nextValue);
            onEditorStateChange({
              ...editorState,
              customContextValue: nextValue,
              ...(getCustomContextError(parsed, nextValue, trainedLimit) || !parsed
                ? {}
                : { contextSize: parsed }),
            });
          }}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupText>K</InputGroupText>
          <InputGroupButton
            size="icon-xs"
            aria-label={i18nService.t('localInferenceConfigureContext')}
            onClick={() => onEditorStateChange({ ...editorState, mode: ContextMode.Preset })}
          >
            <ChevronDown className="size-4" strokeWidth={1.75} />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    );
  }

  return (
    <Select
      value={String(contextSize)}
      disabled={disabled}
      onValueChange={value => {
        if (!value) return;
        if (value === ContextSelectValue.Custom) {
          onEditorStateChange({
            ...editorState,
            mode: ContextMode.Custom,
            customContextValue: formatContextKInput(contextSize),
          });
          return;
        }
        const nextContextSize = Number(value);
        if (Number.isSafeInteger(nextContextSize)) {
          onEditorStateChange({
            contextSize: nextContextSize,
            mode: ContextMode.Preset,
            customContextValue: '',
          });
        }
      }}
    >
      <SelectTrigger id={id} className="w-full font-mono tabular-nums">
        <SelectValue>{() => formatContextValue(contextSize)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {contextPresets.map(preset => (
            <SelectItem key={preset} value={String(preset)}>
              {formatContextValue(preset)}
            </SelectItem>
          ))}
          <SelectItem value={ContextSelectValue.Custom}>
            {i18nService.t('localInferenceContextCustom')}
          </SelectItem>
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
