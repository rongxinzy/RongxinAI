import { describe, expect, it } from 'vitest';

import type { MagpieModel, MagpieProviderSummary } from '../../../shared/magpie/types';
import {
  DEFAULT_MAGPIE_CONTEXT_WINDOW,
  DEFAULT_MAGPIE_FALLBACK_MAX_OUTPUT_TOKENS,
  resolveMagpieFallbackMaxTokens,
  resolveMagpieModelCompat,
  resolveMagpieModelLimits,
} from './piMagpieModelCompat';

const provider = (id: string, baseUrl: string, models: string[] = []): MagpieProviderSummary => ({
  id,
  name: id,
  api: 'openai-completions',
  baseUrl,
  models,
  off: false,
  hasKey: true,
});

const model = (id: string, patch: Partial<MagpieModel> = {}): MagpieModel => ({
  id,
  ...patch,
});

describe('resolveMagpieModelCompat', () => {
  it('restores DeepSeek reasoning content continuity and thinking format', () => {
    expect(
      resolveMagpieModelCompat(
        model('custom-ds/deepseek-reasoner', { reasoning: true }),
        'openai-completions',
        provider('custom-ds', 'https://api.deepseek.com/v1', ['deepseek-reasoner']),
      ),
    ).toEqual({
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: 'max_tokens',
      requiresReasoningContentOnAssistantMessages: true,
      thinkingFormat: 'deepseek',
    });
  });

  it('restores Zhipu GLM zai thinking format and conditional reasoning_effort', () => {
    expect(
      resolveMagpieModelCompat(
        model('zhipu/glm-4.5', {
          reasoning: true,
          supported_reasoning_levels: [{ effort: 'high' }],
        }),
        'openai-completions',
        provider('zhipu', 'https://open.bigmodel.cn/api/paas/v4', ['glm-4.5']),
      ),
    ).toEqual({
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: true,
      maxTokensField: 'max_tokens',
      thinkingFormat: 'zai',
    });

    expect(
      resolveMagpieModelCompat(
        model('zhipu/glm-5.3-flash', { reasoning: true }),
        'openai-completions',
      ).supportsReasoningEffort,
    ).toBe(false);
  });

  it('restores Moonshot / Kimi compat', () => {
    expect(
      resolveMagpieModelCompat(
        model('moonshot/kimi-k2.5', {
          reasoning: true,
          supported_reasoning_levels: [{ effort: 'medium' }],
        }),
        'openai-completions',
        provider('moonshot', 'https://api.moonshot.cn/v1', ['kimi-k2.5']),
      ),
    ).toEqual({
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: true,
      maxTokensField: 'max_tokens',
      requiresReasoningContentOnAssistantMessages: true,
    });
  });

  it('restores xAI / Grok compat', () => {
    expect(
      resolveMagpieModelCompat(
        model('xai/grok-3'),
        'openai-completions',
        provider('xai', 'https://api.x.ai/v1', ['grok-3']),
      ),
    ).toEqual({
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
    });
  });

  it('restores OpenRouter compat for Anthropic and non-Anthropic models', () => {
    expect(
      resolveMagpieModelCompat(
        model('openrouter/anthropic/claude-sonnet-4'),
        'openai-completions',
        provider('openrouter', 'https://openrouter.ai/api/v1'),
      ),
    ).toEqual({
      sendSessionAffinityHeaders: true,
      thinkingFormat: 'openrouter',
      sessionAffinityFormat: 'openrouter',
      supportsDeveloperRole: true,
      cacheControlFormat: 'anthropic',
    });

    expect(
      resolveMagpieModelCompat(
        model('openrouter/google/gemini-2.5-pro'),
        'openai-completions',
        provider('openrouter', 'https://openrouter.ai/api/v1'),
      ),
    ).toEqual({
      sendSessionAffinityHeaders: true,
      thinkingFormat: 'openrouter',
      sessionAffinityFormat: 'openrouter',
      supportsDeveloperRole: false,
    });
  });

  it('keeps official OpenAI compat for api.openai.com while isolating generic/Qwen/LAN servers', () => {
    expect(
      resolveMagpieModelCompat(
        model('custom-openai/gpt-5.4', { reasoning: true }),
        'openai-completions',
        provider('custom-openai', 'https://api.openai.com/v1', ['gpt-5.4']),
      ),
    ).toEqual({
      sendSessionAffinityHeaders: true,
      supportsStore: true,
      supportsDeveloperRole: true,
      maxTokensField: 'max_completion_tokens',
    });

    expect(
      resolveMagpieModelCompat(
        model('dashscope/qwen3-coder'),
        'openai-completions',
        provider('dashscope', 'https://dashscope.aliyuncs.com/compatible-mode/v1'),
      ),
    ).toEqual({
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: 'max_tokens',
    });

    expect(
      resolveMagpieModelCompat(
        model('lan/local-model'),
        'openai-completions',
        provider('lan', 'http://192.168.1.50:8000/v1'),
      ),
    ).toEqual({
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: 'max_tokens',
    });
  });

  it('keeps minimal session-affinity compat for anthropic-messages and openai-responses', () => {
    expect(
      resolveMagpieModelCompat(model('anthropic/claude-opus-4'), 'anthropic-messages'),
    ).toEqual({
      sendSessionAffinityHeaders: true,
    });
    expect(resolveMagpieModelCompat(model('openai/gpt-5.4'), 'openai-responses')).toEqual({
      sendSessionAffinityHeaders: true,
    });
  });

  it('restores llama.cpp qwen-chat-template reasoning compat for local Qwen3/Qwen3.5/Qwen4 models', () => {
    for (const modelName of ['qwen4-35b', 'Qwen4-35B-A3B', 'Qwen3.5-35B-A3B', 'Qwen3-30B-A3B']) {
      expect(
        resolveMagpieModelCompat(
          model(`zhiyuan-host-local-gpu/${modelName}`, {
            owned_by: 'zhiyuan-host-local-gpu',
            reasoning: true,
            supported_reasoning_levels: [{ effort: 'none' }, { effort: 'high' }],
          }),
          'openai-completions',
          provider('zhiyuan-host-local-gpu', 'http://127.0.0.1:8080/v1', [modelName]),
        ),
      ).toEqual({
        sendSessionAffinityHeaders: true,
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsReasoningEffort: true,
        maxTokensField: 'max_tokens',
        thinkingFormat: 'qwen-chat-template',
        requiresReasoningContentOnAssistantMessages: true,
      });
    }

    expect(
      resolveMagpieModelCompat(
        model('zhiyuan-host-local-gpu/plain-model', {
          owned_by: 'zhiyuan-host-local-gpu',
          reasoning: false,
        }),
        'openai-completions',
        provider('zhiyuan-host-local-gpu', 'http://127.0.0.1:8080/v1', ['plain-model']),
      ),
    ).toEqual({
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
      maxTokensField: 'max_tokens',
    });
  });

  it('uses OpenAI reasoning_effort for local gpt-oss Harmony models instead of qwen-chat-template', () => {
    expect(
      resolveMagpieModelCompat(
        model('zhiyuan-host-local-gpu/gpt-oss-20b', {
          owned_by: 'zhiyuan-host-local-gpu',
          reasoning: true,
          supported_reasoning_levels: [
            { effort: 'none' },
            { effort: 'low' },
            { effort: 'medium' },
            { effort: 'high' },
          ],
        }),
        'openai-completions',
        provider('zhiyuan-host-local-gpu', 'http://127.0.0.1:8080/v1', ['gpt-oss-20b']),
      ),
    ).toEqual({
      sendSessionAffinityHeaders: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: true,
      maxTokensField: 'max_tokens',
      thinkingFormat: 'openai',
    });
  });

  it('uses chat-template with clear_thinking:false for local GLM-4.7-Flash without Zhipu cloud hijack', () => {
    const localGlmProvider = provider('zhiyuan-host-local-gpu', 'http://127.0.0.1:8080/v1', [
      'GLM-4.7-Flash',
    ]);
    for (const id of ['zhiyuan-host-local-gpu/GLM-4.7-Flash', 'GLM-4.7-Flash']) {
      const compat = resolveMagpieModelCompat(
        model(id, {
          owned_by: 'zhiyuan-host-local-gpu',
          reasoning: true,
          supported_reasoning_levels: [{ effort: 'none' }, { effort: 'high' }],
        }),
        'openai-completions',
        localGlmProvider,
      );
      expect(compat).toEqual({
        sendSessionAffinityHeaders: true,
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsReasoningEffort: false,
        maxTokensField: 'max_tokens',
        thinkingFormat: 'chat-template',
        chatTemplateKwargs: {
          enable_thinking: { $var: 'thinking.enabled' },
          clear_thinking: false,
        },
      });
      expect(compat.requiresReasoningContentOnAssistantMessages).toBeUndefined();
    }
  });

  it('uses clean chat-template without empty reasoning_content injection for local DeepSeek, Kimi, Gemma-4, and MiniCPM5', () => {
    for (const modelName of [
      'DeepSeek-R1',
      'DeepSeek-R1-0528-Qwen3-8B',
      'Kimi-VL-A3B-Thinking',
      'kimi-k2.5',
      'Gemma-4-26B-A4B',
      'MiniCPM5-15B-A2.5B',
    ]) {
      const compat = resolveMagpieModelCompat(
        model(`zhiyuan-host-local-gpu/${modelName}`, {
          owned_by: 'zhiyuan-host-local-gpu',
          reasoning: true,
          supported_reasoning_levels: [{ effort: 'none' }, { effort: 'high' }],
        }),
        'openai-completions',
        provider('zhiyuan-host-local-gpu', 'http://127.0.0.1:8080/v1', [modelName]),
      );
      expect(compat).toEqual({
        sendSessionAffinityHeaders: true,
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsReasoningEffort: false,
        maxTokensField: 'max_tokens',
        thinkingFormat: 'chat-template',
        chatTemplateKwargs: {
          enable_thinking: { $var: 'thinking.enabled' },
        },
      });
      expect(compat.requiresReasoningContentOnAssistantMessages).toBeUndefined();
    }
  });
});

describe('resolveMagpieFallbackMaxTokens', () => {
  it('prefers explicit max_output_tokens clamped to positive contextWindow', () => {
    expect(resolveMagpieFallbackMaxTokens(model('a', { max_output_tokens: 4096 }), 32768)).toBe(
      4096,
    );
    expect(resolveMagpieFallbackMaxTokens(model('a', { max_output_tokens: 65536 }), 32768)).toBe(
      32768,
    );
    expect(
      resolveMagpieFallbackMaxTokens(model('a', { max_output_tokens: 131_072 }), 1_048_576),
    ).toBe(131_072);
    expect(resolveMagpieFallbackMaxTokens(model('a', { max_output_tokens: 4096 }), 0)).toBe(1);
    expect(resolveMagpieFallbackMaxTokens(model('a', { max_output_tokens: 4096 }), -100)).toBe(1);
  });

  it('caps unknown max_output_tokens at 32768 clamped to positive contextWindow', () => {
    expect(resolveMagpieFallbackMaxTokens(model('a', { reasoning: false }), 16384)).toBe(16384);
    expect(resolveMagpieFallbackMaxTokens(model('a', { reasoning: false }), 32768)).toBe(32768);
    expect(resolveMagpieFallbackMaxTokens(model('a', { reasoning: true }), 32768)).toBe(32768);
    expect(resolveMagpieFallbackMaxTokens(model('a', { reasoning: false }), 131072)).toBe(32768);
    expect(resolveMagpieFallbackMaxTokens(model('a', { reasoning: true }), 262144)).toBe(32768);
    expect(resolveMagpieFallbackMaxTokens(model('a', { reasoning: false }), 1_048_576)).toBe(32768);
    expect(resolveMagpieFallbackMaxTokens(model('a', {}), 0)).toBe(1);
    expect(resolveMagpieFallbackMaxTokens(model('a', {}), -10)).toBe(1);
  });
});

describe('resolveMagpieModelLimits', () => {
  it('consolidates default contextWindow and maxTokens for unenriched models', () => {
    expect(resolveMagpieModelLimits(model('a'))).toEqual({
      contextWindow: DEFAULT_MAGPIE_CONTEXT_WINDOW,
      maxTokens: DEFAULT_MAGPIE_FALLBACK_MAX_OUTPUT_TOKENS,
      hasExplicitMaxOutputTokens: false,
    });
    expect(resolveMagpieModelLimits(model('a', { context_window: 0 }))).toEqual({
      contextWindow: DEFAULT_MAGPIE_CONTEXT_WINDOW,
      maxTokens: DEFAULT_MAGPIE_FALLBACK_MAX_OUTPUT_TOKENS,
      hasExplicitMaxOutputTokens: false,
    });
  });

  it('tracks explicit vs fallback max_output_tokens and clamps to contextWindow', () => {
    expect(
      resolveMagpieModelLimits(
        model('a', { context_window: 1_048_576, max_output_tokens: 131_072 }),
      ),
    ).toEqual({
      contextWindow: 1_048_576,
      maxTokens: 131_072,
      hasExplicitMaxOutputTokens: true,
    });
    expect(resolveMagpieModelLimits(model('a', { context_window: 1_048_576 }))).toEqual({
      contextWindow: 1_048_576,
      maxTokens: 32768,
      hasExplicitMaxOutputTokens: false,
    });
    expect(
      resolveMagpieModelLimits(model('a', { context_window: 16384, max_output_tokens: 65536 })),
    ).toEqual({
      contextWindow: 16384,
      maxTokens: 16384,
      hasExplicitMaxOutputTokens: true,
    });
  });
});
