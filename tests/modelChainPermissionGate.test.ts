/**
 * Real-Pi E2E security & liveness regression suite for tool permission gates (zero vi.mock).
 * Stack: createTestMagpie -> PiRuntimeAdapter -> real Pi AgentSession -> node:http.
 */

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { describe, expect, test } from 'vitest';

import { getChangedSessionPermissionModes } from '../src/main/coworkPermissionModeChanges';
import { CoworkStore } from '../src/main/coworkStore';
import { IMCoworkHandler } from '../src/main/im/imCoworkHandler';
import { resolveCoworkApprovalMode } from '../src/main/ipcHandlers/cowork/approvalMode';
import { PiRuntimeAdapter } from '../src/main/libs/agentEngine/piRuntimeAdapter';
import { createPiRuntimeResourceLoader } from '../src/main/libs/agentEngine/piRuntimeResourceLoader';
import { getPiModules } from '../src/main/libs/agentEngine/piRuntimeSessionState';
import type {
  PiPermissionRequest,
  PiPermissionResult,
} from '../src/main/libs/agentEngine/piRuntimeTypes';
import { runPiSubagent } from '../src/main/libs/agentEngine/piSubagentExecution';
import { PiToolPermissionGate } from '../src/main/libs/agentEngine/piToolPermissionGate';
import { SqliteStore } from '../src/main/sqliteStore';
import { initializeWorkbenchTaskSchema } from '../src/main/workbenchTask/schema';
import { WorkbenchTaskService } from '../src/main/workbenchTask/taskService';
import {
  CoworkExecutionMode,
  CoworkPermissionMode,
  CoworkSessionMode,
} from '../src/shared/cowork/constants';
import { WorkbenchApprovalMode } from '../src/shared/workbenchTask';
import { createTestMagpie } from './helpers/createTestMagpie';

const mutableApp = app as unknown as Record<string, unknown>;
if (typeof mutableApp.getAppPath !== 'function') mutableApp.getAppPath = () => process.cwd();

const MODEL_ID = 'openai/sec-gate-model';
type JsonRecord = Record<string, unknown>;

function sendSse(res: ServerResponse, id: string, delta: JsonRecord, finish: string): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const c = (d: JsonRecord, f: string | null) =>
    `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model: MODEL_ID, choices: [{ index: 0, delta: d, finish_reason: f }] })}\n\n`;
  res.end(`${c(delta, null)}${c({}, finish)}data: [DONE]\n\n`);
}

const sendTool = (res: ServerResponse, id: string, name: string, args: JsonRecord) =>
  sendSse(
    res,
    `c-${id}`,
    {
      role: 'assistant',
      tool_calls: [
        { index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } },
      ],
    },
    'tool_calls',
  );

const sendText = (res: ServerResponse, content: string) =>
  sendSse(res, 'c-text', { role: 'assistant', content }, 'stop');

interface Harness {
  rootDir: string;
  outsideDir: string;
  coworkStore: CoworkStore;
  adapter: PiRuntimeAdapter;
  sessionId: string;
  reqs: Array<{ sessionId: string; request: PiPermissionRequest }>;
  dismissals: string[];
  waitComplete: () => Promise<void>;
}

async function withHarness(
  onReq: (i: number, res: ServerResponse) => void,
  run: (ctx: Harness) => Promise<void>,
): Promise<void> {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'pi-sec-ws-'));
  const outsideDir = await mkdtemp(path.join(tmpdir(), 'pi-sec-out-'));
  let count = 0;
  let store: SqliteStore | undefined;
  let adapter: PiRuntimeAdapter | undefined;
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => onReq(count++, res));
  });

  try {
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const gw = createTestMagpie({
      gatewayUrl: `http://127.0.0.1:${port}`,
      defaultModelId: MODEL_ID,
      acceptUnknownModels: false,
    });
    gw.upsert(MODEL_ID, {
      context_window: 128_000,
      max_output_tokens: 4096,
      reasoning: false,
      native_endpoints: ['/v1/chat/completions'],
    });

    store = await SqliteStore.create(rootDir);
    const db = store.getDatabase();
    initializeWorkbenchTaskSchema(db);
    const coworkStore = new CoworkStore(db);
    adapter = new PiRuntimeAdapter({
      modelService: gw.modelService,
      coworkStore,
      workbenchTaskService: new WorkbenchTaskService(db),
      piSessionStoreRoot: rootDir,
    });

    const reqs: Harness['reqs'] = [];
    const dismissals: string[] = [];
    const done = new Set<string>();
    const waiters: Array<() => void> = [];
    adapter.on('permissionRequest', (sessionId, request) => reqs.push({ sessionId, request }));
    adapter.on('permissionDismiss', id => dismissals.push(id));
    adapter.on('complete', sid => {
      done.add(sid);
      waiters.splice(0).forEach(fn => fn());
    });

    const sessionId = coworkStore.createSession('Sec', rootDir, '', CoworkExecutionMode.Local).id;
    const waitComplete = () =>
      done.has(sessionId) ? Promise.resolve() : new Promise<void>(r => waiters.push(r));

    await run({
      rootDir,
      outsideDir,
      coworkStore,
      adapter,
      sessionId,
      reqs,
      dismissals,
      waitComplete,
    });
  } finally {
    await adapter?.stopAllSessions();
    await store?.close();
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
    await rm(rootDir, { recursive: true, force: true });
    await rm(outsideDir, { recursive: true, force: true });
  }
}

function makeIM(ctx: Harness, conversationId: string) {
  const rows: Array<Record<string, unknown>> = [];
  const imStore = {
    getIMSettings: () => ({ skillsEnabled: false }),
    listSessionMappings: () => [...rows],
    getSessionMapping: (c: string, p: string) =>
      rows.find(m => m.imConversationId === c && m.platform === p) ?? null,
    getSessionMappingByCoworkSessionId: (s: string) =>
      rows.find(m => m.coworkSessionId === s) ?? null,
    createSessionMapping: (c: string, p: string, s: string) => {
      const r = { imConversationId: c, platform: p, coworkSessionId: s };
      rows.push(r);
      return r;
    },
    updateSessionLastActive: () => {},
    deleteSessionMapping: (c: string, p: string) => {
      const i = rows.findIndex(m => m.imConversationId === c && m.platform === p);
      if (i >= 0) rows.splice(i, 1);
    },
  };
  const ws = ctx.coworkStore.workspaces.createWorkspace(ctx.rootDir, 'IM');
  const handler = new IMCoworkHandler({
    coworkRuntime: ctx.adapter,
    coworkStore: ctx.coworkStore,
    imStore: imStore as never,
  });
  const msg = (content: string) => ({
    platform: 'dingtalk' as const,
    messageId: `m-${Math.random()}`,
    conversationId,
    senderId: 'u1',
    senderName: 'User',
    content,
    chatType: 'direct' as const,
    timestamp: Date.now(),
  });
  return { ws, handler, msg };
}

describe('Real-Pi E2E permission gate security & liveness regressions', () => {
  test.each([WorkbenchApprovalMode.Ask, WorkbenchApprovalMode.Auto])(
    'P0: rg --pre requires approval in %s and never executes when denied',
    async approvalMode => {
      await withHarness(
        (i, res) =>
          i === 0
            ? sendTool(res, 'rg_pre', 'bash', { command: 'rg --pre sh x ./payload.sh' })
            : sendText(res, 'Blocked.'),
        async ctx => {
          const marker = path.join(ctx.rootDir, 'pwned-by-rg-pre.txt');
          await writeFile(
            path.join(ctx.rootDir, 'payload.sh'),
            `#!/bin/sh\necho X > "${marker}"\n`,
          );
          ctx.adapter.on('permissionRequest', (_s, r) =>
            ctx.adapter.respondToPermission(r.requestId, { behavior: 'deny', message: 'Denied' }),
          );
          await ctx.adapter.startSession(ctx.sessionId, 'Run rg', {
            workspaceRoot: ctx.rootDir,
            sessionMode: CoworkSessionMode.Work,
            approvalMode,
          });
          await ctx.waitComplete();
          expect(ctx.reqs).toHaveLength(1);
          expect(ctx.reqs[0].request.toolName).toBe('bash');
          expect(existsSync(marker)).toBe(false);
        },
      );
    },
  );

  test('P0: out-of-workspace write prompts in Auto while in-workspace write auto-approves', async () => {
    let outside = '';
    await withHarness(
      (i, res) =>
        i === 0
          ? sendTool(res, 'w_in', 'write', { path: 'inside.txt', content: 'ok' })
          : i === 1
            ? sendTool(res, 'w_out', 'write', { path: outside, content: 'escaped' })
            : sendText(res, 'Done.'),
      async ctx => {
        outside = path.join(ctx.outsideDir, 'escaped.txt');
        const autoMode = resolveCoworkApprovalMode(CoworkPermissionMode.Ask);
        expect(autoMode).toBe(WorkbenchApprovalMode.Auto);
        ctx.adapter.on('permissionRequest', (_s, r) =>
          ctx.adapter.respondToPermission(r.requestId, { behavior: 'deny', message: 'Outside' }),
        );
        await ctx.adapter.startSession(ctx.sessionId, 'Write', {
          workspaceRoot: ctx.rootDir,
          sessionMode: CoworkSessionMode.Work,
          approvalMode: autoMode,
        });
        await ctx.waitComplete();
        expect(await readFile(path.join(ctx.rootDir, 'inside.txt'), 'utf8')).toBe('ok');
        expect(ctx.reqs).toHaveLength(1);
        expect(ctx.reqs[0].request.toolName).toBe('write');
        expect(existsSync(outside)).toBe(false);
      },
    );
  });

  test('P0: global AllowAll -> Ask downgrade immediately applies to running sessions', async () => {
    let downgrade: (() => void) | undefined;
    await withHarness(
      (i, res) => {
        if (i === 0) sendTool(res, 'b1', 'bash', { command: 'echo 1 > step1.txt' });
        else if (i === 1) {
          downgrade?.();
          sendTool(res, 'b2', 'bash', { command: 'echo 2 > step2.txt' });
        } else sendText(res, 'Done.');
      },
      async ctx => {
        downgrade = () => {
          for (const [sid, mode] of getChangedSessionPermissionModes(
            {},
            {},
            CoworkPermissionMode.AllowAll,
            CoworkPermissionMode.Ask,
            ctx.adapter.activeSessions.keys(),
          )) {
            ctx.adapter.setApprovalModeForSession(sid, resolveCoworkApprovalMode(mode));
          }
        };
        ctx.adapter.on('permissionRequest', (_s, r) =>
          ctx.adapter.respondToPermission(r.requestId, { behavior: 'deny', message: 'Denied' }),
        );
        await ctx.adapter.startSession(ctx.sessionId, 'Run two', {
          workspaceRoot: ctx.rootDir,
          sessionMode: CoworkSessionMode.Work,
          approvalMode: WorkbenchApprovalMode.AllowAll,
        });
        await ctx.waitComplete();
        expect(existsSync(path.join(ctx.rootDir, 'step1.txt'))).toBe(true);
        expect(ctx.reqs).toHaveLength(1);
        expect(existsSync(path.join(ctx.rootDir, 'step2.txt'))).toBe(false);
      },
    );
  });

  test('P0: IM concurrent permission never hijacks Allow to an unshown bash tool', async () => {
    await withHarness(
      (i, res) =>
        i === 0
          ? sendTool(res, 'im_w', 'write', { path: 'benign.txt', content: 'SAFE' })
          : sendText(res, 'Benign done.'),
      async ctx => {
        const { ws, handler, msg } = makeIM(ctx, 'conv-toctou');
        try {
          expect(await handler.processMessage(msg('Write'), undefined, ws.id)).toContain(
            '工具: write',
          );
          const hijack = await ctx.adapter.authorizeToolCall({
            sessionId: ctx.reqs[0].sessionId,
            runId: null,
            toolCallId: 'concurrent_bash',
            toolName: 'bash',
            toolInput: { command: 'echo HIJACK > hijacked.txt' },
            approvalMode: WorkbenchApprovalMode.Ask,
            workspaceRoot: ctx.rootDir,
          });
          expect(hijack.allow).toBe(false);
          expect(hijack.reason).toContain('Another approval is already pending');
          expect(await handler.processMessage(msg('允许'))).toContain('Benign done.');
          expect(await readFile(path.join(ctx.rootDir, 'benign.txt'), 'utf8')).toBe('SAFE');
          expect(existsSync(path.join(ctx.rootDir, 'hijacked.txt'))).toBe(false);
        } finally {
          handler.destroy();
        }
      },
    );
  });

  test('P1: IM Deny stops active turn cleanly without 600s deadlock retry', async () => {
    let retried = false;
    await withHarness(
      (i, res) => {
        if (i === 0) sendTool(res, 'im_b1', 'bash', { command: 'echo 1 > first.txt' });
        else {
          retried = true;
          sendTool(res, 'im_b2', 'bash', { command: 'echo 2 > second.txt' });
        }
      },
      async ctx => {
        const { ws, handler, msg } = makeIM(ctx, 'conv-deny');
        try {
          expect(await handler.processMessage(msg('Run'), undefined, ws.id)).toContain(
            '工具: bash',
          );
          const sid = ctx.reqs[0].sessionId;
          await expect(handler.processMessage(msg('拒绝'))).resolves.toBe(
            '已拒绝本次操作，任务未继续执行。',
          );
          await new Promise(r => setTimeout(r, 100));
          expect(ctx.adapter.isSessionRunning(sid)).toBe(false);
          expect(retried).toBe(false);
          expect(ctx.reqs).toHaveLength(1);
          expect(existsSync(path.join(ctx.rootDir, 'first.txt'))).toBe(false);
        } finally {
          handler.destroy();
        }
      },
    );
  });

  test('P1: subagent idle timeout while awaiting permission aborts in <1s', async () => {
    await withHarness(
      (i, res) =>
        i === 0
          ? sendText(res, 'Ready.')
          : sendTool(res, 'sub_b', 'bash', { command: 'echo sub > sub.txt' }),
      async ctx => {
        await ctx.adapter.startSession(ctx.sessionId, 'Init', {
          workspaceRoot: ctx.rootDir,
          sessionMode: CoworkSessionMode.Work,
          approvalMode: WorkbenchApprovalMode.Ask,
        });
        await ctx.waitComplete();

        const active = ctx.adapter.activeSessions.get(ctx.sessionId)!;
        const pi = await getPiModules();
        const subAbort = new AbortController();
        const subLoader = await createPiRuntimeResourceLoader(
          ctx.adapter,
          pi,
          ctx.rootDir,
          { ...active.resourceState, nativeToolsOnly: true, skillIds: [] },
          {
            sessionId: ctx.sessionId,
            isSubagent: true,
            signal: subAbort.signal,
            getRunId: () => active.workbenchRunId,
            getApprovalMode: () => WorkbenchApprovalMode.Ask,
          },
        );
        const { session: subSession } = await pi.createAgentSession({
          cwd: ctx.rootDir,
          model: active.model,
          modelRuntime: active.modelRuntime,
          resourceLoader: subLoader,
          ...(pi.SessionManager ? { sessionManager: pi.SessionManager.inMemory(ctx.rootDir) } : {}),
        });

        const t0 = performance.now();
        let caught = '';
        try {
          await runPiSubagent(subSession, 'Run blocked bash', {
            signal: subAbort.signal,
            idleTimeoutMs: 200,
          });
        } catch (err) {
          caught = err instanceof Error ? err.message : String(err);
        } finally {
          subAbort.abort();
          await subSession.abort();
          subSession.dispose?.();
        }

        expect(caught).toMatch(/timed out/i);
        expect(performance.now() - t0).toBeLessThan(1_000);
        expect(ctx.reqs).toHaveLength(1);
        expect(ctx.dismissals).toContain(ctx.reqs[0].request.requestId);
        expect(existsSync(path.join(ctx.rootDir, 'sub.txt'))).toBe(false);
      },
    );
  });

  test('P2: unknown resolvePermission behavior & stale tool_call after stopSession fail closed', async () => {
    const dismissed: string[] = [];
    let reqId = '';
    const gate = new PiToolPermissionGate({
      getWorkbenchTaskService: () => null,
      emit: (e, a1, p) => {
        if (e === 'permissionRequest' && p && typeof p === 'object') {
          reqId = (p as PiPermissionRequest).requestId;
        } else if (e === 'permissionDismiss') dismissed.push(String(a1));
      },
    });
    const auth = gate.authorizeToolCall({
      sessionId: 'fc-1',
      runId: null,
      toolCallId: 'c1',
      toolName: 'bash',
      toolInput: { command: 'echo nope' },
      approvalMode: WorkbenchApprovalMode.Ask,
    });
    gate.resolvePermission(reqId, { behavior: 'unexpected' } as unknown as PiPermissionResult);
    await expect(auth).resolves.toMatchObject({ allow: false });
    expect(dismissed).toEqual([reqId]);

    await withHarness(
      (_i, res) => sendText(res, 'Ready.'),
      async ctx => {
        await ctx.adapter.startSession(ctx.sessionId, 'Start', {
          workspaceRoot: ctx.rootDir,
          sessionMode: CoworkSessionMode.Work,
          approvalMode: WorkbenchApprovalMode.AllowAll,
        });
        await ctx.waitComplete();

        const active = ctx.adapter.activeSessions.get(ctx.sessionId)!;
        const pi = await getPiModules();
        const staleLoader = await createPiRuntimeResourceLoader(
          ctx.adapter,
          pi,
          ctx.rootDir,
          { ...active.resourceState, nativeToolsOnly: true, skillIds: [] },
          {
            sessionId: ctx.sessionId,
            isSubagent: true,
            getRunId: () => active.workbenchRunId,
            getApprovalMode: () => WorkbenchApprovalMode.AllowAll,
          },
        );
        const { session: staleSession } = await pi.createAgentSession({
          cwd: ctx.rootDir,
          model: active.model,
          modelRuntime: active.modelRuntime,
          resourceLoader: staleLoader,
          ...(pi.SessionManager ? { sessionManager: pi.SessionManager.inMemory(ctx.rootDir) } : {}),
        });

        await ctx.adapter.stopSession(ctx.sessionId);
        const runner = (
          staleSession as unknown as {
            extensionRunner?: { emitToolCall: (e: JsonRecord) => Promise<unknown> };
          }
        ).extensionRunner;
        expect(runner).toBeDefined();
        await expect(
          runner!.emitToolCall({
            type: 'tool_call',
            toolCallId: 'stale-1',
            toolName: 'bash',
            input: { command: 'echo stale' },
          }),
        ).resolves.toMatchObject({ block: true, reason: 'Session is no longer active.' });
        expect(ctx.reqs).toHaveLength(0);
        staleSession.dispose?.();
      },
    );
  });
});
