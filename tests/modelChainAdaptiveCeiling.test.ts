/**
 * End-to-end real-Pi adaptive max_tokens ceiling contract tests.
 *
 * Verifies the full stack (createTestMagpie -> PiRuntimeAdapter -> resolvePiModel
 * -> wrapMagpieNativeApi -> real Pi AgentSession -> local HTTP upstream) with zero
 * vi.mock overrides:
 * 1. Strict 8K DeepSeek-style 400 ceiling adapts on turn 1 and clamps turn 2 with zero 400s.
 * 2. Strict 16K OpenAI-style max_completion_tokens 400 adapts cleanly to 16384.
 * 3. Genuine context-overflow 400 is never rewritten as a max_tokens retry.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { describe, expect, test } from 'vitest';
import type { CoworkError } from '../src/common/coworkError';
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

async function readJsonBody(req: IncomingMessage): Promise<JsonRecord> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as JsonRecord;
}

function sendOpenAIChatSse(res: ServerResponse, model: string, content: string): void {
  const frames = [
    JSON.stringify({
      id: 'chatcmpl-adaptive',
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    }),
    JSON.stringify({
      id: 'chatcmpl-adaptive',
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 64, completion_tokens: 16, total_tokens: 80 },
    }),
    '[DONE]',
  ];
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(frames.map(frame => `data: ${frame}\n\n`).join(''));
}

async function withAdaptiveHarness(
  opts: {
    modelId: string;
    modelPatch: Partial<MagpieModel>;
    onRequest: (body: JsonRecord, res: ServerResponse) => void;
  },
  run: (ctx: {
    bodies: JsonRecord[];
    sessionId: string;
    completes: string[];
    errors: Array<{ sessionId: string; error: CoworkError }>;
    startWork: (prompt: string) => Promise<void>;
    continueWork: (prompt: string) => Promise<void>;
  }) => Promise<void>,
): Promise<void> {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'pi-adaptive-ceiling-'));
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
      'Adaptive ceiling test',
      rootDir,
      '',
      CoworkExecutionMode.Local,
    );
    const turnOpts = { workspaceRoot: rootDir, sessionMode: CoworkSessionMode.Work };
    await run({
      bodies,
      sessionId: session.id,
      completes,
      errors,
      startWork: prompt => adapter!.startSession(session.id, prompt, turnOpts),
      continueWork: prompt => adapter!.continueSession(session.id, prompt, turnOpts),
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

describe('Model-chain adaptive max_tokens ceiling', () => {
  test('1. strict 8K DeepSeek upstream adapts turn 1 to 8192 and sends 8192 directly on turn 2 with zero 400s', async () => {
    const modelId = 'deepseek/strict-8k-chat';
    let rejected400Count = 0;
    await withAdaptiveHarness(
      {
        modelId,
        modelPatch: { context_window: 128_000, max_output_tokens: undefined },
        onRequest: (body, res) => {
          const maxTokens = Number(body.max_tokens);
          if (maxTokens > 8192) {
            rejected400Count += 1;
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                error: {
                  message: 'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]',
                },
              }),
            );
            return;
          }
          sendOpenAIChatSse(res, modelId, `Accepted max_tokens=${maxTokens}.`);
        },
      },
      async ({ bodies, sessionId, completes, errors, startWork, continueWork }) => {
        await startWork('Turn 1 prompt.');
        expect(rejected400Count).toBe(1);
        expect(bodies.map(b => b.max_tokens)).toEqual([32768, 8192]);
        expect(errors).toEqual([]);
        expect(completes).toEqual([sessionId]);

        await continueWork('Turn 2 prompt.');
        expect(rejected400Count).toBe(1);
        expect(bodies.map(b => b.max_tokens)).toEqual([32768, 8192, 8192]);
        expect(errors).toEqual([]);
        expect(completes).toEqual([sessionId, sessionId]);
      },
    );
  });

  test('2. strict 16K OpenAI upstream adapts max_completion_tokens from 32768 to 16384', async () => {
    const modelId = 'openai/strict-16k-model';
    let rejected400Count = 0;
    await withAdaptiveHarness(
      {
        modelId,
        modelPatch: { context_window: 128_000, max_output_tokens: undefined },
        onRequest: (body, res) => {
          const maxCompletionTokens = Number(body.max_completion_tokens);
          if (maxCompletionTokens > 16384) {
            rejected400Count += 1;
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                error: {
                  message: `max_completion_tokens is too large: ${maxCompletionTokens}. This model supports at most 16384 completion tokens.`,
                },
              }),
            );
            return;
          }
          sendOpenAIChatSse(res, modelId, `Accepted max_completion_tokens=${maxCompletionTokens}.`);
        },
      },
      async ({ bodies, sessionId, completes, errors, startWork }) => {
        await startWork('Check OpenAI 16K ceiling.');
        expect(rejected400Count).toBe(1);
        expect(bodies.map(b => b.max_completion_tokens)).toEqual([32768, 16384]);
        expect(errors).toEqual([]);
        expect(completes).toEqual([sessionId]);
      },
    );
  });

  test('3. genuine context-overflow 400 is never rewritten as a max_tokens retry', async () => {
    const modelId = 'deepseek/overflow-8k-model';
    await withAdaptiveHarness(
      {
        modelId,
        modelPatch: { context_window: 128_000, max_output_tokens: undefined },
        onRequest: (_body, res) => {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                message:
                  "This model's maximum context length is 8192 tokens. However, your messages resulted in 9000 tokens. Please reduce the length of the messages.",
              },
            }),
          );
        },
      },
      async ({ bodies, completes, errors, startWork }) => {
        await startWork('Overflow request.');
        const isSummaryReq = (b: JsonRecord) =>
          JSON.stringify(b.messages ?? []).includes('context summarization assistant');
        const turnRequests = bodies.filter(b => !isSummaryReq(b));
        const summaryRequests = bodies.filter(isSummaryReq);
        expect(turnRequests).toHaveLength(1);
        expect(turnRequests[0]?.max_tokens).toBe(32768);
        expect(summaryRequests.length).toBeGreaterThanOrEqual(1);
        expect(bodies.every(b => b.max_tokens !== 8192)).toBe(true);
        expect(completes).toEqual([]);
        expect(errors).toHaveLength(1);
      },
    );
  });
});
