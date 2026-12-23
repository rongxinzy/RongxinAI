/**
 * Provider transport guards for the Pi native API registered through Magpie.
 *
 * Replaces the dropped @earendil-works/pi-ai patches inside the host runtime:
 * 1. Proportional context-window output clamping (prevents 4096-token fixed
 *    reserve starvation on small models and 1-token futile requests on overflow).
 * 2. Normalization of llama.cpp "Context size has been exceeded." HTTP/SSE
 *    errors (and rewriting 5xx overflow statuses to 400) so Pi's native
 *    isContextOverflow() recognizes them without wasting retries.
 * 3. Single-retry adaptive clamping for HTTP 400 server-stated max-output
 *    ceiling rejections (e.g. strict 8K/16K DeepSeek/DashScope/OpenAI/Anthropic
 *    endpoints), remembering the learned ceiling per wrapped API instance.
 */

import type {
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  TranscriptContext,
  Usage,
} from '@earendil-works/pi-ai';
import type { ApiStreamFunction, ApiStreamSimpleFunction } from '@earendil-works/pi-ai/compat';
import {
  normalizeLlamaCppOverflowBody,
  normalizeLlamaCppOverflowMessage,
} from '../llamacppModelGateway';
import { getLocalHttpIdleFetch } from './piHttpIdleTimeout';

const CONTEXT_SAFETY_TOKENS = 4096;
const CONTEXT_SAFETY_RATIO = 0.15;
const MIN_OUTPUT_WITH_RATIO_MARGIN = 32768;
const MIN_MAX_TOKENS = 1;
const MIN_ANTHROPIC_THINKING_BUDGET = 1024;
const MIN_ANTHROPIC_ANSWER_TOKENS = 1024;
const MIN_ANTHROPIC_BUDGETED_THINKING_MAX_TOKENS =
  MIN_ANTHROPIC_THINKING_BUDGET + MIN_ANTHROPIC_ANSWER_TOKENS;
const DEFAULT_THINKING_BUDGETS = {
  minimal: 1024,
  low: 2048,
  medium: 8192,
  high: 16384,
} as const;
const CHARS_PER_TOKEN = 3.5;
const ESTIMATED_IMAGE_CHARS = 4800;
const MAX_OUTPUT_TOKEN_FIELDS = [
  'max_tokens',
  'max_completion_tokens',
  'max_output_tokens',
] as const;

const CONTEXT_OVERFLOW_EXCLUSION_RE =
  /(?:\bmaximum\s+context\s+length\b|\bcontext\s+(?:length|window|size)\b|\bprompt\s+is\s+too\s+long\b|\binput\s+is\s+too\s+long\b|\btoo\s+many\s+(?:input\s+)?tokens\s+in\s+(?:your\s+)?(?:messages|prompt)\b|\bexceeds?\s+(?:the\s+)?(?:available\s+|remaining\s+)?context\b|\b(?:input|prompt)\s+tokens?\s*\+|\+\s*max_(?:completion_|output_)?tokens\b)/i;

const MAX_TOKENS_CEILING_PATTERNS: readonly RegExp[] = [
  // DeepSeek / DashScope / Qwen: "valid range of max_tokens is [1, 8192]", "Range of max_tokens should be [1, 16384]"
  /\b(?:valid\s+)?range\s+of\s+max_(?:completion_|output_)?tokens\s+(?:is|should\s+be|must\s+be)\s*\[\s*\d+\s*,\s*(\d+)\s*\]/i,
  // Generic range: "max_tokens must be in [1, 8192]" or "max_tokens must be between 1 and 8192"
  /\bmax_(?:completion_|output_)?tokens\b[^.\n]{0,40}?(?:\[\s*\d+\s*,\s*(\d+)\s*\]|\bbetween\s+\d+\s+and\s+(\d+)\b)/i,
  // OpenAI / proxies: "max_completion_tokens is too large: 32768. This model supports at most 16384 completion tokens."
  /\bmax_(?:completion_|output_)?tokens\b[^.\n]*?\btoo\s+large\b[^.\n]*\.\s*[^.\n]*?\bsupports?\s+at\s+most\s+(\d+)\s+(?:completion|output)\s+tokens?\b/i,
  // Anthropic / proxies: "max_tokens: 32768 > 8192, which is the maximum allowed number of output tokens"
  /\bmax_(?:completion_|output_)?tokens\s*[:=]?\s*\d+\s*>\s*(\d+)\b/i,
  // Explicit upper-bound comparator: "max_tokens must be <= 16384", "max_tokens cannot exceed 8192"
  /\bmax_(?:completion_|output_)?tokens\b(?:\s*\(?\d+\)?)?\s*(?:(?:must|should)\s+be\s*(?:<=|less\s+than\s+or\s+equal\s+to|at\s+most)|<=|(?:cannot|can\s*not|must\s+not|should\s+not|may\s+not)\s+exceed|exceeds?(?:\s+(?:the\s+)?(?:maximum|max|limit)(?:\s+of)?)?)\s*(\d+)\b/i,
];

interface LearnedMaxOutputTokensState {
  get(): number | undefined;
  set(limit: number): void;
}

export type MagpieNativeApiSurface = {
  stream: ApiStreamFunction;
  streamSimple: ApiStreamSimpleFunction;
};

export function normalizeContextOverflowErrorMessage(message: string): string {
  return normalizeLlamaCppOverflowMessage(message);
}

function extractErrorMessageText(bodyText: string): { text: string; isContextLengthCode: boolean } {
  const trimmed = bodyText.trim();
  if (!trimmed.startsWith('{')) return { text: bodyText, isContextLengthCode: false };
  try {
    const parsed = JSON.parse(trimmed) as {
      code?: unknown;
      error?: string | { message?: unknown; detail?: unknown; code?: unknown };
      message?: unknown;
      detail?: unknown;
    };
    const code =
      typeof parsed.error === 'object' &&
      parsed.error !== null &&
      typeof parsed.error.code === 'string'
        ? parsed.error.code
        : typeof parsed.code === 'string'
          ? parsed.code
          : '';
    const isContextLengthCode = code.toLowerCase() === 'context_length_exceeded';
    const parts: string[] = [];
    if (typeof parsed.error === 'string') {
      parts.push(parsed.error);
    } else if (parsed.error && typeof parsed.error === 'object') {
      if (typeof parsed.error.message === 'string') parts.push(parsed.error.message);
      if (typeof parsed.error.detail === 'string') parts.push(parsed.error.detail);
    }
    if (typeof parsed.message === 'string') parts.push(parsed.message);
    if (typeof parsed.detail === 'string') parts.push(parsed.detail);
    return { text: parts.length > 0 ? parts.join('\n') : bodyText, isContextLengthCode };
  } catch {
    return { text: bodyText, isContextLengthCode: false };
  }
}

/**
 * Extracts a positive integer max-output ceiling ONLY from explicit HTTP 400
 * max-output parameter limit rejections. Returns `undefined` for context-length
 * or prompt-length overflow errors so Pi handles compaction normally.
 */
export function parseMaxTokensCeilingFromErrorBody(bodyText: string): number | undefined {
  if (!bodyText) return undefined;
  const { text, isContextLengthCode } = extractErrorMessageText(bodyText);
  if (!text || isContextLengthCode || CONTEXT_OVERFLOW_EXCLUSION_RE.test(text)) {
    return undefined;
  }
  for (const pattern of MAX_TOKENS_CEILING_PATTERNS) {
    const match = pattern.exec(text);
    const raw = match?.[1] ?? match?.[2];
    if (!raw) continue;
    const parsed = Number.parseInt(raw, 10);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return undefined;
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? 'undefined';
  } catch {
    return '[unserializable]';
  }
}

function calculateUsageTokens(usage: Usage): number {
  return usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

function extractPlainText(
  content: string | ReadonlyArray<{ type: string; text?: string }>,
): string {
  if (typeof content === 'string') return content;
  return content
    .filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text ?? '')
    .join('\n');
}

function estimateContentTokens(content: unknown): number {
  if (typeof content === 'string') {
    return Math.ceil(content.length / CHARS_PER_TOKEN);
  }
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (const block of content as ReadonlyArray<{ type?: unknown; text?: unknown }>) {
    chars +=
      block?.type === 'text' && typeof block.text === 'string'
        ? block.text.length
        : ESTIMATED_IMAGE_CHARS;
  }
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

function estimateSingleMessageTokens(message: TranscriptContext['messages'][number]): number {
  const msg = message as unknown as Record<string, unknown>;
  if (msg.role === 'system') {
    const parts = [
      extractPlainText(msg.content as string | Array<{ type: string; text?: string }>),
    ];
    const sections = msg.sections as Record<string, string | null> | undefined;
    if (sections) {
      for (const value of Object.values(sections)) {
        if (value !== null) parts.push(value);
      }
    }
    const systemText = parts.filter(part => part.length > 0).join('\n\n');
    const toolsAdded =
      Array.isArray(msg.toolsAdded) && msg.toolsAdded.length > 0
        ? Math.ceil(safeJsonStringify(msg.toolsAdded).length / CHARS_PER_TOKEN)
        : 0;
    const toolsRemoved =
      Array.isArray(msg.toolsRemoved) && msg.toolsRemoved.length > 0
        ? Math.ceil(safeJsonStringify(msg.toolsRemoved).length / CHARS_PER_TOKEN)
        : 0;
    return Math.ceil(systemText.length / CHARS_PER_TOKEN) + toolsAdded + toolsRemoved;
  }
  if (msg.role === 'user' || msg.role === 'toolResult') {
    return estimateContentTokens(msg.content);
  }
  const content = Array.isArray(msg.content) ? msg.content : [];
  let chars = 0;
  for (const rawBlock of content) {
    if (!rawBlock || typeof rawBlock !== 'object') continue;
    const block = rawBlock as {
      type?: unknown;
      text?: unknown;
      thinking?: unknown;
      name?: unknown;
      arguments?: unknown;
    };
    if (block.type === 'text' && typeof block.text === 'string') {
      chars += block.text.length;
    } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
      chars += block.thinking.length;
    } else {
      chars += String(block.name ?? '').length + safeJsonStringify(block.arguments).length;
    }
  }
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

// Local mirror of @earendil-works/pi-ai/utils/estimate keeps CJS compile:electron free of ESM-only imports.
function estimatePiContextTokens(context: TranscriptContext): number {
  const messages = context.messages;
  let latestPrefixTimestamp = Number.NEGATIVE_INFINITY;
  let usageInfo: { usage: Usage; index: number } | undefined;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i] as unknown as Partial<AssistantMessage> & { timestamp?: number };
    if (message.role === 'assistant') {
      const usageAppliesToPrefix = (message.timestamp ?? 0) >= latestPrefixTimestamp;
      if (
        usageAppliesToPrefix &&
        message.stopReason !== 'aborted' &&
        message.stopReason !== 'error' &&
        message.usage &&
        calculateUsageTokens(message.usage) > 0
      ) {
        usageInfo = { usage: message.usage, index: i };
      }
    }
    latestPrefixTimestamp = Math.max(latestPrefixTimestamp, message.timestamp ?? 0);
  }
  if (usageInfo) {
    let trailing = 0;
    for (let i = usageInfo.index + 1; i < messages.length; i++) {
      trailing += estimateSingleMessageTokens(messages[i]);
    }
    return calculateUsageTokens(usageInfo.usage) + trailing;
  }
  let total = 0;
  for (const message of messages) {
    total += estimateSingleMessageTokens(message);
  }
  return total;
}

function clampWithInputAndFixedMargin(
  contextWindow: number,
  input: number,
  fixedMargin: number,
  maxTokens: number,
): number {
  if (contextWindow <= 0) {
    return Math.max(MIN_MAX_TOKENS, maxTokens);
  }
  const margin = Math.max(fixedMargin, Math.ceil(input * CONTEXT_SAFETY_RATIO));
  let room = contextWindow - input - margin;
  if (room < MIN_OUTPUT_WITH_RATIO_MARGIN) {
    room = Math.min(MIN_OUTPUT_WITH_RATIO_MARGIN, contextWindow - input - fixedMargin);
  }
  return Math.min(maxTokens, Math.max(MIN_MAX_TOKENS, room));
}

function usesAnthropicBudgetedThinking(
  model: { api: string; reasoning?: boolean; compat?: unknown },
  options?: { reasoning?: string },
): boolean {
  const compat = model.compat as { forceAdaptiveThinking?: boolean } | undefined;
  return (
    model.api === 'anthropic-messages' &&
    model.reasoning === true &&
    Boolean(options?.reasoning) &&
    compat?.forceAdaptiveThinking !== true
  );
}

function resolveThinkingBudget(
  reasoning: string,
  customBudgets?: Partial<Record<keyof typeof DEFAULT_THINKING_BUDGETS, number>>,
): number {
  const clamped =
    reasoning === 'xhigh' || reasoning === 'max'
      ? 'high'
      : (reasoning as keyof typeof DEFAULT_THINKING_BUDGETS);
  return (
    customBudgets?.[clamped] ?? DEFAULT_THINKING_BUDGETS[clamped] ?? DEFAULT_THINKING_BUDGETS.medium
  );
}

function createLocalAssistantMessageEventStream(): AssistantMessageEventStream {
  const queue: AssistantMessageEvent[] = [];
  const waiters: Array<(result: IteratorResult<AssistantMessageEvent>) => void> = [];
  let done = false;
  let resolveFinalResult!: (message: AssistantMessage) => void;
  const finalResultPromise = new Promise<AssistantMessage>(resolve => {
    resolveFinalResult = resolve;
  });

  const stream = {
    push(event: AssistantMessageEvent) {
      if (done) return;
      if (event.type === 'done') {
        done = true;
        resolveFinalResult(event.message);
      } else if (event.type === 'error') {
        done = true;
        resolveFinalResult(event.error);
      }
      const waiter = waiters.shift();
      if (waiter) {
        waiter({ value: event, done: false });
      } else {
        queue.push(event);
      }
    },
    end(result?: AssistantMessage) {
      done = true;
      if (result !== undefined) {
        resolveFinalResult(result);
      }
      while (waiters.length > 0) {
        waiters.shift()!({ value: undefined, done: true });
      }
    },
    async *[Symbol.asyncIterator](): AsyncIterator<AssistantMessageEvent> {
      while (true) {
        if (queue.length > 0) {
          yield queue.shift()!;
        } else if (done) {
          return;
        } else {
          const next = await new Promise<IteratorResult<AssistantMessageEvent>>(resolve =>
            waiters.push(resolve),
          );
          if (next.done) return;
          yield next.value;
        }
      }
    },
    result(): Promise<AssistantMessage> {
      return finalResultPromise;
    },
  };
  return stream as unknown as AssistantMessageEventStream;
}

/**
 * Proportional replacement for upstream `clampMaxTokensToContext`: scales the
 * fixed reserve margin on small context windows and throws an explicit overflow
 * error instead of emitting a 1-token request when no output budget remains.
 */
export function clampMagpieMaxTokensToContext(
  model: { contextWindow: number },
  context: TranscriptContext,
  maxTokens: number,
  precomputedInput?: number,
): number {
  if (model.contextWindow <= 0) {
    return Math.max(MIN_MAX_TOKENS, maxTokens);
  }
  const input = precomputedInput ?? estimatePiContextTokens(context);
  const fixedMargin = Math.min(
    CONTEXT_SAFETY_TOKENS,
    Math.ceil(model.contextWindow * CONTEXT_SAFETY_RATIO),
  );
  const margin = Math.max(fixedMargin, Math.ceil(input * CONTEXT_SAFETY_RATIO));
  // Retain the estimate margin even when output room is small; dropping it can overflow a full-window output ceiling.
  const room = model.contextWindow - input - margin;
  if (room < MIN_MAX_TOKENS) {
    throw new Error(
      `Context window exceeded: estimated input ${input} leaves no output budget in ${model.contextWindow} tokens`,
    );
  }
  return Math.min(maxTokens, Math.max(MIN_MAX_TOKENS, room));
}

function buildErrorAssistantMessage(
  model: { api: AssistantMessage['api']; provider: string; id: string },
  errorMessage: string,
): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'error',
    errorMessage,
    timestamp: Date.now(),
  };
}

function createImmediateOverflowErrorStream(
  model: { api: AssistantMessage['api']; provider: string; id: string },
  errorMessage: string,
  createEventStream: () => AssistantMessageEventStream,
) {
  const stream = createEventStream();
  const message = buildErrorAssistantMessage(model, errorMessage);
  stream.push({ type: 'error', reason: 'error', error: message });
  stream.end(message);
  return stream;
}

function tryParseJsonPostBody(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Record<string, unknown> | undefined {
  const method =
    init?.method ??
    (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET');
  if (method.toUpperCase() !== 'POST') return undefined;
  if (typeof init?.body !== 'string') return undefined;
  const trimmed = init.body.trimStart();
  if (!trimmed.startsWith('{')) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function clampJsonMaxOutputTokensBody(
  payload: Record<string, unknown>,
  ceiling: number,
): Record<string, unknown> | undefined {
  if (!Number.isSafeInteger(ceiling) || ceiling <= 0) return undefined;
  const sentFields: Array<readonly [(typeof MAX_OUTPUT_TOKEN_FIELDS)[number], number]> = [];
  for (const field of MAX_OUTPUT_TOKEN_FIELDS) {
    const value = payload[field];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      sentFields.push([field, value]);
    }
  }
  if (sentFields.length === 0) return undefined;
  const sentMax = Math.max(...sentFields.map(([, value]) => value));
  if (ceiling >= sentMax) return undefined;

  const thinking =
    payload.thinking && typeof payload.thinking === 'object' && !Array.isArray(payload.thinking)
      ? (payload.thinking as Record<string, unknown>)
      : undefined;
  const budgetTokens =
    typeof thinking?.budget_tokens === 'number' && Number.isFinite(thinking.budget_tokens)
      ? thinking.budget_tokens
      : undefined;
  if (budgetTokens !== undefined && ceiling < MIN_ANTHROPIC_BUDGETED_THINKING_MAX_TOKENS) {
    return undefined;
  }

  const nextPayload: Record<string, unknown> = { ...payload };
  for (const [field, value] of sentFields) {
    if (value > ceiling) {
      nextPayload[field] = ceiling;
    }
  }
  if (budgetTokens !== undefined && budgetTokens >= ceiling) {
    nextPayload.thinking = {
      ...thinking,
      budget_tokens: Math.max(MIN_ANTHROPIC_THINKING_BUDGET, ceiling - MIN_ANTHROPIC_ANSWER_TOKENS),
    };
  }
  return nextPayload;
}

function withJsonBody(
  init: RequestInit | undefined,
  payload: Record<string, unknown>,
): RequestInit {
  const body = JSON.stringify(payload);
  if (!init?.headers) return { ...init, body };
  const headers = new Headers(init.headers);
  if (!headers.has('content-length')) return { ...init, body };
  headers.delete('content-length');
  return { ...init, headers, body };
}

function wrapFetchWithOverflowNormalization(
  baseFetch: typeof fetch = globalThis.fetch,
  ceilingState?: LearnedMaxOutputTokensState,
): typeof fetch {
  const normalizeLlamaCpp5xx = async (response: Response): Promise<Response> => {
    if (response.ok || response.status < 500) {
      return response;
    }
    const bodyText = await response.clone().text();
    const normalizedBody = normalizeLlamaCppOverflowBody(bodyText);
    if (normalizedBody === bodyText) {
      return response;
    }
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    headers.delete('content-encoding');
    return new Response(normalizedBody, {
      status: 400,
      statusText: 'Bad Request',
      headers,
    });
  };

  return async (input, init) => {
    let effectiveInit = init;
    let requestPayload = ceilingState ? tryParseJsonPostBody(input, init) : undefined;
    if (requestPayload && ceilingState) {
      const learned = ceilingState.get();
      if (learned !== undefined) {
        const clamped = clampJsonMaxOutputTokensBody(requestPayload, learned);
        if (clamped) {
          requestPayload = clamped;
          effectiveInit = withJsonBody(init, clamped);
        }
      }
    }

    const response = await baseFetch(input, effectiveInit);
    if (
      response.status === 400 &&
      requestPayload &&
      ceilingState &&
      !effectiveInit?.signal?.aborted
    ) {
      const bodyText = await response.clone().text();
      if (effectiveInit?.signal?.aborted) {
        return response;
      }
      const ceiling = parseMaxTokensCeilingFromErrorBody(bodyText);
      if (ceiling !== undefined) {
        const clamped = clampJsonMaxOutputTokensBody(requestPayload, ceiling);
        if (clamped) {
          ceilingState.set(ceiling);
          void response.body?.cancel().catch(() => {});
          const retryResponse = await baseFetch(input, withJsonBody(effectiveInit, clamped));
          return normalizeLlamaCpp5xx(retryResponse);
        }
      }
    }

    return normalizeLlamaCpp5xx(response);
  };
}

function normalizeErrorMessageOnAssistant(message: AssistantMessage | undefined): void {
  if (message?.errorMessage) {
    message.errorMessage = normalizeLlamaCppOverflowMessage(message.errorMessage);
  }
}

function wrapStreamWithOverflowNormalization(
  model: { api: AssistantMessage['api']; provider: string; id: string },
  source: ReturnType<ApiStreamFunction>,
  createEventStream: () => AssistantMessageEventStream,
) {
  const outer = createEventStream();
  void (async () => {
    let lastResult: AssistantMessage | undefined;
    try {
      for await (const event of source) {
        if (event.type === 'error') {
          normalizeErrorMessageOnAssistant(event.error);
          lastResult = event.error;
        } else if (event.type === 'done') {
          lastResult = event.message;
        }
        outer.push(event);
      }
      if (typeof source.result === 'function') {
        const result = await source.result();
        normalizeErrorMessageOnAssistant(result);
        lastResult = result;
      }
      outer.end(lastResult);
    } catch (error) {
      const messageText = normalizeLlamaCppOverflowMessage(
        error instanceof Error ? error.message : String(error),
      );
      const failure = buildErrorAssistantMessage(model, messageText);
      outer.push({ type: 'error', reason: 'error', error: failure });
      outer.end(failure);
    }
  })();
  return outer;
}

export function wrapMagpieNativeApi<TApi extends MagpieNativeApiSurface>(
  nativeApi: TApi,
  createEventStream: () => AssistantMessageEventStream = createLocalAssistantMessageEventStream,
  apiOptions?: { isLocalModel?: boolean },
): TApi {
  if (!nativeApi) return nativeApi;
  let learnedMaxOutputTokens: number | undefined;
  const ceilingState: LearnedMaxOutputTokensState = {
    get: () => learnedMaxOutputTokens,
    set: limit => {
      learnedMaxOutputTokens =
        learnedMaxOutputTokens === undefined ? limit : Math.min(learnedMaxOutputTokens, limit);
    },
  };
  return {
    ...nativeApi,
    stream: (model, context, options) => {
      const baseFetch =
        options?.fetch ?? (apiOptions?.isLocalModel ? getLocalHttpIdleFetch() : undefined);
      const guardedFetch = wrapFetchWithOverflowNormalization(baseFetch, ceilingState);
      const nextOptions = options ? { ...options, fetch: guardedFetch } : { fetch: guardedFetch };
      return wrapStreamWithOverflowNormalization(
        model,
        nativeApi.stream(model, context, nextOptions),
        createEventStream,
      );
    },
    streamSimple: (model, context, options) => {
      const requestedMaxTokens = options?.maxTokens ?? model.maxTokens;
      const estimatedInput = model.contextWindow > 0 ? estimatePiContextTokens(context) : 0;
      let safeMaxTokens: number;
      let maxOutputCeiling: number;
      try {
        safeMaxTokens = clampMagpieMaxTokensToContext(
          model,
          context,
          requestedMaxTokens,
          estimatedInput,
        );
        maxOutputCeiling =
          requestedMaxTokens === model.maxTokens
            ? safeMaxTokens
            : clampMagpieMaxTokensToContext(model, context, model.maxTokens, estimatedInput);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return createImmediateOverflowErrorStream(model, message, createEventStream);
      }
      const budgetedAnthropicThinking = usesAnthropicBudgetedThinking(model, options);
      const thinkingBudget = budgetedAnthropicThinking
        ? resolveThinkingBudget(options!.reasoning!, options?.thinkingBudgets)
        : 0;
      const targetMaxTokens = budgetedAnthropicThinking
        ? Math.min(safeMaxTokens + thinkingBudget, maxOutputCeiling)
        : safeMaxTokens;
      const upstreamClamped = clampWithInputAndFixedMargin(
        model.contextWindow,
        estimatedInput,
        CONTEXT_SAFETY_TOKENS,
        targetMaxTokens,
      );
      const bypassUpstreamFixedReserve =
        model.contextWindow > 0 && upstreamClamped < targetMaxTokens;
      if (budgetedAnthropicThinking) {
        const effectiveMaxTokens =
          model.contextWindow > 0
            ? bypassUpstreamFixedReserve
              ? targetMaxTokens
              : upstreamClamped
            : targetMaxTokens;
        if (effectiveMaxTokens < MIN_ANTHROPIC_BUDGETED_THINKING_MAX_TOKENS) {
          const unclippedTarget = Math.min(requestedMaxTokens + thinkingBudget, model.maxTokens);
          const fixedMargin = Math.min(
            CONTEXT_SAFETY_TOKENS,
            Math.ceil(model.contextWindow * CONTEXT_SAFETY_RATIO),
          );
          const maxWindowOutputAtZeroInput =
            model.contextWindow > 0 ? model.contextWindow - fixedMargin : Number.POSITIVE_INFINITY;
          const canRecoverByCompaction =
            model.contextWindow > 0 &&
            unclippedTarget >= MIN_ANTHROPIC_BUDGETED_THINKING_MAX_TOKENS &&
            maxWindowOutputAtZeroInput >= MIN_ANTHROPIC_BUDGETED_THINKING_MAX_TOKENS;
          const message = canRecoverByCompaction
            ? `Context window exceeded: estimated input ${estimatedInput} leaves ${effectiveMaxTokens} output tokens in ${model.contextWindow} tokens, below the ${MIN_ANTHROPIC_BUDGETED_THINKING_MAX_TOKENS}-token minimum required for budgeted thinking`
            : `Budgeted thinking requires at least ${MIN_ANTHROPIC_BUDGETED_THINKING_MAX_TOKENS} max output tokens, but model "${model.id}" only allows ${Math.min(unclippedTarget, maxWindowOutputAtZeroInput)}`;
          return createImmediateOverflowErrorStream(model, message, createEventStream);
        }
      }
      const upstreamModel = bypassUpstreamFixedReserve
        ? { ...model, contextWindow: 0, maxTokens: targetMaxTokens }
        : model;
      const baseFetch =
        options?.fetch ?? (apiOptions?.isLocalModel ? getLocalHttpIdleFetch() : undefined);
      const guardedFetch = wrapFetchWithOverflowNormalization(baseFetch, ceilingState);
      const upstreamOptions = {
        ...options,
        maxTokens: safeMaxTokens,
        fetch: guardedFetch,
      };
      return wrapStreamWithOverflowNormalization(
        model,
        nativeApi.streamSimple(upstreamModel, context, upstreamOptions),
        createEventStream,
      );
    },
  };
}
