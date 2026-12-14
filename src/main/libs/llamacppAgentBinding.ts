import {
  assessLlamaCppAgentEligibility,
  type LlamaCppAgentEligibility,
  type LlamaCppModelPreferences,
  type LlamaCppRunningModel,
} from '../../shared/llamacpp';
import { ModelCapabilityStatus } from '../../shared/providers';

export type { LlamaCppAgentEligibility } from '../../shared/llamacpp';
export {
  assessLlamaCppAgentEligibility,
  LLAMACPP_AGENT_MIN_CONTEXT_WINDOW,
  LlamaCppAgentEligibilityReason,
} from '../../shared/llamacpp';

export const LOCAL_GPU_REASONING_LEVELS = ['none', 'low', 'medium', 'high'] as const;

export type LlamaCppRunningModelBinding = {
  id: string;
  name: string;
  contextWindow?: number;
  maxTokens?: number;
  input?: ('text' | 'image')[];
  reasoningLevels?: string[];
  agentEligibility: LlamaCppAgentEligibility;
};

export interface LocalGpuSnapshot {
  baseUrl: string | null;
  models: readonly LlamaCppRunningModelBinding[];
}

const HARMONY_MODEL_PATTERN = /(?:^|[/\-_])gpt-oss(?:$|[/\-_.])/i;

function normalizePositiveInteger(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function buildLlamaCppRunningModelBinding(
  model: Pick<
    LlamaCppRunningModel,
    | 'name'
    | 'model'
    | 'id'
    | 'runtime_context_length'
    | 'trained_context_length'
    | 'details'
    | 'args'
    | 'mmprojPath'
    | 'supportsThinkingToggle'
  >,
  preferences?: LlamaCppModelPreferences,
): LlamaCppRunningModelBinding | null {
  const modelName = model.name?.trim() || model.model?.trim() || model.id?.trim() || '';
  if (!modelName) {
    return null;
  }
  const runtimeContextLength = normalizePositiveInteger(model.runtime_context_length);
  const trainedContextLength = normalizePositiveInteger(
    model.trained_context_length ?? model.details?.context_length,
  );
  const preference = preferences?.[modelName];
  const contextWindow = runtimeContextLength
    ? Math.min(runtimeContextLength, preference?.ctxSize ?? runtimeContextLength)
    : undefined;
  const imageCapability = preference?.capabilities?.imageInput;
  const hasMmproj = Boolean(model.mmprojPath?.trim()) || hasMmprojFlag(model.args);
  const supportsImage =
    imageCapability === ModelCapabilityStatus.Supported ||
    (imageCapability !== ModelCapabilityStatus.Unsupported && hasMmproj);
  const reasoningCapability = preference?.capabilities?.reasoning;
  const supportsReasoning =
    reasoningCapability === ModelCapabilityStatus.Supported ||
    (reasoningCapability !== ModelCapabilityStatus.Unsupported &&
      (model.supportsThinkingToggle === true || HARMONY_MODEL_PATTERN.test(modelName)));

  return {
    id: modelName,
    name: modelName,
    ...(contextWindow
      ? {
          contextWindow,
          maxTokens: Math.min(preference?.maxTokens ?? contextWindow, contextWindow),
        }
      : {}),
    ...(supportsImage ? { input: ['text', 'image'] as ('text' | 'image')[] } : {}),
    ...(supportsReasoning ? { reasoningLevels: [...LOCAL_GPU_REASONING_LEVELS] } : {}),
    agentEligibility: assessLlamaCppAgentEligibility({
      runtimeContextWindow: contextWindow,
      trainedContextWindow: trainedContextLength,
    }),
  };
}

function hasMmprojFlag(args: string[] | undefined): boolean {
  if (!Array.isArray(args)) return false;
  for (let i = 0; i < args.length; i += 1) {
    const entry = args[i]?.trim();
    if (!entry) continue;
    if ((entry === '--mmproj' || entry === '-mm') && Boolean(args[i + 1]?.trim())) return true;
    if (/^--mmproj=.+/.test(entry)) return true;
  }
  return false;
}

export function buildLlamaCppRunningModelBindings(
  models: readonly LlamaCppRunningModel[],
  preferences: LlamaCppModelPreferences,
): LlamaCppRunningModelBinding[] {
  return models
    .map(model => buildLlamaCppRunningModelBinding(model, preferences))
    .filter((model): model is LlamaCppRunningModelBinding => model !== null);
}
