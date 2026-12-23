/**
 * Model-chain Cartesian-product contract matrix (zero vi.mock).
 *
 * 1. Wire budget Cartesian matrix: 4 context windows x 3 catalog max_output_tokens
 *    x 3 protocols (36 cases) over real resolvePiModel + wrapMagpieNativeApi +
 *    real Pi ModelRuntime.streamSimple against a shared local HTTP server.
 * 2. Real-adapter upstream failure & recovery matrix: 6 upstream profiles over
 *    createTestMagpie -> PiRuntimeAdapter -> real Pi AgentSession -> local HTTP.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Api, type Model, normalizeContext } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { app } from 'electron';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { CoworkErrorKind, type CoworkError } from '../src/common/coworkError';
import { CoworkStore } from '../src/main/coworkStore';
import { clampMagpieMaxTokensToContext } from '../src/main/libs/agentEngine/piMagpieApiGuard';
import { resolveMagpieModelLimits } from '../src/main/libs/agentEngine/piMagpieModelCompat';
import { resolvePiModel } from '../src/main/libs/agentEngine/piMagpiePiModel';
import { PiRuntimeAdapter } from '../src/main/libs/agentEngine/piRuntimeAdapter';
import { getPiModules, type PiModules } from '../src/main/libs/agentEngine/piRuntimeSessionState';
import { SqliteStore } from '../src/main/sqliteStore';
import { initializeWorkbenchTaskSchema } from '../src/main/workbenchTask/schema';
import { WorkbenchTaskService } from '../src/main/workbenchTask/taskService';
import { CoworkExecutionMode, CoworkSessionMode } from '../src/shared/cowork/constants';
import type { MagpieModel } from '../src/shared/magpie/types';
import { createTestMagpie } from './helpers/createTestMagpie';

const mutableApp = app as unknown as Record<string, unknown>;
if (typeof mutableApp.getAppPath !== 'function') mutableApp.getAppPath = () => process.cwd();

type JsonRecord = Record<string, unknown>;
type SseFrame = string | [string, JsonRecord];
type MatrixProtocol = 'openai-completions' | 'openai-responses' | 'anthropic-messages';

const CONTEXT_WINDOWS = [16_384, 32_768, 131_072, 1_048_576] as const;
const CATALOG_MAX_OUTPUTS = [undefined, 4_096, 131_072] as const;
const PROTOCOLS: readonly MatrixProtocol[] = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
];
const PROTOCOL_ENDPOINT: Record<MatrixProtocol, string> = {
  'openai-completions': '/v1/chat/completions',
  'openai-responses': '/v1/responses',
  'anthropic-messages': '/v1/messages',
};

async function readJsonBody(req: IncomingMessage): Promise<JsonRecord> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as JsonRecord;
}

function sendSse(res: ServerResponse, frames: SseFrame[]): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(
    frames
      .map(frame =>
        typeof frame === 'string'
          ? `data: ${frame}\n\n`
          : `event: ${frame[0]}\ndata: ${JSON.stringify({ type: frame[0], ...frame[1] })}\n\n`,
      )
      .join(''),
  );
}

function sendJsonError(
  res: ServerResponse,
  status: number,
  message: string,
  extra?: JsonRecord,
): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message, ...extra } }));
}

function sendOpenAIChatSse(
  res: ServerResponse,
  model: string,
  content: string,
  finishReason: 'stop' | 'length' = 'stop',
  promptTokens = 64,
  completionTokens = 16,
): void {
  sendSse(res, [
    JSON.stringify({
      id: 'chatcmpl-cartesian',
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    }),
    JSON.stringify({
      id: 'chatcmpl-cartesian',
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    }),
    '[DONE]',
  ]);
}

function sendResponsesSse(res: ServerResponse): void {
  const item = {
    id: 'msg_cartesian',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: 'ok' }],
  };
  sendSse(res, [
    ['response.created', { response: { id: 'resp_cartesian', status: 'in_progress' } }],
    ['response.output_item.added', { output_index: 0, item: { ...item, content: [] } }],
    ['response.output_text.delta', { output_index: 0, content_index: 0, delta: 'ok' }],
    ['response.output_item.done', { output_index: 0, item }],
    [
      'response.completed',
      {
        response: {
          id: 'resp_cartesian',
          status: 'completed',
          output: [item],
          usage: { input_tokens: 16, output_tokens: 4, total_tokens: 20 },
        },
      },
    ],
  ]);
}

function sendAnthropicSse(res: ServerResponse, model: string): void {
  sendSse(res, [
    [
      'message_start',
      {
        message: {
          id: 'msg_ant_cartesian',
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 16, output_tokens: 1 },
        },
      },
    ],
    ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } }],
    ['content_block_stop', { index: 0 }],
    [
      'message_delta',
      { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 4 } },
    ],
    ['message_stop', {}],
  ]);
}

async function startSharedServer(
  onRequest: (pathname: string, body: JsonRecord, res: ServerResponse) => void,
): Promise<{
  baseUrl: string;
  serverErrors: unknown[];
  close: () => Promise<void>;
}> {
  const serverErrors: unknown[] = [];
  const server = createServer((req, res) => {
    void readJsonBody(req)
      .then(body => onRequest(new URL(req.url ?? '', 'http://127.0.0.1').pathname, body, res))
      .catch(error => {
        serverErrors.push(error);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    serverErrors,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

interface WireCase {
  label: string;
  contextWindow: number;
  catalogMaxOutput: number | undefined;
  protocol: MatrixProtocol;
}

const WIRE_CASES: WireCase[] = CONTEXT_WINDOWS.flatMap(contextWindow =>
  CATALOG_MAX_OUTPUTS.flatMap(catalogMaxOutput =>
    PROTOCOLS.map(protocol => ({
      label: `ctx=${contextWindow} out=${catalogMaxOutput ?? 'omitted'} proto=${protocol}`,
      contextWindow,
      catalogMaxOutput,
      protocol,
    })),
  ),
);

describe('Model-chain wire budget Cartesian matrix (36 combinations)', () => {
  let pi: PiModules;
  let shared: Awaited<ReturnType<typeof startSharedServer>>;
  let lastCapture: { pathname: string; body: JsonRecord } | undefined;

  beforeAll(async () => {
    pi = await getPiModules();
    shared = await startSharedServer((pathname, body, res) => {
      lastCapture = { pathname, body };
      if (pathname === '/v1/responses') {
        sendResponsesSse(res);
      } else if (pathname === '/v1/messages') {
        sendAnthropicSse(res, String(body.model ?? 'anthropic/matrix'));
      } else {
        sendOpenAIChatSse(res, String(body.model ?? 'matrix/model'), 'ok');
      }
    });
  });

  afterAll(async () => {
    expect(shared.serverErrors).toEqual([]);
    await shared.close();
  });

  test.each(WIRE_CASES)('$label', async ({ contextWindow, catalogMaxOutput, protocol }) => {
    lastCapture = undefined;
    const modelId = `matrix/${protocol}-${contextWindow}-${catalogMaxOutput ?? 'auto'}`;
    const reasoning = protocol === 'anthropic-messages' && contextWindow >= 16_384;
    const gateway = createTestMagpie({
      gatewayUrl: shared.baseUrl,
      defaultModelId: modelId,
      acceptUnknownModels: false,
    });
    const catalogModel = gateway.upsert(modelId, {
      context_window: contextWindow,
      max_output_tokens: catalogMaxOutput,
      reasoning,
      native_endpoints: [PROTOCOL_ENDPOINT[protocol]],
    });

    const limits = resolveMagpieModelLimits(catalogModel);
    const context = normalizeContext({
      messages: [{ role: 'user', content: 'Ping.', timestamp: 0 }],
    });
    const expectedWireCeiling = clampMagpieMaxTokensToContext(
      { contextWindow: limits.contextWindow },
      context,
      limits.maxTokens,
    );

    const resolved = await resolvePiModel(pi, gateway.modelService, modelId);
    expect(resolved.model.api).toBe(protocol);
    expect(resolved.model.contextWindow).toBe(limits.contextWindow);
    expect(resolved.model.maxTokens).toBe(limits.maxTokens);

    const runtime = resolved.modelRuntime as unknown as ModelRuntime;
    const result = await runtime
      .streamSimple(
        resolved.model as unknown as Model<Api>,
        context,
        reasoning ? { reasoning: 'medium' } : {},
      )
      .result();

    expect(result.stopReason).toBe('stop');
    expect(lastCapture).toBeDefined();
    expect(lastCapture!.pathname).toBe(PROTOCOL_ENDPOINT[protocol]);

    const { body } = lastCapture!;
    const wireMaxTokens =
      protocol === 'openai-responses' ? Number(body.max_output_tokens) : Number(body.max_tokens);

    expect(wireMaxTokens).toBe(expectedWireCeiling);

    if (catalogMaxOutput === undefined) {
      expect(wireMaxTokens).toBeLessThanOrEqual(32_768);
      if (contextWindow >= 32_768) {
        expect(wireMaxTokens).toBeGreaterThan(8_192);
      }
    } else {
      const expectedCatalogCap = Math.min(catalogMaxOutput, contextWindow);
      expect(limits.maxTokens).toBe(expectedCatalogCap);
      expect(wireMaxTokens).toBe(
        clampMagpieMaxTokensToContext({ contextWindow }, context, expectedCatalogCap),
      );
    }

    if (protocol === 'anthropic-messages') {
      const thinking = body.thinking as { type?: unknown; budget_tokens?: unknown } | undefined;
      expect(thinking?.type).toBe('enabled');
      const budgetTokens = Number(thinking?.budget_tokens);
      expect(budgetTokens).toBeGreaterThanOrEqual(1_024);
      expect(budgetTokens).toBeLessThan(wireMaxTokens);
    }
  });
});

interface AdapterProfile {
  name: string;
  modelId: string;
  modelPatch: Partial<MagpieModel>;
  onRequest: (body: JsonRecord, res: ServerResponse, modelId: string) => void;
  verify: (ctx: {
    bodies: JsonRecord[];
    sessionId: string;
    completes: string[];
    errors: Array<{ sessionId: string; error: CoworkError }>;
  }) => void;
}

const ADAPTER_PROFILES: readonly AdapterProfile[] = [
  {
    name: 'unenriched-lan-permissive',
    modelId: 'lan/cartesian-unenriched',
    modelPatch: { context_window: undefined, max_output_tokens: undefined },
    onRequest: (_body, res, id) => sendOpenAIChatSse(res, id, 'Permissive reply.'),
    verify: ({ bodies, sessionId, completes, errors }) => {
      expect(bodies).toHaveLength(1);
      const wireMax = Number(bodies[0]?.max_tokens);
      expect(wireMax).toBeGreaterThan(8_192);
      expect(wireMax).toBeLessThanOrEqual(32_768);
      expect(errors).toEqual([]);
      expect(completes).toEqual([sessionId]);
    },
  },
  {
    name: 'strict-8k-400',
    modelId: 'deepseek/cartesian-strict-8k',
    modelPatch: { context_window: 128_000, max_output_tokens: undefined },
    onRequest: (body, res, id) => {
      if (Number(body.max_tokens) > 8_192) {
        sendJsonError(
          res,
          400,
          'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]',
        );
        return;
      }
      sendOpenAIChatSse(res, id, 'Adapted 8K reply.');
    },
    verify: ({ bodies, sessionId, completes, errors }) => {
      expect(bodies.map(b => b.max_tokens)).toEqual([32_768, 8_192]);
      expect(errors).toEqual([]);
      expect(completes).toEqual([sessionId]);
    },
  },
  {
    name: 'strict-16k-400',
    modelId: 'openai/cartesian-strict-16k',
    modelPatch: { context_window: 128_000, max_output_tokens: undefined },
    onRequest: (body, res, id) => {
      const maxCompletion = Number(body.max_completion_tokens);
      if (maxCompletion > 16_384) {
        sendJsonError(
          res,
          400,
          `max_completion_tokens is too large: ${maxCompletion}. This model supports at most 16384 completion tokens.`,
        );
        return;
      }
      sendOpenAIChatSse(res, id, 'Adapted 16K reply.');
    },
    verify: ({ bodies, sessionId, completes, errors }) => {
      expect(bodies.map(b => b.max_completion_tokens)).toEqual([32_768, 16_384]);
      expect(errors).toEqual([]);
      expect(completes).toEqual([sessionId]);
    },
  },
  {
    name: 'auth-401',
    modelId: 'cloud/cartesian-auth-401',
    modelPatch: { context_window: 128_000, max_output_tokens: undefined },
    onRequest: (_body, res) =>
      sendJsonError(res, 401, 'Incorrect API key provided', { code: 'invalid_api_key' }),
    verify: ({ completes, errors }) => {
      expect(completes).toEqual([]);
      expect(errors).toHaveLength(1);
      expect(errors[0]!.error.kind).toBe(CoworkErrorKind.AuthExpired);
    },
  },
  {
    name: 'model-not-found-404',
    modelId: 'cloud/cartesian-missing-404',
    modelPatch: { context_window: 128_000, max_output_tokens: undefined },
    onRequest: (_body, res, id) =>
      sendJsonError(res, 404, `The model \`${id}\` does not exist`, { code: 'model_not_found' }),
    verify: ({ completes, errors }) => {
      expect(completes).toEqual([]);
      expect(errors).toHaveLength(1);
      expect(errors[0]!.error.kind).toBe(CoworkErrorKind.ModelNotFound);
    },
  },
  {
    name: 'persistent-length-truncation',
    modelId: 'cloud/cartesian-length-trunc',
    modelPatch: { context_window: 65_536, max_output_tokens: undefined },
    onRequest: (_body, res, id) =>
      sendOpenAIChatSse(res, id, 'Truncated partial output...', 'length', 512, 4_096),
    verify: ({ completes, errors }) => {
      expect(completes).toEqual([]);
      expect(errors).toHaveLength(1);
      expect(errors[0]!.error.kind).toBe(CoworkErrorKind.OutputTruncated);
      expect(errors[0]!.error.kind).not.toBe(CoworkErrorKind.Unknown);
      expect(errors[0]!.error.kind).not.toBe(CoworkErrorKind.StreamInterrupted);
    },
  },
];

describe('Real-adapter upstream failure & recovery matrix', () => {
  let rootDir: string;
  let store: SqliteStore;
  let coworkStore: CoworkStore;
  let workbenchTaskService: WorkbenchTaskService;
  let shared: Awaited<ReturnType<typeof startSharedServer>>;
  let activeHandler: ((body: JsonRecord, res: ServerResponse) => void) | undefined;
  let activeBodies: JsonRecord[] = [];

  beforeAll(async () => {
    rootDir = await mkdtemp(path.join(tmpdir(), 'pi-cartesian-matrix-'));
    store = await SqliteStore.create(rootDir);
    const db = store.getDatabase();
    initializeWorkbenchTaskSchema(db);
    coworkStore = new CoworkStore(db);
    workbenchTaskService = new WorkbenchTaskService(db);
    shared = await startSharedServer((_pathname, body, res) => {
      activeBodies.push(body);
      if (!activeHandler) {
        sendJsonError(res, 500, 'No active test handler');
        return;
      }
      activeHandler(body, res);
    });
  });

  afterAll(async () => {
    expect(shared.serverErrors).toEqual([]);
    await shared.close();
    await store.close();
    await rm(rootDir, { recursive: true, force: true });
  });

  test.each(ADAPTER_PROFILES)('$name', async profile => {
    activeBodies = [];
    activeHandler = (body, res) => profile.onRequest(body, res, profile.modelId);
    const gateway = createTestMagpie({
      gatewayUrl: shared.baseUrl,
      defaultModelId: profile.modelId,
      acceptUnknownModels: false,
    });
    gateway.upsert(profile.modelId, {
      reasoning: false,
      native_endpoints: ['/v1/chat/completions'],
      ...profile.modelPatch,
    });

    const adapter = new PiRuntimeAdapter({
      modelService: gateway.modelService,
      coworkStore,
      workbenchTaskService,
      piSessionStoreRoot: path.join(rootDir, profile.name),
    });
    const completes: string[] = [];
    const errors: Array<{ sessionId: string; error: CoworkError }> = [];
    adapter.on('complete', sessionId => completes.push(sessionId));
    adapter.on('error', (sessionId, error) => errors.push({ sessionId, error }));

    const session = coworkStore.createSession(
      `Cartesian ${profile.name}`,
      rootDir,
      '',
      CoworkExecutionMode.Local,
    );

    try {
      await adapter.startSession(session.id, 'Reply briefly.', {
        workspaceRoot: rootDir,
        sessionMode: CoworkSessionMode.Work,
      });
      profile.verify({ bodies: activeBodies, sessionId: session.id, completes, errors });
    } finally {
      activeHandler = undefined;
      await adapter.stopAllSessions();
    }
  });
});
