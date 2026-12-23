/**
 * Model-chain end-to-end contract matrix.
 *
 * Locks critical invariants across the real model chain:
 * createTestMagpie -> PiRuntimeAdapter -> resolvePiModel -> wrapMagpieNativeApi
 * -> real Pi AgentSession -> handlePiCompactionEvent -> PiRuntimeTurnEvents
 * -> CoworkStore / CoworkErrorKind, plus Pi SDK implicit contracts.
 *
 * Do NOT weaken, skip, or relax these invariants silently during bugfixes.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Api, type Model, normalizeContext } from '@earendil-works/pi-ai';
import { isRecoverableLength } from '@earendil-works/pi-ai/compat';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { app } from 'electron';
import { describe, expect, test } from 'vitest';
import { classifyCoworkError, CoworkErrorKind, type CoworkError } from '../src/common/coworkError';
import { CoworkStore } from '../src/main/coworkStore';
import { resolvePiModel } from '../src/main/libs/agentEngine/piMagpiePiModel';
import { PiRuntimeAdapter } from '../src/main/libs/agentEngine/piRuntimeAdapter';
import { getPiModules } from '../src/main/libs/agentEngine/piRuntimeSessionState';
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

async function readJsonBody(req: IncomingMessage): Promise<JsonRecord> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as JsonRecord;
}

function sendSse(res: ServerResponse, frames: SseFrame[]): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(
    frames
      .map(f =>
        typeof f === 'string'
          ? `data: ${f}\n\n`
          : `event: ${f[0]}\ndata: ${JSON.stringify({ type: f[0], ...f[1] })}\n\n`,
      )
      .join(''),
  );
}

function sendOpenAIChatSse(
  res: ServerResponse,
  model: string,
  content: string,
  finishReason: 'stop' | 'length' = 'stop',
  promptTokens = 64,
  completionTokens = 24,
): void {
  sendSse(res, [
    JSON.stringify({
      id: 'chatcmpl-contract',
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    }),
    JSON.stringify({
      id: 'chatcmpl-contract',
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

async function withMockHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const serverErrors: unknown[] = [];
  const server = createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch(error => {
      serverErrors.push(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
    expect(serverErrors).toEqual([]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

async function withAdapterHarness(
  opts: {
    modelId: string;
    modelPatch: Partial<MagpieModel>;
    onRequest: (body: JsonRecord, res: ServerResponse) => void;
  },
  run: (ctx: {
    bodies: JsonRecord[];
    coworkStore: CoworkStore;
    sessionId: string;
    completes: string[];
    errors: Array<{ sessionId: string; error: CoworkError }>;
    startWork: (prompt: string) => Promise<void>;
    continueWork: (prompt: string) => Promise<void>;
  }) => Promise<void>,
): Promise<void> {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'pi-contract-matrix-'));
  const bodies: JsonRecord[] = [];
  let store: SqliteStore | undefined;
  let adapter: PiRuntimeAdapter | undefined;
  try {
    await withMockHttpServer(
      async (req, res) => {
        const body = await readJsonBody(req);
        bodies.push(body);
        opts.onRequest(body, res);
      },
      async gatewayUrl => {
        const gateway = createTestMagpie({
          gatewayUrl,
          defaultModelId: opts.modelId,
          acceptUnknownModels: false,
        });
        gateway.upsert(opts.modelId, {
          reasoning: false,
          native_endpoints: ['/v1/chat/completions'],
          ...opts.modelPatch,
        });
        store = await SqliteStore.create(rootDir);
        const db = store.getDatabase();
        initializeWorkbenchTaskSchema(db);
        const coworkStore = new CoworkStore(db);
        adapter = new PiRuntimeAdapter({
          modelService: gateway.modelService,
          coworkStore,
          workbenchTaskService: new WorkbenchTaskService(db),
          piSessionStoreRoot: rootDir,
        });
        const completes: string[] = [];
        const errors: Array<{ sessionId: string; error: CoworkError }> = [];
        adapter.on('complete', sessionId => completes.push(sessionId));
        adapter.on('error', (sessionId, error) => errors.push({ sessionId, error }));
        const session = coworkStore.createSession(
          'Contract test',
          rootDir,
          '',
          CoworkExecutionMode.Local,
        );
        const turnOpts = { workspaceRoot: rootDir, sessionMode: CoworkSessionMode.Work };
        await run({
          bodies,
          coworkStore,
          sessionId: session.id,
          completes,
          errors,
          startWork: prompt => adapter!.startSession(session.id, prompt, turnOpts),
          continueWork: prompt => adapter!.continueSession(session.id, prompt, turnOpts),
        });
      },
    );
  } finally {
    await adapter?.stopAllSessions();
    await store?.close();
    await rm(rootDir, { recursive: true, force: true });
  }
}

async function captureProtocolWireBody(opts: {
  modelId: string;
  modelPatch: Partial<MagpieModel>;
  prompt: string;
  streamOptions?: Record<string, unknown>;
  frames: SseFrame[];
}): Promise<{ api: unknown; maxTokens: unknown; pathname: string; body: JsonRecord }> {
  const bodies: JsonRecord[] = [];
  let pathname = '';
  let resolvedApi: unknown;
  let resolvedMaxTokens: unknown;
  await withMockHttpServer(
    async (req, res) => {
      pathname = new URL(req.url ?? '', 'http://127.0.0.1').pathname;
      bodies.push(await readJsonBody(req));
      sendSse(res, opts.frames);
    },
    async gatewayUrl => {
      const gateway = createTestMagpie({
        gatewayUrl,
        defaultModelId: opts.modelId,
        acceptUnknownModels: false,
      });
      gateway.upsert(opts.modelId, opts.modelPatch);
      const resolved = await resolvePiModel(
        await getPiModules(),
        gateway.modelService,
        opts.modelId,
      );
      resolvedApi = resolved.model.api;
      resolvedMaxTokens = resolved.model.maxTokens;
      const runtime = resolved.modelRuntime as unknown as ModelRuntime;
      const result = await runtime
        .streamSimple(
          resolved.model as unknown as Model<Api>,
          normalizeContext({ messages: [{ role: 'user', content: opts.prompt, timestamp: 0 }] }),
          opts.streamOptions ?? {},
        )
        .result();
      expect(result.stopReason).toBe('stop');
    },
  );
  expect(bodies).toHaveLength(1);
  return { api: resolvedApi, maxTokens: resolvedMaxTokens, pathname, body: bodies[0]! };
}

describe('Model-chain end-to-end contract matrix', () => {
  test('1. unenriched LAN gateway sends bounded wire max_tokens > 8192 and completes cleanly', async () => {
    const modelId = 'lan/unenriched-model';
    await withAdapterHarness(
      {
        modelId,
        modelPatch: { context_window: undefined, max_output_tokens: undefined },
        onRequest: (_body, res) =>
          sendOpenAIChatSse(res, modelId, 'LAN gateway contract verified.'),
      },
      async ({ bodies, coworkStore, sessionId, completes, errors, startWork }) => {
        await startWork('Reply concisely.');
        expect(bodies).toHaveLength(1);
        const maxTokens = Number(bodies[0]?.max_tokens);
        expect(maxTokens).toBeGreaterThan(8192);
        expect(maxTokens).toBeLessThanOrEqual(32768);
        expect(errors).toEqual([]);
        expect(completes).toEqual([sessionId]);
        expect(
          coworkStore
            .getSession(sessionId)!
            .messages.some(m => m.content.includes('LAN gateway contract verified.')),
        ).toBe(true);
      },
    );
  });

  test('2. strict upstream rejects max_tokens > 32768; 1M model without max_output_tokens sends 32768', async () => {
    const modelId = 'cloud/strict-1m-model';
    let rejectedCount = 0;
    await withAdapterHarness(
      {
        modelId,
        modelPatch: { context_window: 1_048_576, max_output_tokens: undefined },
        onRequest: (body, res) => {
          const maxTokens = Number(body.max_tokens);
          if (!Number.isFinite(maxTokens) || maxTokens > 32768) {
            rejectedCount += 1;
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({ error: { message: `max_tokens ${maxTokens} exceeds 32768` } }),
            );
            return;
          }
          sendOpenAIChatSse(res, modelId, 'Strict validator accepted 32768.');
        },
      },
      async ({ bodies, sessionId, completes, errors, startWork }) => {
        await startWork('Check strict cap.');
        expect(rejectedCount).toBe(0);
        expect(bodies).toHaveLength(1);
        expect(bodies[0]?.max_tokens).toBe(32768);
        expect(errors).toEqual([]);
        expect(completes).toEqual([sessionId]);
      },
    );
  });

  test('3. persistent truncation exhausts real AgentSession compact-and-retry as OutputTruncated', async () => {
    const modelId = 'cloud/truncating-64k-model';
    let summaryCalls = 0;
    let truncatedCalls = 0;
    let setupTurns = 0;
    const fillerReply = 'historical context record '.repeat(1900); // ~12k tokens per turn
    await withAdapterHarness(
      {
        modelId,
        modelPatch: { context_window: 65536, max_output_tokens: undefined },
        onRequest: (body, res) => {
          if (JSON.stringify(body.messages ?? []).includes('context summarization assistant')) {
            summaryCalls += 1;
            sendOpenAIChatSse(
              res,
              modelId,
              'Compacted summary of earlier turns.',
              'stop',
              4000,
              120,
            );
            return;
          }
          // Two setup turns build >20k keepRecentTokens (<49k threshold) so prepareCompaction
          // finds a real cut point when turn 3 triggers isRecoverableLength.
          if (setupTurns < 2) {
            setupTurns += 1;
            sendOpenAIChatSse(
              res,
              modelId,
              `Turn ${setupTurns}: ${fillerReply}`,
              'stop',
              2000 * setupTurns,
              12000,
            );
            return;
          }
          // Turn 3 + post-compaction retry both hit finish_reason='length' with output 8192 < 32768.
          truncatedCalls += 1;
          sendOpenAIChatSse(
            res,
            modelId,
            'Partial truncated output that never finishes...',
            'length',
            16000,
            8192,
          );
        },
      },
      async ({ sessionId, completes, errors, startWork, continueWork }) => {
        await startWork('Seed turn 1.');
        await continueWork('Seed turn 2.');
        expect(completes).toEqual([sessionId, sessionId]);
        expect(errors).toEqual([]);

        await continueWork('Write exhaustive report.');

        expect(summaryCalls).toBeGreaterThanOrEqual(1);
        expect(truncatedCalls).toBe(2);
        expect(completes).toEqual([sessionId, sessionId]);
        expect(errors).toHaveLength(1);
        expect(errors[0]!.sessionId).toBe(sessionId);
        expect(errors[0]!.error.kind).toBe(CoworkErrorKind.OutputTruncated);
        expect(errors[0]!.error.kind).not.toBe(CoworkErrorKind.Unknown);
        expect(errors[0]!.error.kind).not.toBe(CoworkErrorKind.StreamInterrupted);
        expect(errors[0]!.error.message).toBe(
          'Truncated response recovery failed after one compact-and-retry attempt.',
        );
      },
    );
  });

  test('4. large context window with explicit max_output_tokens preserves wire max_tokens', async () => {
    const modelId = 'cloud/explicit-128k-out';
    await withAdapterHarness(
      {
        modelId,
        modelPatch: { context_window: 1_048_576, max_output_tokens: 131_072 },
        onRequest: (_body, res) =>
          sendOpenAIChatSse(res, modelId, 'Explicit output cap preserved.'),
      },
      async ({ bodies, sessionId, completes, errors, startWork }) => {
        await startWork('Verify explicit cap.');
        expect(bodies).toHaveLength(1);
        expect(bodies[0]?.max_tokens).toBe(131_072);
        expect(errors).toEqual([]);
        expect(completes).toEqual([sessionId]);
      },
    );
  });

  test('5a. openai-responses wire contract bounds max_output_tokens to 32768 when omitted', async () => {
    const item = {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: 'Responses ok.' }],
    };
    const { api, maxTokens, pathname, body } = await captureProtocolWireBody({
      modelId: 'openai/responses-1m',
      modelPatch: {
        context_window: 1_048_576,
        max_output_tokens: undefined,
        native_endpoints: ['/v1/responses'],
      },
      prompt: 'Hello responses.',
      frames: [
        ['response.created', { response: { id: 'r1', status: 'in_progress' } }],
        ['response.output_item.added', { output_index: 0, item: { ...item, content: [] } }],
        [
          'response.output_text.delta',
          { output_index: 0, content_index: 0, delta: 'Responses ok.' },
        ],
        ['response.output_item.done', { output_index: 0, item }],
        [
          'response.completed',
          {
            response: {
              id: 'r1',
              status: 'completed',
              output: [item],
              usage: { input_tokens: 32, output_tokens: 8, total_tokens: 40 },
            },
          },
        ],
      ],
    });
    expect(api).toBe('openai-responses');
    expect(maxTokens).toBe(32768);
    expect(pathname).toBe('/v1/responses');
    expect(body.max_output_tokens).toBe(32768);
  });

  test('5b. anthropic-messages wire contract bounds max_tokens <= 32768 with valid thinking budget', async () => {
    const modelId = 'anthropic/claude-200k';
    const { api, maxTokens, pathname, body } = await captureProtocolWireBody({
      modelId,
      modelPatch: {
        context_window: 200_000,
        max_output_tokens: undefined,
        reasoning: true,
        native_endpoints: ['/v1/messages'],
      },
      prompt: 'Think briefly and reply.',
      streamOptions: { reasoning: 'medium' },
      frames: [
        [
          'message_start',
          {
            message: {
              id: 'msg_ant_1',
              type: 'message',
              role: 'assistant',
              model: modelId,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 40, output_tokens: 1 },
            },
          },
        ],
        ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Anthropic ok.' } }],
        ['content_block_stop', { index: 0 }],
        [
          'message_delta',
          { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 12 } },
        ],
        ['message_stop', {}],
      ],
    });
    expect(api).toBe('anthropic-messages');
    expect(maxTokens).toBe(32768);
    expect(pathname).toBe('/v1/messages');
    const wireMaxTokens = Number(body.max_tokens);
    expect(wireMaxTokens).toBeGreaterThan(8192);
    expect(wireMaxTokens).toBeLessThanOrEqual(32768);
    const thinking = body.thinking as { type?: unknown; budget_tokens?: unknown };
    expect(thinking?.type).toBe('enabled');
    const budgetTokens = Number(thinking?.budget_tokens);
    expect(budgetTokens).toBeGreaterThanOrEqual(1024);
    expect(budgetTokens).toBeLessThan(wireMaxTokens);
  });

  test('6. Pi SDK implicit contract locks for isRecoverableLength and recovery error classification', () => {
    type LengthMessage = Parameters<typeof isRecoverableLength>[0];
    const buildAssistant = (stopReason: 'length' | 'stop', output: number): LengthMessage =>
      ({
        role: 'assistant',
        content: [{ type: 'text', text: 'partial' }],
        api: 'openai-completions',
        provider: 'magpie',
        model: 'contract-model',
        stopReason,
        timestamp: 1,
        usage: {
          input: 1000,
          output,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 1000 + output,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      }) as LengthMessage;

    expect(isRecoverableLength(buildAssistant('length', 8192), 32768)).toBe(true);
    expect(isRecoverableLength(buildAssistant('length', 32768), 32768)).toBe(false);
    expect(isRecoverableLength(buildAssistant('length', 40000), 32768)).toBe(false);
    expect(isRecoverableLength(buildAssistant('stop', 8192), 32768)).toBe(false);

    expect(
      classifyCoworkError('Truncated response recovery failed after one compact-and-retry attempt.')
        .kind,
    ).toBe(CoworkErrorKind.OutputTruncated);
    expect(
      classifyCoworkError(
        'Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.',
      ).kind,
    ).not.toBe(CoworkErrorKind.OutputTruncated);
  });
});
