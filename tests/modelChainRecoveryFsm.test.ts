/**
 * End-to-end real-Pi turn recovery FSM tests (zero vi.mock).
 *
 * Drives createTestMagpie -> PiRuntimeAdapter -> AgentSession -> node:http for:
 * 1. Persistent context overflow (400 maximum context length) -> preserves
 *    CoworkErrorKind.InputTooLong (never Unknown) with bounded requests (<= 4).
 * 2. Persistent finish_reason='length' truncated tool_calls -> trips breaker
 *    after 2 consecutive truncations (no infinite loop, corrupted tool never runs),
 *    settling as OutputTruncated with 0 completes.
 * 3. Single truncated tool_calls followed by valid reply -> self-recovers cleanly.
 */

import { access, mkdtemp, rm } from 'node:fs/promises';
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

async function readJsonBody(req: IncomingMessage): Promise<JsonRecord> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as JsonRecord;
}

function sendSseFrames(res: ServerResponse, frames: string[]): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(frames.map(frame => `data: ${frame}\n\n`).join(''));
}

function sendOpenAiTextSse(res: ServerResponse, model: string, content: string): void {
  sendSseFrames(res, [
    JSON.stringify({
      id: 'chatcmpl-fsm-ok',
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    }),
    JSON.stringify({
      id: 'chatcmpl-fsm-ok',
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 64, completion_tokens: 24, total_tokens: 88 },
    }),
    '[DONE]',
  ]);
}

function sendTruncatedWriteToolCallSse(
  res: ServerResponse,
  model: string,
  callId: string,
  targetPath: string,
): void {
  const partialArgs = JSON.stringify({ path: targetPath, content: 'truncated payload' }).slice(
    0,
    -8,
  );
  sendSseFrames(res, [
    JSON.stringify({
      id: `chatcmpl-trunc-${callId}`,
      object: 'chat.completion.chunk',
      model,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: 'function',
                function: { name: 'write', arguments: partialArgs },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    }),
    JSON.stringify({
      id: `chatcmpl-trunc-${callId}`,
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'length' }],
      usage: { prompt_tokens: 120, completion_tokens: 8192, total_tokens: 8312 },
    }),
    '[DONE]',
  ]);
}

async function withRecoveryHarness(
  opts: {
    modelId: string;
    modelPatch?: Partial<MagpieModel>;
    onRequest: (body: JsonRecord, res: ServerResponse, index: number) => void;
  },
  run: (ctx: {
    rootDir: string;
    bodies: JsonRecord[];
    sessionId: string;
    completes: string[];
    errors: Array<{ sessionId: string; error: CoworkError }>;
    startWork: (prompt: string) => Promise<void>;
    continueWork: (prompt: string) => Promise<void>;
  }) => Promise<void>,
): Promise<void> {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'pi-recovery-fsm-'));
  const bodies: JsonRecord[] = [];
  const serverErrors: unknown[] = [];
  let store: SqliteStore | undefined;
  let adapter: PiRuntimeAdapter | undefined;
  const server = createServer((req, res) => {
    void readJsonBody(req)
      .then(body => {
        const index = bodies.length;
        bodies.push(body);
        opts.onRequest(body, res, index);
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
      context_window: 128_000,
      max_output_tokens: 8192,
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
      'Recovery FSM test',
      rootDir,
      '',
      CoworkExecutionMode.Local,
    );
    const turnOpts = { workspaceRoot: rootDir, sessionMode: CoworkSessionMode.Work };
    await run({
      rootDir,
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

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

describe('Model-chain turn recovery FSM (real Pi E2E)', () => {
  test('1a. persistent 400 context overflow preserves InputTooLong with bounded request count (<= 4)', async () => {
    const modelId = 'deepseek/overflow-fsm-model';
    await withRecoveryHarness(
      {
        modelId,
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
        await startWork('Trigger persistent context overflow.');
        expect(completes).toEqual([]);
        expect(errors).toHaveLength(1);
        expect(errors[0]?.error.kind).toBe(CoworkErrorKind.InputTooLong);
        expect(bodies.length).toBeLessThanOrEqual(4);
      },
    );
  });

  test('1b. overflow compaction succeeds then retry overflows -> preserves InputTooLong (never Unknown)', async () => {
    const modelId = 'deepseek/overflow-retry-exhaust-model';
    let turn3Started = false;
    await withRecoveryHarness(
      {
        modelId,
        onRequest: (body, res) => {
          const serialized = JSON.stringify(body.messages ?? []);
          if (serialized.includes('context summarization assistant')) {
            sendOpenAiTextSse(res, modelId, '## Goal\nCondensed history.');
            return;
          }
          if (serialized.includes('TURN3_OVERFLOW')) {
            turn3Started = true;
          }
          if (turn3Started) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                error: {
                  message:
                    "This model's maximum context length is 8192 tokens. However, your messages resulted in 10000 tokens.",
                },
              }),
            );
            return;
          }
          sendOpenAiTextSse(res, modelId, 'Setup reply recorded.');
        },
      },
      async ({ sessionId, completes, errors, startWork, continueWork }) => {
        await startWork('Setup turn 1.');
        await continueWork('Setup turn 2.');
        expect(completes).toEqual([sessionId, sessionId]);
        expect(errors).toEqual([]);

        await continueWork('TURN3_OVERFLOW trigger.');
        expect(completes).toEqual([sessionId, sessionId]);
        expect(errors).toHaveLength(1);
        expect(errors[0]?.error.kind).toBe(CoworkErrorKind.InputTooLong);
      },
    );
  });

  test('2. persistent length-truncated tool_calls trips breaker after 2 calls without executing corrupted tool', async () => {
    const modelId = 'deepseek/truncated-tool-loop-model';
    let targetFile = '';
    await withRecoveryHarness(
      {
        modelId,
        onRequest: (_body, res, index) => {
          if (index >= 5) {
            res.writeHead(500, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'Server loop breaker triggered' } }));
            return;
          }
          sendTruncatedWriteToolCallSse(res, modelId, `call-trunc-${index + 1}`, targetFile);
        },
      },
      async ({ rootDir, bodies, completes, errors, startWork }) => {
        targetFile = path.join(rootDir, 'corrupted_file.txt');
        await startWork('Write a very large file.');

        expect(bodies.length).toBe(2);
        expect(await fileExists(targetFile)).toBe(false);
        expect(completes).toEqual([]);
        expect(errors).toHaveLength(1);
        expect(errors[0]?.error.kind).toBe(CoworkErrorKind.OutputTruncated);
      },
    );
  });

  test('3. single length-truncated tool_calls followed by valid reply still self-recovers cleanly', async () => {
    const modelId = 'deepseek/single-truncated-tool-recovery-model';
    let targetFile = '';
    await withRecoveryHarness(
      {
        modelId,
        onRequest: (_body, res, index) => {
          if (index === 0) {
            sendTruncatedWriteToolCallSse(res, modelId, 'call-trunc-once', targetFile);
            return;
          }
          sendOpenAiTextSse(res, modelId, 'Recovered cleanly after one truncated tool call.');
        },
      },
      async ({ rootDir, bodies, sessionId, completes, errors, startWork }) => {
        targetFile = path.join(rootDir, 'should_not_exist.txt');
        await startWork('Write a file or recover cleanly.');

        expect(bodies.length).toBe(2);
        expect(await fileExists(targetFile)).toBe(false);
        expect(errors).toEqual([]);
        expect(completes).toEqual([sessionId]);
      },
    );
  });
});
