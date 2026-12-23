/**
 * Real-Pi E2E queue, ownership, and lifecycle regression tests (zero vi.mock).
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
import type { PiPermissionRequest } from '../src/main/libs/agentEngine/piRuntimeTypes';
import type { ProjectMemoryService } from '../src/main/memory/projectMemoryService';
import { SqliteStore } from '../src/main/sqliteStore';
import { initializeWorkbenchTaskSchema } from '../src/main/workbenchTask/schema';
import { WorkbenchTaskService } from '../src/main/workbenchTask/taskService';
import {
  CoworkExecutionMode,
  CoworkMessageType,
  CoworkSessionMode,
} from '../src/shared/cowork/constants';
import { CoworkQueueItemStatus } from '../src/shared/cowork/pendingMessageQueue';
import type { MagpieModel } from '../src/shared/magpie/types';
import { WorkbenchApprovalMode } from '../src/shared/workbenchTask';
import { createTestMagpie } from './helpers/createTestMagpie';

const mutableApp = app as unknown as Record<string, unknown>;
if (typeof mutableApp.getAppPath !== 'function') mutableApp.getAppPath = () => process.cwd();

type Obj = Record<string, unknown>;

async function readJson(req: IncomingMessage): Promise<Obj> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.from(c));
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Obj;
}

const chunk = (model: string, delta: Obj, finish: string | null, id = 'ql') =>
  JSON.stringify({
    id,
    object: 'chat.completion.chunk',
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(finish ? { usage: { prompt_tokens: 48, completion_tokens: 16, total_tokens: 64 } } : {}),
  });

const sendSse = (res: ServerResponse, frames: string[]) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(frames.map(f => `data: ${f}\n\n`).join(''));
};
const sendText = (res: ServerResponse, model: string, content: string) =>
  sendSse(res, [
    chunk(model, { role: 'assistant', content }, null),
    chunk(model, {}, 'stop'),
    '[DONE]',
  ]);
const sendTool = (
  res: ServerResponse,
  model: string,
  id: string,
  name: string,
  args: Obj,
  finish: 'tool_calls' | 'length' = 'tool_calls',
) => {
  const raw = finish === 'length' ? JSON.stringify(args).slice(0, -6) : JSON.stringify(args);
  const fn = { name, arguments: raw };
  sendSse(res, [
    chunk(
      model,
      { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: fn }] },
      null,
      id,
    ),
    chunk(model, {}, finish, id),
    '[DONE]',
  ]);
};
const sendErr = (res: ServerResponse, status: number, message: string) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message } }));
};
async function waitFor(fn: () => boolean, ms = 4_000): Promise<void> {
  for (const end = Date.now() + ms; !fn();) {
    if (Date.now() > end) throw new Error('Timed out');
    await new Promise(r => setTimeout(r, 10));
  }
}
const msgTexts = (store: CoworkStore, sid: string, type: CoworkMessageType) =>
  (store.getSession(sid, null, { includeArtifacts: false })?.messages ?? [])
    .filter(m => m.type === type)
    .map(m => m.content);
const pending = (a: PiRuntimeAdapter, sid: string) =>
  a.listPendingMessages(sid).filter(i => i.status === CoworkQueueItemStatus.Pending);

interface Ctx {
  opts: { workspaceRoot: string; sessionMode: typeof CoworkSessionMode.Work };
  bodies: Obj[];
  adapter: PiRuntimeAdapter;
  store: CoworkStore;
  sid: string;
  events: string[];
  completes: string[];
  errors: Array<{ sid: string; error: CoworkError }>;
  perms: Array<{ sid: string; request: PiPermissionRequest }>;
}

async function withHarness(
  cfg: {
    modelId: string;
    extraModels?: Array<{ id: string; patch?: Partial<MagpieModel> }>;
    memory?: ProjectMemoryService;
    onRequest: (body: Obj, res: ServerResponse, index: number) => void;
  },
  run: (ctx: Ctx) => Promise<void>,
): Promise<void> {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'pi-ql-'));
  const bodies: Obj[] = [];
  const serverErrors: unknown[] = [];
  let sqlite: SqliteStore | undefined;
  let adapter: PiRuntimeAdapter | undefined;
  const server = createServer((req, res) => {
    void readJson(req)
      .then(body => {
        const idx = bodies.length;
        bodies.push(body);
        cfg.onRequest(body, res, idx);
      })
      .catch(err => {
        serverErrors.push(err);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
  });

  try {
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const gw = createTestMagpie({
      gatewayUrl: `http://127.0.0.1:${port}`,
      defaultModelId: cfg.modelId,
      acceptUnknownModels: false,
    });
    const base = {
      reasoning: false,
      context_window: 128_000,
      max_output_tokens: 4096,
      native_endpoints: ['/v1/chat/completions'],
    };
    gw.upsert(cfg.modelId, base);
    for (const m of cfg.extraModels ?? [])
      gw.upsert(m.id, { ...base, max_output_tokens: 16_384, ...m.patch });
    sqlite = await SqliteStore.create(rootDir);
    const db = sqlite.getDatabase();
    initializeWorkbenchTaskSchema(db);
    const store = new CoworkStore(db);
    adapter = new PiRuntimeAdapter({
      modelService: gw.modelService,
      coworkStore: store,
      workbenchTaskService: new WorkbenchTaskService(db),
      projectMemoryService: cfg.memory,
      piSessionStoreRoot: rootDir,
    });
    const events: string[] = [];
    const completes: string[] = [];
    const errors: Array<{ sid: string; error: CoworkError }> = [];
    const perms: Array<{ sid: string; request: PiPermissionRequest }> = [];
    adapter.on('started', () => events.push('started'));
    adapter.on('complete', sid => {
      events.push('complete');
      completes.push(sid);
    });
    adapter.on('error', (sid, err) => {
      events.push('error');
      errors.push({ sid, error: err });
    });
    adapter.on('permissionRequest', (sid, request) => perms.push({ sid, request }));
    const session = store.createSession('QL', rootDir, '', CoworkExecutionMode.Local);
    const opts = { workspaceRoot: rootDir, sessionMode: CoworkSessionMode.Work };
    await run({ opts, bodies, adapter, store, sid: session.id, events, completes, errors, perms });
    expect(serverErrors).toEqual([]);
  } finally {
    await adapter?.stopAllSessions();
    await sqlite?.close();
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
    await rm(rootDir, { recursive: true, force: true });
  }
}

describe('Model-chain queue & ownership lifecycle (real Pi E2E)', () => {
  test('1. concurrent continueSession while streaming rejects without mutating state', async () => {
    const modelId = 'deepseek/ql-stream';
    const release = Promise.withResolvers<void>();
    let sent = false;
    await withHarness(
      {
        modelId,
        extraModels: [{ id: 'deepseek/ql-alt' }],
        onRequest: (_b, res) => {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(`data: ${chunk(modelId, { role: 'assistant', content: 'FIRST ' }, null)}\n\n`);
          sent = true;
          void release.promise.then(() => {
            res.write(`data: ${chunk(modelId, { content: 'SECOND' }, 'stop')}\n\n`);
            res.end('data: [DONE]\n\n');
          });
        },
      },
      async ({ opts, bodies, adapter, store, sid, events, completes, errors }) => {
        const turn1 = adapter.startSession(sid, 'Turn 1', opts);
        await waitFor(() => sent && (adapter.activeSessions.get(sid)?.answerText.length ?? 0) > 0);
        await expect(adapter.continueSession(sid, 'Race 2', opts)).rejects.toThrow(
          /already active/,
        );
        await expect(
          adapter.continueSession(sid, 'Recreate', { ...opts, modelOverride: 'deepseek/ql-alt' }),
        ).rejects.toThrow(/already active/);
        expect(adapter.isSessionRunning(sid)).toBe(true);
        expect(adapter.activeSessions.get(sid)?.answerText).toContain('FIRST');
        release.resolve();
        await turn1;
        expect(bodies).toHaveLength(1);
        expect(errors).toEqual([]);
        expect(completes).toEqual([sid]);
        expect(events).toEqual(['started', 'complete']);
        expect(msgTexts(store, sid, CoworkMessageType.User)).toEqual(['Turn 1']);
        expect(msgTexts(store, sid, CoworkMessageType.Assistant)).toEqual(['FIRST SECOND']);
      },
    );
  });

  test('2. concurrent idle continueSession rejects Call B without dropping Prompt A', async () => {
    const modelId = 'deepseek/ql-idle';
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let calls = 0;
    const memory = {
      buildProjectContext: async () => {
        if (++calls === 2) {
          entered.resolve();
          await release.promise;
        }
        return null;
      },
    } as unknown as ProjectMemoryService;
    await withHarness(
      { modelId, memory, onRequest: (_b, res, i) => sendText(res, modelId, `Reply ${i + 1}`) },
      async ({ opts, bodies, adapter, store, sid, completes, errors }) => {
        await adapter.startSession(sid, 'Init', opts);
        const callA = adapter.continueSession(sid, 'PROMPT_A', opts);
        await entered.promise;
        await expect(adapter.continueSession(sid, 'PROMPT_B', opts)).rejects.toThrow(
          /already active/,
        );
        release.resolve();
        await callA;
        expect(errors).toEqual([]);
        expect(completes).toEqual([sid, sid]);
        expect(bodies).toHaveLength(2);
        expect(JSON.stringify(bodies[1])).toContain('PROMPT_A');
        expect(JSON.stringify(bodies[1])).not.toContain('PROMPT_B');
        expect(msgTexts(store, sid, CoworkMessageType.User)).toEqual(['Init', 'PROMPT_A']);
      },
    );
  });

  test('3. 401 skips queued followUp and allows later idle control action', async () => {
    const modelId = 'deepseek/ql-401';
    const hold = Promise.withResolvers<void>();
    let arrived = false;
    await withHarness(
      {
        modelId,
        onRequest: (_b, res, i) => {
          if (i === 0) {
            arrived = true;
            void hold.promise.then(() => sendErr(res, 401, '401 Unauthorized: invalid api key'));
            return;
          }
          sendText(res, modelId, 'Must not run');
        },
      },
      async ({ opts, bodies, adapter, sid, completes, errors }) => {
        const turn1 = adapter.startSession(sid, 'Turn 1', opts);
        await waitFor(() => arrived);
        expect((await adapter.enqueuePendingMessage(sid, 'FOLLOWUP_401')).success).toBe(true);
        hold.resolve();
        await turn1;
        expect(bodies).toHaveLength(1);
        expect(completes).toEqual([]);
        expect(errors[0]?.error.kind).toBe(CoworkErrorKind.AuthExpired);
        expect(pending(adapter, sid)).toEqual([]);
        let ran = false;
        expect(
          adapter.enqueueControlAction(sid, async () => {
            ran = true;
          }),
        ).toEqual({ success: true });
        await waitFor(() => ran);
      },
    );
  });

  test('4. retry-exhausted 503 with followUp emits single error and never resurrects', async () => {
    const modelId = 'deepseek/ql-503';
    const hold = Promise.withResolvers<void>();
    let arrived = false;
    await withHarness(
      {
        modelId,
        onRequest: (body, res, i) => {
          if (JSON.stringify(body.messages ?? []).includes('FOLLOWUP_503'))
            return sendText(res, modelId, 'Resurrected!');
          if (i === 0) {
            arrived = true;
            void hold.promise.then(() => sendErr(res, 503, '503 Service Unavailable'));
            return;
          }
          sendErr(res, 503, '503 Service Unavailable');
        },
      },
      async ({ opts, bodies, adapter, sid, completes, errors }) => {
        const turn1 = adapter.startSession(sid, 'Turn 1 503', opts);
        await waitFor(() => arrived);
        expect((await adapter.enqueuePendingMessage(sid, 'FOLLOWUP_503')).success).toBe(true);
        hold.resolve();
        await turn1;
        expect(completes).toEqual([]);
        expect(errors).toHaveLength(1);
        expect(bodies.some(b => JSON.stringify(b).includes('FOLLOWUP_503'))).toBe(false);
        expect(pending(adapter, sid)).toEqual([]);
      },
    );
  }, 20_000);

  test('5. OutputTruncated breaker clears followUp so Turn 2 stays clean', async () => {
    const modelId = 'deepseek/ql-trunc';
    const hold = Promise.withResolvers<void>();
    let arrived = false;
    let turn2Count = 0;
    await withHarness(
      {
        modelId,
        onRequest: (body, res, i) => {
          const text = JSON.stringify(body.messages ?? []);
          if (text.includes('FRESH_TURN_2') || text.includes('ORPHAN_FOLLOWUP')) {
            turn2Count += 1;
            return sendText(res, modelId, 'Clean Turn 2');
          }
          const trunc = () =>
            sendTool(res, modelId, `t-${i}`, 'write', { path: 'a.txt', content: 'x' }, 'length');
          if (i === 0) {
            arrived = true;
            void hold.promise.then(trunc);
            return;
          }
          trunc();
        },
      },
      async ({ opts, bodies, adapter, sid, completes, errors }) => {
        const turn1 = adapter.startSession(sid, 'Trigger breaker', opts);
        await waitFor(() => arrived);
        expect((await adapter.enqueuePendingMessage(sid, 'ORPHAN_FOLLOWUP')).success).toBe(true);
        hold.resolve();
        await turn1;
        expect(completes).toEqual([]);
        expect(errors[0]?.error.kind).toBe(CoworkErrorKind.OutputTruncated);
        expect(pending(adapter, sid)).toEqual([]);
        await adapter.continueSession(sid, 'FRESH_TURN_2', opts);
        expect(turn2Count).toBe(1);
        expect(completes).toEqual([sid]);
        expect(bodies.some(b => JSON.stringify(b).includes('ORPHAN_FOLLOWUP'))).toBe(false);
      },
    );
  });

  test('6. unattended AllowAll never leaks and pending permission rejects steer', async () => {
    const modelId = 'deepseek/ql-unattended';
    await withHarness(
      {
        modelId,
        onRequest: (body, res, i) => {
          if (i === 2 && !JSON.stringify(body.messages ?? []).includes('"role":"tool"'))
            return sendTool(res, modelId, 'bash-fg', 'bash', { command: 'echo leaked' });
          sendText(res, modelId, `Done ${i + 1}`);
        },
      },
      async ({ opts, adapter, sid, perms }) => {
        await adapter.startSession(sid, 'FG 1', {
          ...opts,
          approvalMode: WorkbenchApprovalMode.Ask,
        });
        await adapter.continueSession(sid, 'Cron 2', {
          ...opts,
          unattended: true,
          approvalMode: WorkbenchApprovalMode.AllowAll,
        });
        const turn3 = adapter.continueSession(sid, 'FG 3', opts);
        await waitFor(() => perms.length === 1);
        expect(perms[0]?.request.toolName.toLowerCase()).toBe('bash');
        expect(adapter.activeSessions.get(sid)?.approvalMode).not.toBe(
          WorkbenchApprovalMode.AllowAll,
        );
        await expect(adapter.steerInput(sid, 'Steer')).resolves.toMatchObject({ success: false });
        await expect(adapter.enqueuePendingMessage(sid, 'FollowUp')).resolves.toMatchObject({
          success: false,
        });
        adapter.respondToPermission(perms[0]!.request.requestId, {
          behavior: 'deny',
          message: 'No',
        });
        await turn3;
      },
    );
  });

  test('7. patchSession guards, revalidateModelScope reservation, and stopSession clear order', async () => {
    const modelId = 'deepseek/ql-patch-a';
    const modelB = 'deepseek/ql-patch-b';
    const hold = Promise.withResolvers<void>();
    let arrived = false;
    await withHarness(
      {
        modelId,
        extraModels: [{ id: modelB, patch: { max_output_tokens: 16_384 } }],
        onRequest: (_b, res, i) => {
          if (i === 0) {
            arrived = true;
            void hold.promise.then(() => sendText(res, modelId, 'Done 1'));
            return;
          }
          sendText(res, modelId, 'Done 2');
        },
      },
      async ({ opts, adapter, sid }) => {
        const pendingAtStop: number[] = [];
        adapter.on('sessionStopped', id =>
          pendingAtStop.push(adapter.listPendingMessages(id).length),
        );
        const turn1 = adapter.startSession(sid, 'Turn 1', opts);
        await waitFor(() => arrived);
        const active = adapter.activeSessions.get(sid)!;
        const origModel = active.model;
        await expect(adapter.patchSession(sid, { model: modelB })).rejects.toThrow(/active/i);
        expect(active.model).toBe(origModel);
        expect((await adapter.enqueuePendingMessage(sid, 'Pending')).success).toBe(true);
        adapter.stopSession(sid);
        hold.resolve();
        await turn1;
        expect(pendingAtStop).toEqual([0]);
        expect(adapter.listPendingMessages(sid)).toEqual([]);
        await expect(adapter.patchSession(sid, { model: modelB })).resolves.toBeUndefined();
        expect(active.requestedModelOverride).not.toBe(modelB);

        await adapter.startSession(sid, 'Turn 2', opts);
        const live = adapter.activeSessions.get(sid)!;
        const revIn = Promise.withResolvers<void>();
        const revOut = Promise.withResolvers<void>();
        live.revalidateModelScope = async () => {
          revIn.resolve();
          await revOut.promise;
        };
        const reserved = adapter.continueSession(sid, 'Turn 3', { ...opts, onSettled: () => {} });
        await revIn.promise;
        expect(adapter.isSessionRunning(sid)).toBe(true);
        expect(adapter.isSessionReservedForDelivery(sid)).toBe(true);
        await expect(adapter.startSession(sid, 'Clobber', opts)).rejects.toThrow(/already active/);
        await expect(adapter.compactSession(sid)).rejects.toThrow(/still running/);
        revOut.resolve();
        await reserved;
      },
    );
  });
});
