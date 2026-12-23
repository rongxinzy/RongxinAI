/**
 * Red-team dirty-wire & compound E2E regression suite (zero vi.mock).
 *
 * Real stack: createTestMagpie -> PiRuntimeAdapter -> resolvePiModel
 * -> wrapMagpieNativeApi -> real Pi AgentSession -> node:http for P0-1 & P1-1..P1-6.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { describe, expect, test } from 'vitest';
import { CoworkErrorKind, type CoworkError } from '../src/common/coworkError';
import { CoworkStore } from '../src/main/coworkStore';
import { PiRuntimeAdapter } from '../src/main/libs/agentEngine/piRuntimeAdapter';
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

function sendJson(res: ServerResponse, status: number, body: JsonRecord): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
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

function sendOpenAISse(
  res: ServerResponse,
  model: string,
  content: string,
  finishReason: 'stop' | 'length' = 'stop',
  promptTokens = 64,
  completionTokens = 16,
): void {
  sendSse(res, [
    JSON.stringify({
      id: 'chatcmpl-rt',
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    }),
    JSON.stringify({
      id: 'chatcmpl-rt',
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

function sendAnthropicSse(res: ServerResponse, model: string, text: string, stop = 'end_turn') {
  sendSse(res, [
    [
      'message_start',
      {
        message: {
          id: 'msg_rt_1',
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 40, output_tokens: 1 },
        },
      },
    ],
    ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { index: 0 }],
    [
      'message_delta',
      { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 12 } },
    ],
    ['message_stop', {}],
  ]);
}

interface HarnessCtx {
  bodies: JsonRecord[];
  adapter: PiRuntimeAdapter;
  sessionId: string;
  completes: string[];
  errors: Array<{ sessionId: string; error: CoworkError }>;
  createSession: (title?: string) => string;
  startTurn: (
    prompt: string,
    opts?: { sessionId?: string; sessionMode?: CoworkSessionMode; thinkingLevel?: 'off' | 'low' },
  ) => Promise<void>;
  continueTurn: (
    prompt: string,
    opts?: { sessionId?: string; sessionMode?: CoworkSessionMode },
  ) => Promise<void>;
}

async function withHarness(
  opts: {
    modelId: string;
    modelPatch?: Partial<MagpieModel>;
    onRequest: (body: JsonRecord, res: ServerResponse) => void;
  },
  run: (ctx: HarnessCtx) => Promise<void>,
): Promise<void> {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'pi-redteam-wire-'));
  const bodies: JsonRecord[] = [];
  const serverErrors: unknown[] = [];
  let store: SqliteStore | undefined;
  let adapter: PiRuntimeAdapter | undefined;
  const server = createServer((req, res) => {
    void readJsonBody(req)
      .then(body => {
        bodies.push(body);
        opts.onRequest(body, res);
      })
      .catch(error => {
        serverErrors.push(error);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
  });

  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const gateway = createTestMagpie({
      gatewayUrl: `http://127.0.0.1:${port}`,
      defaultModelId: opts.modelId,
      acceptUnknownModels: false,
    });
    gateway.upsert(opts.modelId, {
      context_window: 128_000,
      max_output_tokens: undefined,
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
    adapter.on('complete', sid => completes.push(sid));
    adapter.on('error', (sid, error) => errors.push({ sessionId: sid, error }));

    const createSession = (title = 'Redteam') =>
      coworkStore.createSession(title, rootDir, '', CoworkExecutionMode.Local).id;
    const sessionId = createSession();

    await run({
      bodies,
      adapter,
      sessionId,
      completes,
      errors,
      createSession,
      startTurn: (prompt, turnOpts) =>
        adapter!.startSession(turnOpts?.sessionId ?? sessionId, prompt, {
          workspaceRoot: rootDir,
          sessionMode: turnOpts?.sessionMode ?? CoworkSessionMode.Work,
          ...(turnOpts?.thinkingLevel ? { thinkingLevel: turnOpts.thinkingLevel } : {}),
        }),
      continueTurn: (prompt, turnOpts) =>
        adapter!.continueSession(turnOpts?.sessionId ?? sessionId, prompt, {
          workspaceRoot: rootDir,
          sessionMode: turnOpts?.sessionMode ?? CoworkSessionMode.Work,
        }),
    });
    expect(serverErrors).toEqual([]);
  } finally {
    await adapter?.stopAllSessions();
    await store?.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(rootDir, { recursive: true, force: true });
  }
}

describe('Red-team dirty-wire E2E regressions', () => {
  test.each([
    {
      name: 'OpenAI 200 JSON insufficient_quota',
      modelId: 'openai/rt-200-quota',
      endpoint: '/v1/chat/completions',
      body: { error: { message: 'Insufficient quota', code: 'insufficient_quota' } },
      expected: CoworkErrorKind.BudgetExceeded,
    },
    {
      name: 'OpenAI 200 JSON invalid_api_key',
      modelId: 'openai/rt-200-auth',
      endpoint: '/v1/chat/completions',
      body: { error: { message: 'Invalid API key', code: 'invalid_api_key' } },
      expected: CoworkErrorKind.AuthExpired,
    },
    {
      name: 'Anthropic 200 JSON authentication_error',
      modelId: 'anthropic/rt-200-auth',
      endpoint: '/v1/messages',
      body: { type: 'error', error: { type: 'authentication_error', message: 'Invalid key' } },
      expected: CoworkErrorKind.AuthExpired,
    },
  ])(
    'P0-1: $name fails fast in 1 request as $expected',
    async ({ modelId, endpoint, body, expected }) => {
      await withHarness(
        {
          modelId,
          modelPatch: { native_endpoints: [endpoint] },
          onRequest: (_req, res) => sendJson(res, 200, body),
        },
        async ({ bodies, completes, errors, startTurn }) => {
          await startTurn('Hello.');
          expect(bodies).toHaveLength(1);
          expect(completes).toEqual([]);
          expect(errors).toHaveLength(1);
          expect(errors[0]!.error.kind).toBe(expected);
        },
      );
    },
  );

  test('P1-1: learned 8K ceiling syncs to model.maxTokens so Turn 3 length@8192 triggers 0 compactions', async () => {
    const modelId = 'deepseek/rt-8k-sync';
    let turnSuccesses = 0;
    const filler = 'historical context record '.repeat(1900);
    await withHarness(
      {
        modelId,
        modelPatch: { context_window: 65_536 },
        onRequest: (body, res) => {
          if (Number(body.max_tokens) > 8192) {
            sendJson(res, 400, {
              error: {
                message: 'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]',
              },
            });
            return;
          }
          if (turnSuccesses < 2) {
            turnSuccesses += 1;
            sendOpenAISse(
              res,
              modelId,
              `Turn ${turnSuccesses}: ${filler}`,
              'stop',
              2000 * turnSuccesses,
              12000,
            );
            return;
          }
          sendOpenAISse(res, modelId, 'Truncated at 8192...', 'length', 16000, 8192);
        },
      },
      async ({ bodies, sessionId, completes, errors, startTurn, continueTurn }) => {
        await startTurn('Turn 1.');
        await continueTurn('Turn 2.');
        const reqsBeforeTurn3 = bodies.length;
        expect(bodies.map(b => b.max_tokens)).toEqual([32768, 8192, 8192]);

        await continueTurn('Turn 3.');
        const turn3Bodies = bodies.slice(reqsBeforeTurn3);
        const summaries = turn3Bodies.filter(b =>
          JSON.stringify(b.messages ?? []).includes('context summarization assistant'),
        );
        expect(summaries).toHaveLength(0);
        expect(turn3Bodies).toHaveLength(1);
        expect(completes).toEqual([sessionId, sessionId]);
        expect(errors[0]?.error.kind).toBe(CoworkErrorKind.OutputTruncated);
      },
    );
  });

  test('P1-2: learned 8K ceiling persists from Session 1 to Session 2 with zero repeat 400s', async () => {
    const modelId = 'deepseek/rt-8k-shared';
    let rejected400 = 0;
    await withHarness(
      {
        modelId,
        onRequest: (body, res) => {
          if (Number(body.max_tokens) > 8192) {
            rejected400 += 1;
            sendJson(res, 400, {
              error: {
                message: 'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]',
              },
            });
            return;
          }
          sendOpenAISse(res, modelId, 'Shared ok.');
        },
      },
      async ({ bodies, sessionId, completes, errors, createSession, startTurn }) => {
        await startTurn('Session 1.');
        const session2 = createSession('Session 2');
        await startTurn('Session 2.', { sessionId: session2 });
        expect(rejected400).toBe(1);
        expect(bodies.map(b => b.max_tokens)).toEqual([32768, 8192, 8192]);
        expect(errors).toEqual([]);
        expect(completes).toEqual([sessionId, session2]);
      },
    );
  });

  test('P1-3: HTTP 429 insufficient_quota classifies as BudgetExceeded in 1 request', async () => {
    await withHarness(
      {
        modelId: 'openai/rt-429-quota',
        onRequest: (_body, res) =>
          sendJson(res, 429, {
            error: {
              message:
                'You exceeded your current quota, please check your plan and billing details.',
              type: 'insufficient_quota',
            },
          }),
      },
      async ({ bodies, completes, errors, startTurn }) => {
        await startTurn('Hello.');
        expect(bodies).toHaveLength(1);
        expect(completes).toEqual([]);
        expect(errors[0]?.error.kind).toBe(CoworkErrorKind.BudgetExceeded);
      },
    );
  });

  test.each([
    { name: 'HTTP 422 detail', status: 422, body: { detail: 'max_tokens must be <= 8192' } },
    {
      name: 'FastAPI Pydantic array 422',
      status: 422,
      body: {
        detail: [
          {
            loc: ['body', 'max_tokens'],
            msg: 'Input should be less than or equal to 8192',
            ctx: { le: 8192 },
          },
        ],
      },
    },
    {
      name: 'Chinese 400 phrasing',
      status: 400,
      body: { error: { message: '参数 max_tokens 超出最大输出长度限制，最大允许 8192' } },
    },
    {
      name: 'English parenthesized 400',
      status: 400,
      body: {
        error: { message: "Requested max_tokens (32768) exceeds model's max output tokens (8192)" },
      },
    },
  ])('P1-4: adapts ceiling to 8192 for $name', async ({ name, status, body }) => {
    const modelId = `proxy/rt-p1-4-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
    await withHarness(
      {
        modelId,
        onRequest: (reqBody, res) => {
          if (Number(reqBody.max_tokens) > 8192) return sendJson(res, status, body);
          sendOpenAISse(res, modelId, 'Adapted 8192.');
        },
      },
      async ({ bodies, sessionId, completes, errors, startTurn }) => {
        await startTurn('Check adaptation.');
        expect(bodies.map(b => b.max_tokens)).toEqual([32768, 8192]);
        expect(errors).toEqual([]);
        expect(completes).toEqual([sessionId]);
      },
    );
  });

  test('P1-5: OpenAI malformed SSE JSON and partial-text clean EOF classify as StreamInterrupted', async () => {
    const partialChunk =
      'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}]}\n\n';
    await withHarness(
      {
        modelId: 'openai/rt-malformed-sse',
        onRequest: (_body, res) => {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(`${partialChunk}data: {broken\n\n`);
        },
      },
      async ({ bodies, completes, errors, startTurn }) => {
        await startTurn('Hello.');
        expect(bodies).toHaveLength(1);
        expect(completes).toEqual([]);
        expect(errors[0]?.error.kind).toBe(CoworkErrorKind.StreamInterrupted);
      },
    );

    await withHarness(
      {
        modelId: 'openai/rt-partial-eof',
        onRequest: (_body, res) => {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(partialChunk);
        },
      },
      async ({ completes, errors, startTurn }) => {
        await startTurn('Hello.');
        expect(completes).toEqual([]);
        expect(errors[0]?.error.kind).toBe(CoworkErrorKind.StreamInterrupted);
      },
    );
  }, 30_000);

  test('P1-6: Anthropic refusal is ContentFiltered and <2048 ceiling off->on blocks invalid budget', async () => {
    const refusalModel = 'anthropic/rt-refusal';
    await withHarness(
      {
        modelId: refusalModel,
        modelPatch: { native_endpoints: ['/v1/messages'] },
        onRequest: (_body, res) => sendAnthropicSse(res, refusalModel, 'I cannot help.', 'refusal'),
      },
      async ({ bodies, completes, errors, startTurn }) => {
        await startTurn('Refuse this.');
        expect(bodies).toHaveLength(1);
        expect(completes).toEqual([]);
        expect(errors[0]?.error.kind).toBe(CoworkErrorKind.ContentFiltered);
      },
    );

    const lowCapModel = 'anthropic/rt-1500-cap';
    await withHarness(
      {
        modelId: lowCapModel,
        modelPatch: {
          context_window: 8192,
          reasoning: true,
          native_endpoints: ['/v1/messages'],
        },
        onRequest: (body, res) => {
          if (Number(body.max_tokens) > 1500) {
            sendJson(res, 400, {
              type: 'error',
              error: {
                type: 'invalid_request_error',
                message: `max_tokens: ${String(body.max_tokens)} > 1500, max output tokens`,
              },
            });
            return;
          }
          sendAnthropicSse(res, lowCapModel, 'Adapted to 1500.');
        },
      },
      async ({ bodies, adapter, sessionId, completes, errors, startTurn, continueTurn }) => {
        await startTurn('Turn 1 off.', {
          sessionMode: CoworkSessionMode.Chat,
          thinkingLevel: 'off',
        });
        expect(completes).toEqual([sessionId]);
        expect(bodies).toHaveLength(2);
        expect(bodies[1]?.max_tokens).toBe(1500);

        await adapter.patchSession(sessionId, { thinkingLevel: 'low' });
        await continueTurn('Turn 2 low.', { sessionMode: CoworkSessionMode.Chat });
        expect(bodies).toHaveLength(2);
        expect(errors[0]?.error.kind).toBe(CoworkErrorKind.ModelCapabilityUnsupported);
      },
    );
  });
});
