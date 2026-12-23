import { LOCAL_GPU_MAGPIE_PROVIDER_ID } from '../../../shared/magpie/constants';
import type { MagpieModel, MagpieProviderSummary } from '../../../shared/magpie/types';

type MagpieNativeApi = 'openai-responses' | 'anthropic-messages' | 'openai-completions';

const LOCAL_HARMONY_PATTERN = /(?:^|[/\-_])gpt-oss(?:$|[/\-_.])/;
const LOCAL_GLM_PATTERN = /(?:^|[/\-_])glm(?:$|[/\-_.0-9])/;
const LOCAL_DEEPSEEK_PATTERN = /(?:^|[/\-_])deepseek(?:$|[/\-_.])/;
const LOCAL_QWEN_THINKING_PATTERN = /(?:^|[/\-_])qwen(?:3(?:\.\d+)?|4)(?:$|[/\-_.])/;

function resolveLocalGpuModelCompat(
  selected: MagpieModel,
  modelSuffix: string,
): Record<string, unknown> {
  const base = {
    sendSessionAffinityHeaders: true,
    supportsStore: false,
    supportsDeveloperRole: false,
    maxTokensField: 'max_tokens',
  };

  if (selected.reasoning !== true) {
    return {
      ...base,
      supportsReasoningEffort: false,
    };
  }

  if (LOCAL_HARMONY_PATTERN.test(modelSuffix)) {
    return {
      ...base,
      supportsReasoningEffort: true,
      thinkingFormat: 'openai',
    };
  }

  if (LOCAL_GLM_PATTERN.test(modelSuffix)) {
    return {
      ...base,
      supportsReasoningEffort: false,
      thinkingFormat: 'chat-template',
      chatTemplateKwargs: {
        enable_thinking: { $var: 'thinking.enabled' },
        clear_thinking: false,
      },
    };
  }

  if (!LOCAL_DEEPSEEK_PATTERN.test(modelSuffix) && LOCAL_QWEN_THINKING_PATTERN.test(modelSuffix)) {
    return {
      ...base,
      supportsReasoningEffort: (selected.supported_reasoning_levels?.length ?? 0) > 0,
      thinkingFormat: 'qwen-chat-template',
      requiresReasoningContentOnAssistantMessages: true,
    };
  }

  return {
    ...base,
    supportsReasoningEffort: false,
    thinkingFormat: 'chat-template',
    chatTemplateKwargs: {
      enable_thinking: { $var: 'thinking.enabled' },
    },
  };
}

/**
 * Restore upstream vendor compatibility hints on loopback Magpie models.
 *
 * Because Magpie registers models under `provider: 'magpie'` and a `127.0.0.1`
 * gateway URL, `pi-ai`'s `detectCompat()` cannot infer vendor quirks from URL
 * or provider id alone. Supplying explicit `compat` preserves reasoning
 * formats, `max_tokens` vs `max_completion_tokens`, and avoids sending
 * unsupported `role: 'developer'` or `store` parameters to compatible APIs.
 */
export function resolveMagpieModelCompat(
  selected: MagpieModel,
  api: MagpieNativeApi,
  upstreamProvider?: MagpieProviderSummary,
): Record<string, unknown> {
  if (api !== 'openai-completions') {
    return { sendSessionAffinityHeaders: true };
  }

  const baseUrl = (upstreamProvider?.baseUrl ?? '').toLowerCase();
  const providerId = (upstreamProvider?.id ?? '').toLowerCase();
  const ownedBy = (selected.owned_by ?? '').toLowerCase();
  const modelId = selected.id.toLowerCase();
  const slashIndex = modelId.indexOf('/');
  const modelPrefix = slashIndex >= 0 ? modelId.slice(0, slashIndex) : '';
  const modelSuffix = slashIndex >= 0 ? modelId.slice(slashIndex + 1) : modelId;

  // Match local GPU models before cloud vendor name heuristics so local
  // GLM/DeepSeek/Kimi/Grok models are never hijacked by cloud API formats.
  const isLocalGpu =
    ownedBy === LOCAL_GPU_MAGPIE_PROVIDER_ID ||
    providerId === LOCAL_GPU_MAGPIE_PROVIDER_ID ||
    modelPrefix === LOCAL_GPU_MAGPIE_PROVIDER_ID;
  if (isLocalGpu) {
    return resolveLocalGpuModelCompat(selected, modelSuffix);
  }

  const isOpenRouter =
    providerId.includes('openrouter') ||
    baseUrl.includes('openrouter.ai') ||
    modelPrefix === 'openrouter';
  if (isOpenRouter) {
    const isAnthropicModel =
      modelSuffix.startsWith('anthropic/') || modelId.startsWith('anthropic/');
    const isAnthropicOrOpenAIModel =
      isAnthropicModel || modelSuffix.startsWith('openai/') || modelId.startsWith('openai/');
    return {
      sendSessionAffinityHeaders: true,
      thinkingFormat: 'openrouter',
      sessionAffinityFormat: 'openrouter',
      supportsDeveloperRole: isAnthropicOrOpenAIModel,
      ...(isAnthropicModel ? { cacheControlFormat: 'anthropic' } : {}),
    };
  }

  const isDeepSeek =
    providerId.includes('deepseek') ||
    baseUrl.includes('deepseek.com') ||
    ownedBy.includes('deepseek') ||
    modelPrefix === 'deepseek' ||
    modelSuffix.startsWith('deepseek-');
  if (isDeepSeek) {
    return {
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: 'max_tokens',
      requiresReasoningContentOnAssistantMessages: true,
      thinkingFormat: 'deepseek',
    };
  }

  const isZai =
    providerId === 'zai' ||
    providerId.startsWith('zai-') ||
    providerId.includes('zhipu') ||
    baseUrl.includes('api.z.ai') ||
    baseUrl.includes('open.bigmodel.cn') ||
    ownedBy.includes('zhipu') ||
    ownedBy === 'zai' ||
    modelPrefix === 'zhipu' ||
    modelPrefix === 'zai' ||
    modelSuffix.startsWith('glm-');
  if (isZai) {
    return {
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: (selected.supported_reasoning_levels?.length ?? 0) > 0,
      maxTokensField: 'max_tokens',
      thinkingFormat: 'zai',
    };
  }

  const isMoonshot =
    providerId.includes('moonshot') ||
    providerId.includes('kimi') ||
    baseUrl.includes('api.moonshot.') ||
    ownedBy.includes('moonshot') ||
    modelPrefix === 'moonshot' ||
    modelPrefix === 'kimi' ||
    modelSuffix.startsWith('kimi-') ||
    modelSuffix.startsWith('moonshot-');
  if (isMoonshot) {
    return {
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: (selected.supported_reasoning_levels?.length ?? 0) > 0,
      maxTokensField: 'max_tokens',
      requiresReasoningContentOnAssistantMessages: true,
    };
  }

  const isXai =
    providerId === 'xai' ||
    providerId.startsWith('xai-') ||
    baseUrl.includes('api.x.ai') ||
    ownedBy.includes('xai') ||
    modelPrefix === 'xai' ||
    modelSuffix.startsWith('grok-');
  if (isXai) {
    return {
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
    };
  }

  const isTogether =
    providerId.includes('together') ||
    baseUrl.includes('api.together.ai') ||
    baseUrl.includes('api.together.xyz') ||
    ownedBy.includes('together');
  if (isTogether) {
    return {
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
      maxTokensField: 'max_tokens',
      thinkingFormat: 'together',
      supportsLongCacheRetention: false,
    };
  }

  const isNvidia = providerId.includes('nvidia') || baseUrl.includes('integrate.api.nvidia.com');
  if (isNvidia) {
    return {
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
      maxTokensField: 'max_tokens',
      supportsLongCacheRetention: false,
    };
  }

  const isCerebras = providerId.includes('cerebras') || baseUrl.includes('cerebras.ai');
  if (isCerebras) {
    return {
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: 'max_tokens',
      supportsLongCacheRetention: false,
    };
  }

  const isOfficialOpenAI =
    baseUrl.includes('api.openai.com') ||
    (!baseUrl && (providerId === 'openai' || modelPrefix === 'openai' || ownedBy === 'openai'));
  if (isOfficialOpenAI) {
    return {
      sendSessionAffinityHeaders: true,
      supportsStore: true,
      supportsDeveloperRole: true,
      maxTokensField: 'max_completion_tokens',
    };
  }

  // Default for generic endpoints.
  return {
    sendSessionAffinityHeaders: true,
    supportsStore: false,
    supportsDeveloperRole: false,
    maxTokensField: 'max_tokens',
  };
}

export const DEFAULT_MAGPIE_CONTEXT_WINDOW = 32768;
export const DEFAULT_MAGPIE_FALLBACK_MAX_OUTPUT_TOKENS = 32768;

export interface MagpieModelLimits {
  contextWindow: number;
  maxTokens: number;
  hasExplicitMaxOutputTokens: boolean;
}

function clampMagpieMaxOutputTokens(
  selected: MagpieModel,
  contextWindow: number,
): { maxTokens: number; hasExplicitMaxOutputTokens: boolean } {
  const safeContextWindow = Math.max(1, contextWindow);
  const hasExplicitMaxOutputTokens =
    typeof selected.max_output_tokens === 'number' &&
    Number.isFinite(selected.max_output_tokens) &&
    selected.max_output_tokens > 0;
  const maxTokens = hasExplicitMaxOutputTokens
    ? Math.max(1, Math.min(selected.max_output_tokens!, safeContextWindow))
    : Math.min(DEFAULT_MAGPIE_FALLBACK_MAX_OUTPUT_TOKENS, safeContextWindow);
  return { maxTokens, hasExplicitMaxOutputTokens };
}

/**
 * Single source of truth for Magpie model context and output token budgets.
 *
 * Uses catalog limits when valid; otherwise defaults `contextWindow` to 32K
 * and caps unknown output budgets at 32K clamped to `contextWindow` so
 * unenriched models avoid 8192 truncation without sending ~1M `max_tokens`.
 */
export function resolveMagpieModelLimits(selected: MagpieModel): MagpieModelLimits {
  const contextWindow =
    typeof selected.context_window === 'number' &&
    Number.isFinite(selected.context_window) &&
    selected.context_window > 0
      ? selected.context_window
      : DEFAULT_MAGPIE_CONTEXT_WINDOW;
  const { maxTokens, hasExplicitMaxOutputTokens } = clampMagpieMaxOutputTokens(
    selected,
    contextWindow,
  );
  return { contextWindow, maxTokens, hasExplicitMaxOutputTokens };
}

export function resolveMagpieFallbackMaxTokens(
  selected: MagpieModel,
  contextWindow: number,
): number {
  return clampMagpieMaxOutputTokens(selected, contextWindow).maxTokens;
}
