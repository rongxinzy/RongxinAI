import { expect, test, vi } from 'vitest';
import {
  createAssistantMessageEventStream,
  normalizeContext,
  type AssistantMessage,
  type Model,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import { anthropicMessagesApi, isContextOverflow } from '@earendil-works/pi-ai/compat';
import { estimateContextTokens } from '@earendil-works/pi-ai/utils/estimate';
import {
  clampMagpieMaxTokensToContext,
  getLearnedMagpieMaxOutputTokens,
  normalizeContextOverflowErrorMessage,
  parseMaxTokensCeilingFromErrorBody,
  recordLearnedMagpieMaxOutputTokens,
  wrapMagpieNativeApi,
} from './piMagpieApiGuard';
import * as httpIdleTimeout from './piHttpIdleTimeout';

function makeContext(text: string): TranscriptContext {
  return normalizeContext({ messages: [{ role: 'user', content: text, timestamp: 0 }] });
}

function makeModel(window: number, maxTokens = 4096): Model<'openai-completions'> {
  return {
    id: 'test-model',
    name: 'Test Model',
    api: 'openai-completions',
    provider: 'magpie',
    baseUrl: 'http://127.0.0.1:8080/v1',
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false,
    contextWindow: window,
    maxTokens,
  };
}

function makeAssistantError(errorMessage: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: 'openai-completions',
    provider: 'magpie',
    model: 'test-model',
    stopReason: 'error',
    errorMessage,
    timestamp: Date.now(),
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

test.each([1024, 4096, 8192, 32768])(
  'clampMagpieMaxTokensToContext scales reserve margin on %i-token window and throws when exhausted',
  window => {
    const selected = makeModel(window);
    const fixedMargin = Math.min(4096, Math.ceil(window * 0.15));
    const modestInput = makeContext('A short legitimate request.');
    const output = clampMagpieMaxTokensToContext(selected, modestInput, selected.maxTokens);

    expect(output).toBeGreaterThan(1);
    expect(estimateContextTokens(modestInput).tokens + output + fixedMargin).toBeLessThanOrEqual(
      window,
    );
    expect(() =>
      clampMagpieMaxTokensToContext(selected, makeContext('x'.repeat(window * 8)), 100),
    ).toThrow('Context window exceeded');
  },
);

test('normalizeContextOverflowErrorMessage makes llama.cpp error match isContextOverflow idempotently', () => {
  const normalized = normalizeContextOverflowErrorMessage('Context size has been exceeded.');
  expect(normalized).toContain('exceeds the available context size');
  expect(normalizeContextOverflowErrorMessage(normalized)).toBe(normalized);
  expect(isContextOverflow(makeAssistantError(normalized), 32768)).toBe(true);
});

test('keeps tokenizer headroom when a local model advertises its full window as output ceiling', () => {
  const model = makeModel(65536, 65536);
  const context = makeContext('a'.repeat(41016 * 3.5));
  const estimatedInput = estimateContextTokens(context).tokens;
  const output = clampMagpieMaxTokensToContext(model, context, model.maxTokens);
  expect(output).toBeGreaterThan(4096);
  expect(estimatedInput + Math.ceil(estimatedInput * 0.15) + output).toBe(65536);
  // The stricter tokenizer fixture from oversized resume counts this request as 45,249 tokens.
  expect(45249 + output).toBeLessThanOrEqual(model.contextWindow);
  expect(clampMagpieMaxTokensToContext(model, makeContext('Hello'), 1024)).toBe(1024);
});

test('wrapMagpieNativeApi handles undefined mocks and prevents 1-token futile requests on overflow', async () => {
  expect(wrapMagpieNativeApi(undefined as never)).toBeUndefined();

  const innerStream = vi.fn();
  const innerStreamSimple = vi.fn((model, _context, options) => {
    const s = createAssistantMessageEventStream();
    expect(model.contextWindow).toBe(0);
    expect(model.maxTokens).toBe(options?.maxTokens);
    expect(options?.maxTokens).toBeGreaterThan(100);
    s.push({
      type: 'error',
      reason: 'error',
      error: makeAssistantError('Context size has been exceeded.'),
    });
    s.end();
    return s;
  });
  const wrapped = wrapMagpieNativeApi({
    stream: innerStream,
    streamSimple: innerStreamSimple,
  });

  // Exhausted input fails immediately without invoking inner streamSimple.
  const overflowStream = wrapped.streamSimple(makeModel(1024), makeContext('x'.repeat(8192)));
  const overflowResult = await overflowStream.result();
  expect(innerStreamSimple).not.toHaveBeenCalled();
  expect(overflowResult.stopReason).toBe('error');
  expect(isContextOverflow(overflowResult, 1024)).toBe(true);

  // Modest input on small 1024-token window keeps output > 100 and normalizes stream error.
  const smallStream = wrapped.streamSimple(makeModel(1024), makeContext('Hello'));
  const smallResult = await smallStream.result();
  expect(innerStreamSimple).toHaveBeenCalledOnce();
  expect(smallResult.errorMessage).toContain('exceeds the available context size');
  expect(isContextOverflow(smallResult, 1024)).toBe(true);
});

test('wrapMagpieNativeApi rewrites 5xx llama.cpp overflow fetch responses to 400 and preserves unrelated 502s', async () => {
  const capturedStatuses: number[] = [];
  const wrapped = wrapMagpieNativeApi({
    stream: vi.fn((_m, _ctx, opts) => {
      const s = createAssistantMessageEventStream();
      void (async () => {
        const overflowRes = await opts!.fetch!('http://127.0.0.1/overflow');
        capturedStatuses.push(overflowRes.status);
        const gatewayErrRes = await opts!.fetch!('http://127.0.0.1/bad-gateway');
        capturedStatuses.push(gatewayErrRes.status);
        s.end(makeAssistantError(await overflowRes.text()));
      })();
      return s;
    }),
    streamSimple: vi.fn(),
  });

  const mockFetch = vi.fn(async (url: string | URL | Request) => {
    if (String(url).includes('/overflow')) {
      return new Response(
        JSON.stringify({ error: { message: 'Context size has been exceeded.' } }),
        {
          status: 500,
          headers: { 'content-type': 'application/json' },
        },
      );
    }
    return new Response('Bad Gateway', { status: 502 });
  });

  const result = await wrapped
    .stream(makeModel(32768), makeContext('Hi'), { fetch: mockFetch as typeof fetch })
    .result();
  expect(capturedStatuses).toEqual([400, 502]);
  expect(isContextOverflow(result, 32768)).toBe(true);
});

test('wrapMagpieNativeApi enforces valid anthropic-messages thinking.budget_tokens and recovers when room is below 2048', async () => {
  type CapturedAnthropicBody = {
    max_tokens?: number;
    thinking?: { type?: string; budget_tokens?: number };
  };
  const capturedBodies: CapturedAnthropicBody[] = [];
  const captureFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as CapturedAnthropicBody);
    return new Response(JSON.stringify({ error: { message: 'stopped in test' } }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  });

  const wrapped = wrapMagpieNativeApi(anthropicMessagesApi(), createAssistantMessageEventStream);
  const anthropicModel: Model<'anthropic-messages'> = {
    id: 'claude-small-window',
    name: 'Claude Small Window',
    api: 'anthropic-messages',
    provider: 'magpie',
    baseUrl: 'http://127.0.0.1:8080',
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: true,
    contextWindow: 4096,
    maxTokens: 4096,
  };

  // Insufficient output room (< 2048) must trigger context-overflow recovery without hitting fetch.
  for (const [chars, expectedInput, expectedSafe] of [
    [8750, 2500, 981],
    [7000, 2000, 1481],
    [5019, 1434, 2047],
  ] as const) {
    const tightContext = makeContext('a'.repeat(chars));
    expect(estimateContextTokens(tightContext).tokens).toBe(expectedInput);
    expect(
      clampMagpieMaxTokensToContext(anthropicModel, tightContext, anthropicModel.maxTokens),
    ).toBe(expectedSafe);
    const result = await wrapped
      .streamSimple(anthropicModel, tightContext, {
        apiKey: 'test-key',
        reasoning: 'medium',
        fetch: captureFetch as unknown as typeof fetch,
      })
      .result();
    expect(result.stopReason).toBe('error');
    expect(isContextOverflow(result, 4096)).toBe(true);
  }
  expect(captureFetch).not.toHaveBeenCalled();

  // Sufficient room (>= 2048) must satisfy 1024 <= budget_tokens < max_tokens on the real request body.
  const exactBoundaryContext = makeContext('a'.repeat(5015));
  expect(estimateContextTokens(exactBoundaryContext).tokens).toBe(1433);
  await wrapped
    .streamSimple(anthropicModel, exactBoundaryContext, {
      apiKey: 'test-key',
      reasoning: 'medium',
      fetch: captureFetch as unknown as typeof fetch,
    })
    .result();
  expect(capturedBodies[0]?.max_tokens).toBe(2048);
  expect(capturedBodies[0]?.thinking?.budget_tokens).toBe(1024);

  const mediumContext = makeContext('a'.repeat(3500));
  expect(estimateContextTokens(mediumContext).tokens).toBe(1000);
  await wrapped
    .streamSimple(anthropicModel, mediumContext, {
      apiKey: 'test-key',
      reasoning: 'medium',
      fetch: captureFetch as unknown as typeof fetch,
    })
    .result();
  expect(capturedBodies[1]?.max_tokens).toBe(2481);
  expect(capturedBodies[1]?.thinking?.budget_tokens).toBe(1457);

  for (const body of capturedBodies) {
    const budget = body.thinking?.budget_tokens;
    expect(budget).toBeTypeOf('number');
    expect(budget!).toBeGreaterThanOrEqual(1024);
    expect(budget!).toBeLessThan(body.max_tokens!);
  }

  // Adaptive thinking has no fixed budget floor and continues using proportional output clamping.
  const adaptiveModel: Model<'anthropic-messages'> = {
    ...anthropicModel,
    compat: { forceAdaptiveThinking: true },
  };
  await wrapped
    .streamSimple(adaptiveModel, makeContext('a'.repeat(8750)), {
      apiKey: 'test-key',
      reasoning: 'medium',
      fetch: captureFetch as unknown as typeof fetch,
    })
    .result();
  expect(capturedBodies[2]?.max_tokens).toBe(981);
  expect(capturedBodies[2]?.thinking).toMatchObject({ type: 'adaptive' });
  expect(capturedBodies[2]?.thinking?.budget_tokens).toBeUndefined();

  // Static model output ceiling (< 2048) or window (< 2048 even at zero input) cannot be fixed by compaction.
  const callCountBeforeStaticChecks = captureFetch.mock.calls.length;
  const lowMaxTokensModel: Model<'anthropic-messages'> = {
    ...anthropicModel,
    id: 'claude-low-max',
    contextWindow: 65536,
    maxTokens: 1536,
  };
  const lowMaxResult = await wrapped
    .streamSimple(lowMaxTokensModel, makeContext('a'), {
      apiKey: 'test-key',
      reasoning: 'medium',
      fetch: captureFetch as unknown as typeof fetch,
    })
    .result();
  expect(lowMaxResult.stopReason).toBe('error');
  expect(lowMaxResult.errorMessage).toContain('2048');
  expect(lowMaxResult.errorMessage).toContain('1536');
  expect(isContextOverflow(lowMaxResult, 65536)).toBe(false);

  const tinyWindowModel: Model<'anthropic-messages'> = {
    ...anthropicModel,
    id: 'claude-tiny-window',
    contextWindow: 2048,
    maxTokens: 4096,
  };
  const tinyWindowResult = await wrapped
    .streamSimple(tinyWindowModel, makeContext('a'), {
      apiKey: 'test-key',
      reasoning: 'medium',
      fetch: captureFetch as unknown as typeof fetch,
    })
    .result();
  expect(tinyWindowResult.stopReason).toBe('error');
  expect(tinyWindowResult.errorMessage).toContain('2048');
  expect(isContextOverflow(tinyWindowResult, 2048)).toBe(false);
  expect(captureFetch).toHaveBeenCalledTimes(callCountBeforeStaticChecks);
});

test('wrapMagpieNativeApi attaches scoped local idle fetch only for local models when no custom fetch is given', async () => {
  const localFetchSpy = vi.fn(async () => new Response('ok', { status: 200 }));
  const getLocalFetchSpy = vi
    .spyOn(httpIdleTimeout, 'getLocalHttpIdleFetch')
    .mockReturnValue(localFetchSpy as unknown as typeof fetch);
  const originalGlobalFetch = globalThis.fetch;
  const globalFetchMock = vi.fn(async () => new Response('ok', { status: 200 }));
  globalThis.fetch = globalFetchMock as unknown as typeof fetch;

  try {
    const innerStream = vi.fn((_m, _ctx, opts) => {
      const s = createAssistantMessageEventStream();
      void (async () => {
        await opts!.fetch!('http://127.0.0.1/chat');
        s.end(makeAssistantError('done'));
      })();
      return s;
    });

    const localWrapped = wrapMagpieNativeApi(
      { stream: innerStream, streamSimple: innerStream },
      createAssistantMessageEventStream,
      { isLocalModel: true },
    );
    await localWrapped.stream(makeModel(32768), makeContext('Hi')).result();
    expect(getLocalFetchSpy).toHaveBeenCalledOnce();
    expect(localFetchSpy).toHaveBeenCalledOnce();
    expect(globalFetchMock).not.toHaveBeenCalled();

    getLocalFetchSpy.mockClear();
    localFetchSpy.mockClear();

    const cloudWrapped = wrapMagpieNativeApi(
      { stream: innerStream, streamSimple: innerStream },
      createAssistantMessageEventStream,
      { isLocalModel: false },
    );
    await cloudWrapped.stream(makeModel(32768), makeContext('Hi')).result();
    expect(getLocalFetchSpy).not.toHaveBeenCalled();
    expect(localFetchSpy).not.toHaveBeenCalled();
    expect(globalFetchMock).toHaveBeenCalledOnce();
  } finally {
    globalThis.fetch = originalGlobalFetch;
    getLocalFetchSpy.mockRestore();
  }
});

test.each([
  [
    'DeepSeek range',
    JSON.stringify({
      error: { message: 'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]' },
    }),
    8192,
  ],
  [
    'DashScope / Qwen range',
    JSON.stringify({ error: { message: 'Range of max_tokens should be [1, 16384]' } }),
    16384,
  ],
  [
    'OpenAI max_completion_tokens',
    JSON.stringify({
      error: {
        message:
          'max_completion_tokens is too large: 32768. This model supports at most 16384 completion tokens.',
      },
    }),
    16384,
  ],
  ['Proxy <=', JSON.stringify({ error: { message: 'max_tokens must be <= 16384' } }), 16384],
  ['Proxy cannot exceed', 'max_tokens cannot exceed 8192', 8192],
  [
    'Anthropic max_tokens > limit',
    JSON.stringify({
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: 'max_tokens: 32768 > 8192, which is the maximum allowed number of output tokens',
      },
    }),
    8192,
  ],
  [
    'FastAPI Pydantic array detail with ctx.le',
    JSON.stringify({
      detail: [
        {
          loc: ['body', 'max_tokens'],
          msg: 'Input should be less than or equal to 8192',
          ctx: { le: 8192 },
        },
      ],
    }),
    8192,
  ],
  [
    'FastAPI Pydantic array detail msg only',
    JSON.stringify({
      detail: [
        {
          loc: ['body', 'max_completion_tokens'],
          msg: 'Input should be less than or equal to 16384',
        },
      ],
    }),
    16384,
  ],
  [
    'Chinese max_tokens limit phrasing',
    JSON.stringify({ error: { message: '参数 max_tokens 超出限制，最大允许 8192' } }),
    8192,
  ],
  [
    'Chinese max_tokens output length phrasing',
    JSON.stringify({ error: { message: '参数 max_tokens 超出最大输出长度限制，最大允许 8192' } }),
    8192,
  ],
  [
    'English parenthesized max output tokens',
    JSON.stringify({
      error: { message: "Requested max_tokens (32768) exceeds model's max output tokens (8192)" },
    }),
    8192,
  ],
  [
    'English maximum output tokens parenthesized',
    JSON.stringify({
      error: { message: "max_tokens exceeds model's maximum output tokens (8192)" },
    }),
    8192,
  ],
])('parseMaxTokensCeilingFromErrorBody extracts ceiling for %s', (_label, body, expected) => {
  expect(parseMaxTokensCeilingFromErrorBody(body)).toBe(expected);
});

test.each([
  [
    'OpenAI context length overflow',
    JSON.stringify({
      error: {
        message:
          "This model's maximum context length is 8192 tokens. However, your messages resulted in 9000 tokens.",
      },
    }),
  ],
  [
    'Anthropic prompt too long',
    JSON.stringify({
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: 'prompt is too long: 213462 tokens > 200000 maximum',
      },
    }),
  ],
  [
    'Combined input + max_tokens overflow',
    JSON.stringify({
      error: { message: 'input tokens + max_tokens exceeds context length 8192' },
    }),
  ],
  [
    'context_length_exceeded code',
    JSON.stringify({
      error: { code: 'context_length_exceeded', message: 'max_tokens cannot exceed 8192' },
    }),
  ],
  ['Unrelated lower-bound error', JSON.stringify({ error: { message: 'max_tokens must be > 0' } })],
  ['Zero ceiling', JSON.stringify({ error: { message: 'max_tokens cannot exceed 0' } })],
  [
    'Chinese context length overflow',
    JSON.stringify({ error: { message: '上下文长度超出限制，max_tokens 最大允许 8192' } }),
  ],
])('parseMaxTokensCeilingFromErrorBody returns undefined for %s', (_label, body) => {
  expect(parseMaxTokensCeilingFromErrorBody(body)).toBeUndefined();
});

test('wrapMagpieNativeApi adapts to 400 max_tokens ceiling once, clamps turns 2..N, and never loops', async () => {
  const sentBodies: Array<Record<string, unknown>> = [];
  const mockFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    sentBodies.push(body);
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
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  const wrapped = wrapMagpieNativeApi({
    stream: vi.fn((_m, _ctx, opts) => {
      const s = createAssistantMessageEventStream();
      void (async () => {
        const res = await opts!.fetch!('http://127.0.0.1/v1/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': '999' },
          body: JSON.stringify({ model: 'ds', max_tokens: 32768 }),
        });
        s.end(makeAssistantError(String(res.status)));
      })();
      return s;
    }),
    streamSimple: vi.fn(),
  });

  // Turn 1: 32768 -> 400 -> single retry with 8192 -> 200.
  const turn1 = await wrapped
    .stream(makeModel(131072, 32768), makeContext('turn 1'), { fetch: mockFetch as typeof fetch })
    .result();
  expect(turn1.errorMessage).toBe('200');
  expect(sentBodies.map(b => b.max_tokens)).toEqual([32768, 8192]);

  // Turn 2: learned ceiling clamps before first attempt -> zero 400 roundtrips.
  const turn2 = await wrapped
    .stream(makeModel(131072, 32768), makeContext('turn 2'), { fetch: mockFetch as typeof fetch })
    .result();
  expect(turn2.errorMessage).toBe('200');
  expect(sentBodies.map(b => b.max_tokens)).toEqual([32768, 8192, 8192]);

  // Single-retry bound: if upstream still rejects with a lower ceiling on the retry, never loop.
  const loopingFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const nextCap = Math.max(1024, Math.floor(Number(body.max_tokens) / 2));
    return new Response(
      JSON.stringify({ error: { message: `max_tokens cannot exceed ${nextCap}` } }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );
  });
  const freshWrapped = wrapMagpieNativeApi({
    stream: vi.fn((_m, _ctx, opts) => {
      const s = createAssistantMessageEventStream();
      void (async () => {
        const res = await opts!.fetch!('http://127.0.0.1/v1/chat/completions', {
          method: 'POST',
          body: JSON.stringify({ model: 'loop', max_tokens: 32768 }),
        });
        s.end(makeAssistantError(String(res.status)));
      })();
      return s;
    }),
    streamSimple: vi.fn(),
  });
  const loopRes = await freshWrapped
    .stream(makeModel(131072, 32768), makeContext('loop'), {
      fetch: loopingFetch as typeof fetch,
    })
    .result();
  expect(loopRes.errorMessage).toBe('400');
  expect(loopingFetch).toHaveBeenCalledTimes(2);
});

test('wrapMagpieNativeApi adjusts Anthropic thinking.budget_tokens on ceiling clamp and skips invalid <2048 ceilings', async () => {
  const sentBodies: Array<{ max_tokens?: number; thinking?: { budget_tokens?: number } }> = [];
  const anthropicFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      max_tokens?: number;
      thinking?: { budget_tokens?: number };
    };
    sentBodies.push(body);
    if ((body.max_tokens ?? 0) > 8192) {
      return new Response(
        JSON.stringify({
          type: 'error',
          error: {
            type: 'invalid_request_error',
            message:
              'max_tokens: 32768 > 8192, which is the maximum allowed number of output tokens',
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });

  const wrapped = wrapMagpieNativeApi({
    stream: vi.fn((_m, _ctx, opts) => {
      const s = createAssistantMessageEventStream();
      void (async () => {
        const res = await opts!.fetch!('http://127.0.0.1/v1/messages', {
          method: 'POST',
          body: JSON.stringify({
            model: 'claude',
            max_tokens: 32768,
            thinking: { type: 'enabled', budget_tokens: 16384 },
          }),
        });
        s.end(makeAssistantError(String(res.status)));
      })();
      return s;
    }),
    streamSimple: vi.fn(),
  });

  const res = await wrapped
    .stream(makeModel(200000, 32768), makeContext('think'), {
      fetch: anthropicFetch as typeof fetch,
    })
    .result();
  expect(res.errorMessage).toBe('200');
  expect(sentBodies).toEqual([
    { model: 'claude', max_tokens: 32768, thinking: { type: 'enabled', budget_tokens: 16384 } },
    { model: 'claude', max_tokens: 8192, thinking: { type: 'enabled', budget_tokens: 7168 } },
  ]);

  // Ceiling < 2048 with budgeted thinking must NOT retry with an invalid thinking budget.
  const tinyCapFetch = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ error: { message: 'max_tokens: 32768 > 1024, max output tokens' } }),
        { status: 400 },
      ),
  );
  const tinyWrapped = wrapMagpieNativeApi({
    stream: vi.fn((_m, _ctx, opts) => {
      const s = createAssistantMessageEventStream();
      void (async () => {
        const tinyRes = await opts!.fetch!('http://127.0.0.1/v1/messages', {
          method: 'POST',
          body: JSON.stringify({
            model: 'claude',
            max_tokens: 32768,
            thinking: { type: 'enabled', budget_tokens: 2048 },
          }),
        });
        s.end(makeAssistantError(String(tinyRes.status)));
      })();
      return s;
    }),
    streamSimple: vi.fn(),
  });
  const tinyResult = await tinyWrapped
    .stream(makeModel(200000, 32768), makeContext('think'), {
      fetch: tinyCapFetch as typeof fetch,
    })
    .result();
  expect(tinyResult.errorMessage).toBe('400');
  expect(tinyCapFetch).toHaveBeenCalledTimes(1);
});

test('wrapMagpieNativeApi rewrites HTTP 200 JSON error envelopes and leaves normal JSON/SSE untouched', async () => {
  const cases = [
    {
      name: 'auth invalid_api_key',
      body: JSON.stringify({ error: { message: 'Invalid API key', code: 'invalid_api_key' } }),
      contentType: 'application/json',
      expectedStatus: 401,
    },
    {
      name: 'anthropic authentication_error',
      body: JSON.stringify({
        type: 'error',
        error: { type: 'authentication_error', message: 'Invalid x-api-key' },
      }),
      contentType: 'application/json; charset=utf-8',
      expectedStatus: 401,
    },
    {
      name: 'insufficient_quota',
      body: JSON.stringify({
        error: { message: 'Insufficient quota', code: 'insufficient_quota' },
      }),
      contentType: 'application/json',
      expectedStatus: 402,
    },
    {
      name: 'rate_limit',
      body: JSON.stringify({ error: { message: 'Rate limit exceeded', code: 'rate_limit' } }),
      contentType: 'application/json',
      expectedStatus: 429,
    },
    {
      name: 'generic JSON error',
      body: JSON.stringify({ error: { message: 'Invalid model parameter' } }),
      contentType: 'application/json',
      expectedStatus: 400,
    },
    {
      name: 'normal JSON success',
      body: JSON.stringify({ id: 'chatcmpl-1', choices: [], error: null }),
      contentType: 'application/json',
      expectedStatus: 200,
    },
    {
      name: 'empty error object ignored',
      body: JSON.stringify({ ok: true, error: {} }),
      contentType: 'application/json',
      expectedStatus: 200,
    },
    {
      name: 'SSE stream untouched',
      body: 'data: {"error":{"message":"in sse"}}\n\n',
      contentType: 'text/event-stream',
      expectedStatus: 200,
    },
  ];

  for (const c of cases) {
    let observedStatus = 0;
    let observedBody = '';
    const wrapped = wrapMagpieNativeApi({
      stream: vi.fn((_m, _ctx, opts) => {
        const s = createAssistantMessageEventStream();
        void (async () => {
          const res = await opts!.fetch!('http://127.0.0.1/v1/chat/completions', {
            method: 'POST',
            body: JSON.stringify({ model: 'm', max_tokens: 4096 }),
          });
          observedStatus = res.status;
          observedBody = await res.text();
          s.end(makeAssistantError('done'));
        })();
        return s;
      }),
      streamSimple: vi.fn(),
    });
    const mockFetch = vi.fn(
      async () =>
        new Response(c.body, {
          status: 200,
          headers: { 'content-type': c.contentType },
        }),
    );
    await wrapped
      .stream(makeModel(32768), makeContext('hi'), { fetch: mockFetch as typeof fetch })
      .result();
    expect(observedStatus, c.name).toBe(c.expectedStatus);
    expect(observedBody, c.name).toBe(c.body);
  }
});

test('wrapMagpieNativeApi shares learned ceiling by cacheKey, syncs model.maxTokens, and enforces <2048 thinking floor', async () => {
  const cacheKey = 'http://127.0.0.1:59901/|anthropic/claude-strict-1500';
  expect(getLearnedMagpieMaxOutputTokens(cacheKey)).toBeUndefined();

  const sentBodies: Array<Record<string, unknown>> = [];
  const mockFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    sentBodies.push(body);
    if (Number(body.max_tokens) > 1500) {
      return new Response(
        JSON.stringify({
          detail: [
            {
              loc: ['body', 'max_tokens'],
              msg: 'Input should be less than or equal to 1500',
              ctx: { le: 1500 },
            },
          ],
        }),
        { status: 422, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  const wrapped1 = wrapMagpieNativeApi(anthropicMessagesApi(), createAssistantMessageEventStream, {
    ceilingCacheKey: cacheKey,
  });
  const model1: Model<'anthropic-messages'> = {
    id: 'anthropic/claude-strict-1500',
    name: 'Claude Strict 1500',
    api: 'anthropic-messages',
    provider: 'magpie',
    baseUrl: 'http://127.0.0.1:59901',
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: true,
    contextWindow: 8192,
    maxTokens: 8192,
  };

  // Turn 1 (thinking off): 422 Pydantic array adapts to 1500 and syncs live model.maxTokens.
  await wrapped1
    .streamSimple(model1, makeContext('hello'), {
      apiKey: 'test-key',
      fetch: mockFetch as unknown as typeof fetch,
    })
    .result();
  expect(sentBodies.map(b => b.max_tokens)).toEqual([6961, 1500]);
  expect(model1.maxTokens).toBe(1500);
  expect(getLearnedMagpieMaxOutputTokens(cacheKey)).toBe(1500);

  // Turn 2 on a fresh wrapped API sharing cacheKey with thinking enabled must fail before fetch.
  const wrapped2 = wrapMagpieNativeApi(anthropicMessagesApi(), createAssistantMessageEventStream, {
    ceilingCacheKey: cacheKey,
  });
  const model2: Model<'anthropic-messages'> = { ...model1, maxTokens: 8192 };
  const callsBefore = mockFetch.mock.calls.length;
  const thinkResult = await wrapped2
    .streamSimple(model2, makeContext('think now'), {
      apiKey: 'test-key',
      reasoning: 'low',
      fetch: mockFetch as unknown as typeof fetch,
    })
    .result();
  expect(mockFetch).toHaveBeenCalledTimes(callsBefore);
  expect(model2.maxTokens).toBe(1500);
  expect(thinkResult.stopReason).toBe('error');
  expect(thinkResult.errorMessage).toContain('Budgeted thinking requires at least 2048');
  expect(thinkResult.errorMessage).toContain('1500');

  // Cache is bounded to 256 entries and keeps the tightest recorded ceiling.
  expect(recordLearnedMagpieMaxOutputTokens(cacheKey, 2000)).toBe(1500);
  expect(recordLearnedMagpieMaxOutputTokens(cacheKey, 1200)).toBe(1200);
  expect(getLearnedMagpieMaxOutputTokens(cacheKey)).toBe(1200);
});

test('wrapMagpieNativeApi adapts 422/400 ceiling for Uint8Array, Buffer, ArrayBuffer, and Request fetch bodies', async () => {
  const payload = JSON.stringify({ model: 'ds', max_tokens: 32768 });
  const encoded = new TextEncoder().encode(payload);
  const bodyVariants: Array<{
    name: string;
    invoke: (f: typeof fetch) => Promise<Response>;
  }> = [
    {
      name: 'Uint8Array',
      invoke: f =>
        f('http://127.0.0.1/v1/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: encoded,
        }),
    },
    {
      name: 'Buffer',
      invoke: f =>
        f('http://127.0.0.1/v1/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(payload, 'utf8'),
        }),
    },
    {
      name: 'ArrayBuffer',
      invoke: f =>
        f('http://127.0.0.1/v1/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength),
        }),
    },
    {
      name: 'Request',
      invoke: f =>
        f(
          new Request('http://127.0.0.1/v1/chat/completions', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: payload,
          }),
        ),
    },
  ];

  for (const variant of bodyVariants) {
    const observedMaxTokens: number[] = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const text =
        typeof init?.body === 'string'
          ? init.body
          : init?.body instanceof ArrayBuffer
            ? new TextDecoder().decode(new Uint8Array(init.body))
            : ArrayBuffer.isView(init?.body)
              ? new TextDecoder().decode(init.body)
              : input instanceof Request
                ? await input.text()
                : '{}';
      const parsed = JSON.parse(text) as { max_tokens?: number };
      observedMaxTokens.push(Number(parsed.max_tokens));
      if (Number(parsed.max_tokens) > 8192) {
        return new Response(JSON.stringify({ detail: 'max_tokens must be <= 8192' }), {
          status: 422,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const wrapped = wrapMagpieNativeApi({
      stream: vi.fn((_m, _ctx, opts) => {
        const s = createAssistantMessageEventStream();
        void (async () => {
          const res = await variant.invoke(opts!.fetch!);
          s.end(makeAssistantError(String(res.status)));
        })();
        return s;
      }),
      streamSimple: vi.fn(),
    });

    const res = await wrapped
      .stream(makeModel(131072, 32768), makeContext('hi'), { fetch: mockFetch as typeof fetch })
      .result();
    expect(res.errorMessage, variant.name).toBe('200');
    expect(observedMaxTokens, variant.name).toEqual([32768, 8192]);
  }
});
