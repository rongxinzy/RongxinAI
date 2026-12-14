import { afterEach, describe, expect, test } from 'vitest';

import { LOCAL_GPU_MAGPIE_PROVIDER_ID } from '../src/shared/magpie/constants';
import type { MagpieModel } from '../src/shared/magpie/types';
import {
  getLocalHttpIdleFetch,
  notifyPiHttpSystemResume,
} from '../src/main/libs/agentEngine/piHttpIdleTimeout';
import { resolveMagpieModelCompat } from '../src/main/libs/agentEngine/piMagpieModelCompat';
import {
  createLlamaCppModelGateway,
  type LlamaCppModelGateway,
} from '../src/main/libs/llamacppModelGateway';
import { FakeLlamaServerRouter } from './helpers/fakeLlamaServerRouter';

const activeRouters: FakeLlamaServerRouter[] = [];
const activeGateways: LlamaCppModelGateway[] = [];

afterEach(async () => {
  notifyPiHttpSystemResume();
  for (const gw of activeGateways.splice(0)) {
    await gw.stop().catch(() => {});
  }
  for (const router of activeRouters.splice(0)) {
    await router.stop().catch(() => {});
  }
});

function localModel(id: string, extra: Partial<MagpieModel> = {}): MagpieModel {
  return {
    id,
    object: 'model',
    owned_by: LOCAL_GPU_MAGPIE_PROVIDER_ID,
    reasoning: true,
    ...extra,
  };
}

function parseSseEvents(rawText: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const line of rawText.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    events.push(JSON.parse(payload) as Record<string, unknown>);
  }
  return events;
}

describe('Pi local model compat matrix & gateway SSE replay', () => {
  test('multi-family local GPU compat matrix beats cloud vendor prefixes cleanly', () => {
    // GLM-4.7-Flash: local-gpu must beat cloud zai/zhipu prefix rule and use clear_thinking: false.
    const glmLocal = resolveMagpieModelCompat(
      localModel('local-gpu/glm-4.7-flash'),
      'openai-completions',
    );
    expect(glmLocal).toMatchObject({
      thinkingFormat: 'chat-template',
      supportsReasoningEffort: false,
      maxTokensField: 'max_tokens',
      chatTemplateKwargs: {
        enable_thinking: { $var: 'thinking.enabled' },
        clear_thinking: false,
      },
    });
    expect(glmLocal.requiresReasoningContentOnAssistantMessages).toBeUndefined();

    // Contrast with cloud GLM-4.7 which still maps to zai.
    const glmCloud = resolveMagpieModelCompat(
      { id: 'zhipu/glm-4.7', object: 'model', owned_by: 'zhipu', reasoning: true },
      'openai-completions',
    );
    expect(glmCloud.thinkingFormat).toBe('zai');

    // gpt-oss-20b (Harmony): OpenAI reasoning_effort protocol.
    const gptOss = resolveMagpieModelCompat(
      localModel('local-gpu/gpt-oss-20b', {
        supported_reasoning_levels: ['low', 'medium', 'high'],
      }),
      'openai-completions',
    );
    expect(gptOss).toMatchObject({
      thinkingFormat: 'openai',
      supportsReasoningEffort: true,
    });

    // Qwen3 / Qwen4: qwen-chat-template with reasoning_content continuity.
    const qwen3 = resolveMagpieModelCompat(
      localModel('local-gpu/qwen3-30b-a3b', { supported_reasoning_levels: ['low', 'high'] }),
      'openai-completions',
    );
    expect(qwen3).toMatchObject({
      thinkingFormat: 'qwen-chat-template',
      requiresReasoningContentOnAssistantMessages: true,
      supportsReasoningEffort: true,
    });
    const qwen4 = resolveMagpieModelCompat(localModel('local-gpu/qwen4-32b'), 'openai-completions');
    expect(qwen4).toMatchObject({
      thinkingFormat: 'qwen-chat-template',
      requiresReasoningContentOnAssistantMessages: true,
    });

    // Gemma-4 & MiniCPM5: generic chat-template without empty reasoning_content: "" pollution.
    for (const id of ['local-gpu/gemma-4-26b-a4b', 'local-gpu/minicpm5-15b-a2.5b']) {
      const compat = resolveMagpieModelCompat(localModel(id), 'openai-completions');
      expect(compat).toMatchObject({
        thinkingFormat: 'chat-template',
        supportsReasoningEffort: false,
        chatTemplateKwargs: { enable_thinking: { $var: 'thinking.enabled' } },
      });
      expect(compat.requiresReasoningContentOnAssistantMessages).toBeUndefined();
    }
  });

  test('streams multi-turn tool_calls + reasoning_content + usage, multimodal image_url, 500->400 overflow rewrite, and leaks 0 AbortControllers', async () => {
    const router = new FakeLlamaServerRouter({
      models: [{ id: 'gemma-4-26b-a4b', modelPath: '/models/gemma4.gguf', status: 'loaded' }],
    });
    activeRouters.push(router);
    await router.start();

    const shutdown = new AbortController();
    const gateway = createLlamaCppModelGateway({
      shutdownSignal: shutdown.signal,
      listModels: () => [{ id: 'gemma-4-26b-a4b' }],
      acquireModel: async () => ({ baseUrl: router.baseUrl, release: () => {} }),
    });
    activeGateways.push(gateway);
    await gateway.start(0);

    const idleFetch = getLocalHttpIdleFetch();
    // Clear any prior global tracking state before measuring.
    notifyPiHttpSystemResume();

    // Turn 1: Streaming reasoning_content + tool_calls + usage.
    router.enqueueStreamScript([
      { reasoningContent: 'Need to read workspace file.' },
      {
        toolCalls: [
          {
            index: 0,
            id: 'call_read_1',
            type: 'function',
            function: { name: 'read_file', arguments: '{"path":"README.md"}' },
          },
        ],
        finishReason: 'tool_calls',
        usage: { prompt_tokens: 120, completion_tokens: 34, total_tokens: 154 },
      },
    ]);

    const turn1Res = await idleFetch(`${gateway.baseUrl()}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gemma-4-26b-a4b',
        stream: true,
        messages: [{ role: 'user', content: 'Inspect README.md' }],
        tools: [
          { type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } },
        ],
      }),
    });
    expect(turn1Res.status).toBe(200);
    const turn1Events = parseSseEvents(await turn1Res.text());
    expect(turn1Events).toHaveLength(2);
    expect(
      (turn1Events[0].choices as Array<{ delta: { reasoning_content?: string } }>)[0].delta
        .reasoning_content,
    ).toBe('Need to read workspace file.');
    expect(
      (turn1Events[1].choices as Array<{ delta: { tool_calls?: Array<{ id?: string }> } }>)[0].delta
        .tool_calls?.[0]?.id,
    ).toBe('call_read_1');
    expect(turn1Events[1].usage).toEqual({
      prompt_tokens: 120,
      completion_tokens: 34,
      total_tokens: 154,
    });

    // Turn 2: Tool result + multimodal image_url pass-through.
    router.enqueueStreamScript([
      {
        content: 'The screenshot shows Dual RTX 4090M active.',
        finishReason: 'stop',
        usage: { prompt_tokens: 240, completion_tokens: 12, total_tokens: 252 },
      },
    ]);
    const imageUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
    const turn2Res = await idleFetch(`${gateway.baseUrl()}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gemma-4-26b-a4b',
        stream: true,
        messages: [
          { role: 'tool', tool_call_id: 'call_read_1', content: '# ZhiYuan Agent' },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'What GPU is visible?' },
              { type: 'image_url', image_url: { url: imageUrl } },
            ],
          },
        ],
      }),
    });
    expect(turn2Res.status).toBe(200);
    const turn2Text = await turn2Res.text();
    expect(turn2Text).toContain('Dual RTX 4090M active');
    const lastRecorded = router.recordedRequests.at(-1)?.body.messages as Array<{
      content: unknown;
    }>;
    expect(JSON.stringify(lastRecorded)).toContain(imageUrl);

    // Turn 3: Context-overflow 500 -> 400 rewrite so Pi native compaction triggers.
    router.setContextOverflowOnce(true);
    const overflowRes = await idleFetch(`${gateway.baseUrl()}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gemma-4-26b-a4b',
        stream: true,
        messages: [{ role: 'user', content: 'x'.repeat(256) }],
      }),
    });
    expect(overflowRes.status).toBe(400);
    const overflowBody = await overflowRes.text();
    expect(overflowBody).toMatch(/exceeds the available context size/i);

    // Turn 4: Mid-stream client abort through piHttpIdleTimeout SSE wrapper.
    router.enqueueStreamScript([
      { reasoningContent: 'mid-stream chunk' },
      { content: 'should-not-arrive', finishReason: 'stop' },
    ]);
    const gate = router.armStreamPauseAfterFirstChunk();
    const abortCtrl = new AbortController();
    const abortedRes = await idleFetch(`${gateway.baseUrl()}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gemma-4-26b-a4b',
        stream: true,
        messages: [{ role: 'user', content: 'abort me mid-stream' }],
      }),
      signal: abortCtrl.signal,
    });
    await gate.firstChunkSent;
    const reader = abortedRes.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('mid-stream chunk');
    abortCtrl.abort();
    await reader.cancel().catch(() => {});
    await router.waitForAbortedRequest();

    // Verify 0 leaked AbortControllers in piHttpIdleTimeout across all 4 turns (SSE + error + abort).
    expect(notifyPiHttpSystemResume()).toBe(0);
  });
});
