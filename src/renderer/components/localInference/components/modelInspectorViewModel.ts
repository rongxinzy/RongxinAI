import {
  LlamaCppModelResidencyMode,
  type LlamaCppModel,
  type LlamaCppModelPreference,
  type LlamaCppRunningModel,
} from '../../../../shared/llamacpp';
import { ModelCapabilityStatus } from '../../../../shared/providers';
import { i18nService } from '../../../services/i18n';
import { formatBytes } from '../utils/progress';

const MODEL_INSPECTOR_CONTEXT_MIN = 4 * 1024;
export const MODEL_INSPECTOR_CONTEXT_MAX = 128 * 1024;
const CONTEXT_DEFAULT_VALUE = 32768;
const TOKENS_PER_K = 1024;
const CONTEXT_PRESETS = [4096, 8192, 16384, 32768, 65536, 131072] as const;

const MOE_MODEL_PATTERN =
  /moe|mixtral|deepseek2|gpt[-_]?oss|(?:^|[-_.\s])a\d+(?:\.\d+)?b(?=$|[-_.\s])|(?:^|[-_.\s/])(qwen[-_.]?4|minicpm[-_.]?5|gemma[-_.]?4[-_.]?26b[-_.]?a4b|glm[-_.]?4\.7[-_.]?flash|qwen[-_.]?3[-_.]?coder[-_.]?30b[-_.]?a3b)/i;

export const ModelResidencySelectValue = {
  FiveMinutes: '5',
  ThirtyMinutes: '30',
  OneHour: '60',
  Forever: 'forever',
} as const;
export type ModelResidencySelectValue =
  (typeof ModelResidencySelectValue)[keyof typeof ModelResidencySelectValue];

export type ModelResidency = NonNullable<LlamaCppModelPreference['residency']>;

export function formatModelInspectorContext(value?: number): string | undefined {
  if (!value || !Number.isFinite(value) || value <= 0) return undefined;
  const normalized = value / TOKENS_PER_K;
  const display = Number.isInteger(normalized) ? String(normalized) : normalized.toFixed(1);
  return `${display}K`;
}

export function getModelInspectorContextLimit(model: LlamaCppModel): number {
  const trainedLimit = model.trained_context_length ?? model.details?.context_length;
  if (!trainedLimit || !Number.isFinite(trainedLimit) || trainedLimit <= 0) {
    return MODEL_INSPECTOR_CONTEXT_MAX;
  }
  return Math.min(MODEL_INSPECTOR_CONTEXT_MAX, trainedLimit);
}

export function getModelInspectorContextValue(input: {
  model: LlamaCppModel;
  preference?: LlamaCppModelPreference;
  runningModel?: LlamaCppRunningModel;
}): number {
  const { model, preference, runningModel } = input;
  const candidate =
    preference?.ctxSize ??
    runningModel?.runtime_context_length ??
    runningModel?.context_length ??
    model.effective_options?.ctxSize ??
    model.runtime_context_length ??
    model.trained_context_length ??
    model.details?.context_length;
  const contextLimit = getModelInspectorContextLimit(model);

  if (!candidate || !Number.isFinite(candidate) || candidate <= 0) {
    return Math.min(32 * TOKENS_PER_K, contextLimit);
  }
  return Math.max(MODEL_INSPECTOR_CONTEXT_MIN, Math.min(candidate, contextLimit));
}

export function getModelInspectorMemoryProjection(input: {
  contextDraftSize?: number;
  preference?: LlamaCppModelPreference;
  runningModel?: LlamaCppRunningModel;
  serviceContextSize?: string;
}): { contextSize?: number; useEstimatedVram: boolean } {
  const { contextDraftSize, preference, runningModel, serviceContextSize } = input;
  return {
    contextSize:
      contextDraftSize ??
      runningModel?.runtime_context_length ??
      runningModel?.context_length ??
      preference?.ctxSize ??
      (serviceContextSize ? Number(serviceContextSize) : undefined),
    useEstimatedVram: contextDraftSize !== undefined,
  };
}

export function parseModelInspectorContextK(
  value: string,
  contextLimit: number,
): number | undefined {
  const parsedK = Number(value.trim());
  if (!Number.isFinite(parsedK) || !Number.isInteger(parsedK)) return undefined;
  const contextSize = parsedK * TOKENS_PER_K;
  if (contextSize < MODEL_INSPECTOR_CONTEXT_MIN || contextSize > contextLimit) return undefined;
  return contextSize;
}

export function isLikelyMoeModel(
  model: LlamaCppModel,
  preference?: LlamaCppModelPreference,
): boolean {
  if (preference?.nCpuMoe !== undefined) return true;
  const haystack = [model.name, model.details?.family, model.details?.parameter_size]
    .filter(Boolean)
    .join(' ');
  return MOE_MODEL_PATTERN.test(haystack);
}

export function getContextPresets(trainedLimit?: number): readonly number[] {
  const limit = trainedLimit ?? MODEL_INSPECTOR_CONTEXT_MAX;
  const presets = CONTEXT_PRESETS.filter(preset => preset <= limit);
  return presets.length > 0 ? presets : [Math.max(1, limit)];
}

export function getNextLowerContextPreset(
  currentContext: number | undefined,
  trainedLimit?: number,
): number | undefined {
  const presets = getContextPresets(trainedLimit);
  const baseline = currentContext ?? CONTEXT_DEFAULT_VALUE;
  for (let index = presets.length - 1; index >= 0; index -= 1) {
    if (presets[index] < baseline) return presets[index];
  }
  return undefined;
}

export function getInitialContextValue(
  preferredContextSize: number | undefined,
  fallbackContextSize: number | undefined,
  contextPresets: readonly number[],
  trainedLimit?: number,
): number {
  const candidate = preferredContextSize ?? fallbackContextSize;
  if (
    candidate !== undefined &&
    Number.isInteger(candidate) &&
    candidate > 0 &&
    (!trainedLimit || candidate <= trainedLimit)
  ) {
    return candidate;
  }
  const nearestCandidate = candidate ?? CONTEXT_DEFAULT_VALUE;
  return contextPresets.reduce((closest, preset) =>
    Math.abs(preset - nearestCandidate) < Math.abs(closest - nearestCandidate) ? preset : closest,
  );
}

export function formatContextKInput(value: number): string {
  return String(Number((value / TOKENS_PER_K).toFixed(2)));
}

export function parseCustomContextValue(value: string | null): number | undefined {
  if (!value?.trim()) return undefined;
  const parsedK = Number(value.trim());
  return Number.isFinite(parsedK) ? Math.round(parsedK * TOKENS_PER_K) : undefined;
}

export function getCustomContextError(
  parsedValue: number | undefined,
  rawValue: string | null,
  trainedLimit?: number,
): string | null {
  if (rawValue === null || !rawValue.trim()) return null;
  if (parsedValue === undefined || !Number.isInteger(parsedValue) || parsedValue <= 0) {
    return i18nService.t('localInferenceContextInvalid');
  }
  if (trainedLimit && parsedValue > trainedLimit) {
    return i18nService
      .t('localInferenceLaunchContextExceedsTrainingLimit')
      .replace('{requested}', String(parsedValue))
      .replace('{trained}', String(trainedLimit));
  }
  return null;
}

export function parseNCpuMoeValue(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

export function getNCpuMoeError(value: string): string | null {
  if (!value.trim()) return null;
  return parseNCpuMoeValue(value) === undefined
    ? i18nService.t('localInferenceNCpuMoeInvalid')
    : null;
}

export function getModelResidencySelectItems(): Record<ModelResidencySelectValue, string> {
  return {
    [ModelResidencySelectValue.FiveMinutes]: i18nService.t('localInferenceResidencyFiveMinutes'),
    [ModelResidencySelectValue.ThirtyMinutes]: i18nService.t(
      'localInferenceResidencyThirtyMinutes',
    ),
    [ModelResidencySelectValue.OneHour]: i18nService.t('localInferenceResidencyOneHour'),
    [ModelResidencySelectValue.Forever]: i18nService.t('localInferenceResidencyForever'),
  };
}

export function getModelResidencySelectValue(
  preference: LlamaCppModelPreference | undefined,
): ModelResidencySelectValue {
  if (preference?.residency?.mode === LlamaCppModelResidencyMode.Forever) {
    return ModelResidencySelectValue.Forever;
  }
  switch (preference?.residency?.idleMinutes ?? 30) {
    case 5:
      return ModelResidencySelectValue.FiveMinutes;
    case 60:
      return ModelResidencySelectValue.OneHour;
    default:
      return ModelResidencySelectValue.ThirtyMinutes;
  }
}

export function resolveModelResidency(value: ModelResidencySelectValue): ModelResidency | null {
  if (value === ModelResidencySelectValue.Forever) {
    return { mode: LlamaCppModelResidencyMode.Forever };
  }
  const minutesByValue = {
    [ModelResidencySelectValue.FiveMinutes]: 5,
    [ModelResidencySelectValue.ThirtyMinutes]: 30,
    [ModelResidencySelectValue.OneHour]: 60,
  } as const;
  const idleMinutes = minutesByValue[value as keyof typeof minutesByValue];
  return idleMinutes === undefined ? null : { mode: LlamaCppModelResidencyMode.Timed, idleMinutes };
}

export function formatResidencyValue(preference: LlamaCppModelPreference | undefined): string {
  if (preference?.residency?.mode === LlamaCppModelResidencyMode.Forever) {
    return i18nService.t('localInferenceResidencyForever');
  }
  const idleMinutes = preference?.residency?.idleMinutes ?? 30;
  if (idleMinutes === 0) {
    return i18nService.t('localInferenceResidencyImmediate');
  }
  if (idleMinutes === 60) {
    return i18nService.t('localInferenceResidencyOneHour');
  }
  return i18nService.t('localInferenceResidencyThirtyMinutes').replace('30', String(idleMinutes));
}

export function buildInspectorSpecRows(
  model: LlamaCppModel,
  preference: LlamaCppModelPreference | undefined,
  trainedLimit: number | undefined,
): Array<{ label: string; value: string }> {
  const unavailable = i18nService.t('localInferenceInspectorUnavailable');
  const hasVision = Boolean(
    model.mmprojPath || preference?.capabilities?.imageInput === ModelCapabilityStatus.Supported,
  );
  return [
    {
      label: i18nService.t('localInferenceQuantization'),
      value: model.details?.quantization_level || unavailable,
    },
    {
      label: i18nService.t('localInferenceStorageUsage'),
      value: model.size ? formatBytes(model.size) : unavailable,
    },
    {
      label: i18nService.t('localInferenceInspectorTrainedContext'),
      value: trainedLimit
        ? (formatModelInspectorContext(trainedLimit) ?? unavailable)
        : unavailable,
    },
    {
      label: i18nService.t('localInferenceVisionSupported'),
      value: i18nService.t(hasVision ? 'capabilitySupported' : 'capabilityUnsupported'),
    },
    {
      label: i18nService.t('capabilityToolCalling'),
      value: getInspectorCapabilityValue(preference?.capabilities?.toolCalling),
    },
    ...(model.path
      ? [{ label: i18nService.t('localInferenceInspectorFilePath'), value: model.path }]
      : []),
  ];
}

function getInspectorCapabilityValue(value?: ModelCapabilityStatus): string {
  switch (value) {
    case ModelCapabilityStatus.Supported:
      return i18nService.t('capabilitySupported');
    case ModelCapabilityStatus.Unsupported:
      return i18nService.t('capabilityUnsupported');
    default:
      return i18nService.t('capabilityUnknown');
  }
}
