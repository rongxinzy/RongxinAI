import { createAssistantMessageEventStream, normalizeContext } from '@earendil-works/pi-ai';
import { openAICompletionsApi, streamSimple } from '@earendil-works/pi-ai/compat';
import { expect, test, vi } from 'vitest';
import { LOCAL_GPU_MAGPIE_PROVIDER_ID } from '../../../shared/magpie/constants';
import type { MagpieModel } from '../../../shared/magpie/types';
import type { MagpieModelService } from '../../magpie/modelService';
import { resolvePiModel } from './piMagpiePiModel';
import type { PiModules } from './piRuntimeSessionState';

function createStubPiModules(): PiModules {
  return {
    createAgentSession: vi.fn(),
    DefaultResourceLoader: vi.fn() as never,
    formatSkillsForPrompt: vi.fn(() => ''),
    getAgentDir: vi.fn(() => '/tmp/pi'),
    createProvider: vi.fn(provider => provider as never),
    anthropicMessagesApi: vi.fn(() => ({ stream: vi.fn(), streamSimple: vi.fn() })) as never,
    openAICompletionsApi: vi.fn(() => ({ stream: vi.fn(), streamSimple: vi.fn() })) as never,
    openAIResponsesApi: vi.fn(() => ({ stream: vi.fn(), streamSimple: vi.fn() })) as never,
    ModelRuntime: {
      create: vi.fn(async () => ({
        registerNativeProvider: vi.fn(),
        completeSimple: vi.fn(),
      })),
    },
  };
}

test.each([
  {
    name: 'built-in local GPU model',
    ownedBy: LOCAL_GPU_MAGPIE_PROVIDER_ID,
    baseUrl: 'http://127.0.0.1:18080/v1',
    expectedLocal: true,
  },
  {
    name: 'custom loopback 127.0.0.1 provider',
    ownedBy: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    expectedLocal: true,
  },
  {
    name: 'custom loopback localhost provider',
    ownedBy: 'lmstudio',
    baseUrl: 'http://localhost:1234/v1',
    expectedLocal: true,
  },
  {
    name: 'custom IPv6 loopback provider',
    ownedBy: 'vllm',
    baseUrl: 'http://[::1]:8000/v1',
    expectedLocal: true,
  },
  {
    name: 'remote cloud model (e.g. glm-5.3-flash)',
    ownedBy: 'provider-mvho5j68-r6ue',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    expectedLocal: false,
  },
])(
  'resolvePiModel sets isLocalModel=$expectedLocal for $name',
  async ({ ownedBy, baseUrl, expectedLocal }) => {
    const magpieService = {
      resolve: vi.fn(async () => ({
        gatewayUrl: 'http://127.0.0.1:43123/',
        isCurrentGateway: () => true,
        isCurrentRoute: () => true,
        gatewayModel: {
          id: `${ownedBy}/test-model`,
          owned_by: ownedBy,
          context_window: 32768,
          max_output_tokens: 4096,
        },
        provider: {
          id: ownedBy,
          name: ownedBy,
          api: 'openai-completions',
          baseUrl,
          models: ['test-model'],
          off: false,
          hasKey: true,
        },
      })),
    } as unknown as MagpieModelService;

    const resolved = await resolvePiModel(
      createStubPiModules(),
      magpieService,
      `${ownedBy}/test-model`,
    );
    expect(resolved.isLocalModel).toBe(expectedLocal);
  },
);

async function captureStreamSimpleRequest(gatewayModel: MagpieModel) {
  const requestBodies: Array<Record<string, unknown>> = [];
  const mockFetch = vi.fn(async (_input: unknown, init?: { body?: unknown }) => {
    requestBodies.push(JSON.parse(String(init?.body)));
    const chunk = {
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 1,
      model: gatewayModel.id,
      choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const modelRuntime = { registerNativeProvider: vi.fn(), completeSimple: vi.fn() };
  const pi = {
    ...createStubPiModules(),
    openAICompletionsApi: vi.fn(() => openAICompletionsApi()),
    createAssistantMessageEventStream,
    ModelRuntime: { create: vi.fn(async () => modelRuntime) },
  };
  const magpieService = {
    resolve: vi.fn(async () => ({
      gatewayUrl: 'http://127.0.0.1:43123/',
      isCurrentGateway: () => true,
      isCurrentRoute: () => true,
      gatewayModel,
      provider: {
        id: 'custom',
        name: 'Custom NewAPI',
        api: 'openai-completions',
        baseUrl: 'http://172.18.5.188:3000/v1',
        models: ['k3.2-flash'],
        off: false,
        hasKey: true,
      },
    })),
  } as unknown as MagpieModelService;

  const resolved = await resolvePiModel(pi, magpieService, gatewayModel.id);
  const provider = modelRuntime.registerNativeProvider.mock.calls[0]?.[0] as unknown as {
    api: { streamSimple: typeof streamSimple };
  };
  // Omit options.maxTokens to match pi-agent-core's real runtime call path.
  const result = await provider.api
    .streamSimple(
      resolved.model,
      normalizeContext({
        messages: [{ role: 'user', content: 'Draw a pelican', timestamp: 0 }],
      }),
      { apiKey: 'test-key', fetch: mockFetch },
    )
    .result();
  return { resolved, result, requestBodies };
}

test('unenriched model metadata sends max_tokens above 8192 when options.maxTokens is omitted', async () => {
  const { resolved, result, requestBodies } = await captureStreamSimpleRequest({
    id: 'custom/k3.2-flash',
    owned_by: 'custom',
    reasoning: false,
    native_endpoints: ['/v1/chat/completions'],
  });

  expect(resolved.model.contextWindow).toBe(32768);
  expect(resolved.model.maxTokens).toBe(32768);
  expect(resolved.maxOutputTokens).toBe(32768);
  expect(result.stopReason).toBe('stop');
  expect(requestBodies).toHaveLength(1);
  expect(Number(requestBodies[0]?.max_tokens)).toBeGreaterThan(8192);
  expect(Number(requestBodies[0]?.max_tokens)).toBeLessThanOrEqual(32768);
});

test('large context_window without max_output_tokens bounds wire max_tokens safely', async () => {
  const { resolved, result, requestBodies } = await captureStreamSimpleRequest({
    id: 'custom/k3.2-flash',
    owned_by: 'custom',
    context_window: 1_048_576,
    reasoning: true,
    native_endpoints: ['/v1/chat/completions'],
  });

  expect(resolved.model.contextWindow).toBe(1_048_576);
  expect(resolved.model.maxTokens).toBe(32768);
  expect(resolved.maxOutputTokens).toBe(32768);
  expect(result.stopReason).toBe('stop');
  expect(requestBodies).toHaveLength(1);
  expect(requestBodies[0]?.max_tokens).toBe(32768);
});

test('large context_window with explicit max_output_tokens preserves wire max_tokens', async () => {
  const { resolved, result, requestBodies } = await captureStreamSimpleRequest({
    id: 'custom/k3.2-flash',
    owned_by: 'custom',
    context_window: 1_048_576,
    max_output_tokens: 131_072,
    reasoning: true,
    native_endpoints: ['/v1/chat/completions'],
  });

  expect(resolved.model.contextWindow).toBe(1_048_576);
  expect(resolved.model.maxTokens).toBe(131_072);
  expect(resolved.maxOutputTokens).toBe(131_072);
  expect(result.stopReason).toBe('stop');
  expect(requestBodies).toHaveLength(1);
  expect(requestBodies[0]?.max_tokens).toBe(131_072);
});

test('resolvePiModel shares learned max_tokens ceiling across sessions on the same gatewayUrl and modelId', async () => {
  const gatewayUrl = 'http://127.0.0.1:43991/';
  const gatewayModel: MagpieModel = {
    id: 'deepseek/shared-ceiling-8k',
    owned_by: 'deepseek',
    context_window: 128_000,
    reasoning: false,
    native_endpoints: ['/v1/chat/completions'],
  };
  const requestBodies: Array<Record<string, unknown>> = [];
  const mockFetch = vi.fn(async (_input: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requestBodies.push(body);
    if (Number(body.max_tokens) > 8192) {
      return new Response(
        JSON.stringify({
          error: {
            message: 'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]',
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      );
    }
    const chunk = {
      id: 'chatcmpl-shared',
      object: 'chat.completion.chunk',
      created: 1,
      model: gatewayModel.id,
      choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  });

  const makeMagpie = () =>
    ({
      resolve: vi.fn(async () => ({
        gatewayUrl,
        isCurrentGateway: () => true,
        isCurrentRoute: () => true,
        gatewayModel,
        provider: {
          id: 'deepseek',
          name: 'DeepSeek',
          api: 'openai-completions',
          baseUrl: 'https://api.deepseek.com/v1',
          models: ['shared-ceiling-8k'],
          off: false,
          hasKey: true,
        },
      })),
    }) as unknown as MagpieModelService;

  const runSession = async () => {
    const modelRuntime = { registerNativeProvider: vi.fn(), completeSimple: vi.fn() };
    const pi = {
      ...createStubPiModules(),
      openAICompletionsApi: vi.fn(() => openAICompletionsApi()),
      createAssistantMessageEventStream,
      ModelRuntime: { create: vi.fn(async () => modelRuntime) },
    };
    const resolved = await resolvePiModel(pi, makeMagpie(), gatewayModel.id);
    const provider = modelRuntime.registerNativeProvider.mock.calls[0]?.[0] as unknown as {
      api: { streamSimple: typeof streamSimple };
    };
    const result = await provider.api
      .streamSimple(
        resolved.model,
        normalizeContext({ messages: [{ role: 'user', content: 'Hello', timestamp: 0 }] }),
        { apiKey: 'test-key', fetch: mockFetch },
      )
      .result();
    return { resolved, result };
  };

  // Session 1 learns 8192 via 400 adaptation and syncs resolved.model.maxTokens.
  const first = await runSession();
  expect(first.result.stopReason).toBe('stop');
  expect(first.resolved.model.maxTokens).toBe(8192);
  expect(requestBodies.map(b => b.max_tokens)).toEqual([32768, 8192]);

  // Session 2 starts pre-clamped to 8192 and sends 8192 directly with zero 400s.
  const second = await runSession();
  expect(second.result.stopReason).toBe('stop');
  expect(second.resolved.model.maxTokens).toBe(8192);
  expect(second.resolved.maxOutputTokens).toBe(8192);
  expect(requestBodies.map(b => b.max_tokens)).toEqual([32768, 8192, 8192]);
});
