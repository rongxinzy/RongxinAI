import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

import { MemoryOutboxOperation, MemoryOutboxStatus } from '../src/main/memory/constants';
import { MemoryInjectionDedup } from '../src/main/memory/memoryInjectionDedup';
import { processMemoryOutboxItem } from '../src/main/memory/memoryOutboxProcessor';
import { MemoryOutboxScheduler } from '../src/main/memory/memoryOutboxScheduler';
import { recallMemoryScope } from '../src/main/memory/memoryRecallSupport';
import { ProjectMemoryService } from '../src/main/memory/projectMemoryService';
import { MemoryRepository } from '../src/main/memory/repository';
import { EngramRequestError, ZhiYuanEngramAdapter } from '../src/main/memory/zhiyuanEngramAdapter';
import { SqliteStore } from '../src/main/sqliteStore';
import {
  MemoryKind,
  MemoryLifecycleStatus,
  MemoryScope,
  MemorySourceKind,
} from '../src/shared/memory';

type RouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  body: Record<string, unknown>,
) => void | Promise<void>;

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function confirmPayload(overrides: Record<string, unknown>) {
  return {
    sessionId: 'session-live',
    projectId: 'workspace-work',
    projectRoot: '/work',
    type: MemoryKind.Decision,
    title: 'Note',
    content: 'Body',
    sourceKind: MemorySourceKind.Explicit,
    scope: MemoryScope.Project,
    linkId: 'link-1',
    ...overrides,
  };
}

function seedLink(
  repository: MemoryRepository,
  id: string,
  memoryId: number,
  extra: Record<string, unknown> = {},
) {
  repository.createLink({
    id,
    memoryId,
    projectId: 'workspace-work',
    scope: MemoryScope.Project,
    sessionId: 'session-live',
    sourceKind: MemorySourceKind.Explicit,
    title: id,
    content: `content-${id}`,
    kind: MemoryKind.Decision,
    metadata: { manual: true },
    ...extra,
  });
}

async function createHarness(handler: RouteHandler) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-outbox-contract-'));
  const store = await SqliteStore.create(tempDir);
  const db = store.getDatabase();
  const repository = new MemoryRepository(db);
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const body = req.method === 'POST' ? await readJsonBody(req) : {};
    await handler(req, res, url, body);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  let available = true;
  const adapter = new ZhiYuanEngramAdapter({
    start: async () => (available ? { url: `http://127.0.0.1:${port}`, token: 'tok' } : null),
  });
  const service = new ProjectMemoryService(
    repository,
    adapter,
    cwd => ({ id: `workspace-${path.basename(cwd)}`, displayName: cwd, root: cwd }),
    path.join(tempDir, 'personal'),
  );
  cleanups.push(async () => {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  return {
    db,
    repository,
    adapter,
    service,
    setAvailable: (next: boolean) => {
      available = next;
    },
  };
}

test('BUG-5: save-result 200 with secondary GET /observations/:id 404 recovers with 0 re-POST', async () => {
  let postObservations = 0;
  const { adapter } = await createHarness((req, res, url) => {
    if (req.method === 'GET' && url.pathname === '/observations/save-result') {
      return sendJson(res, 200, { id: 42, status: 'committed' });
    }
    if (req.method === 'GET' && url.pathname === '/observations/42') {
      return sendJson(res, 404, { error: 'deleted' });
    }
    if (req.method === 'POST' && url.pathname === '/observations') {
      postObservations += 1;
      return sendJson(res, 201, { id: 43 });
    }
    sendJson(res, 201, { id: 'session-1' });
  });

  const candidate = adapter.saveCandidate({
    sessionId: 'session-1',
    project: 'workspace-work',
    scope: MemoryScope.Project,
    type: MemoryKind.Decision,
    title: 'Recovered',
    content: 'Must not duplicate',
    operationId: 'op-bug5',
    recoverExistingResult: true,
  });

  await expect(adapter.confirmMemory(candidate, '/work')).resolves.toBe(42);
  expect(postObservations).toBe(0);
});

test('BUG-6: TCP reset triggers save-result recovery; HTTP 400 mentioning timeout throws', async () => {
  let saveResultChecks = 0;
  let mode: 'reset' | 'http400' = 'reset';
  const { adapter } = await createHarness((req, res, url) => {
    if (req.method === 'POST' && url.pathname === '/sessions') {
      return sendJson(res, 201, { id: 'session-bug6' });
    }
    if (req.method === 'POST' && url.pathname === '/observations') {
      if (mode === 'reset') {
        req.socket.destroy();
        return;
      }
      return sendJson(res, 400, { error: 'timeout must be positive' });
    }
    if (req.method === 'GET' && url.pathname === '/observations/save-result') {
      saveResultChecks += 1;
      return sendJson(res, 200, { id: 77, session_id: 'session-bug6', status: 'committed' });
    }
    sendJson(res, 404, {});
  });

  const base = {
    sessionId: 'session-bug6',
    project: 'workspace-work',
    scope: MemoryScope.Project,
    type: MemoryKind.Decision,
    title: 'Write',
    content: 'Body',
  };
  await expect(
    adapter.confirmMemory(adapter.saveCandidate({ ...base, operationId: 'op-reset' }), '/work'),
  ).resolves.toBe(77);
  expect(saveResultChecks).toBe(1);

  mode = 'http400';
  await expect(
    adapter.confirmMemory(adapter.saveCandidate({ ...base, operationId: 'op-400' }), '/work'),
  ).rejects.toBeInstanceOf(EngramRequestError);
  expect(saveResultChecks).toBe(1);
});

test('BUG-7: 404 on retry of DELETE /observations/:id succeeds idempotently in supersede', async () => {
  let deleted = false;
  let deleteAttempts = 0;
  const { repository, service } = await createHarness((req, res, url) => {
    if (req.method === 'POST' && url.pathname === '/sessions') {
      return sendJson(res, 201, { id: 'session-live' });
    }
    if (req.method === 'GET' && url.pathname === '/observations/save-result') {
      return deleted
        ? sendJson(res, 200, { id: 99, session_id: 'session-live', status: 'committed' })
        : sendJson(res, 404, {});
    }
    if (req.method === 'POST' && url.pathname === '/observations') {
      return sendJson(res, 201, { id: 99 });
    }
    if (req.method === 'DELETE' && url.pathname === '/observations/41') {
      deleteAttempts += 1;
      if (!deleted) {
        deleted = true;
        req.socket.destroy();
        return;
      }
      return sendJson(res, 404, { error: 'not found' });
    }
    sendJson(res, 404, {});
  });

  seedLink(repository, 'old-link', 41);
  const first = await service.saveProjectMemory({
    sessionId: 'session-live',
    workingDirectory: '/work',
    type: MemoryKind.Decision,
    title: 'New',
    content: 'Replacement',
    supersedesLinkId: 'old-link',
  });
  expect(first).toBeNull();
  expect(await service.retryPendingOutbox()).toBe(1);
  expect(deleteAttempts).toBe(2);
  expect(repository.getLink('old-link')?.status).toBe(MemoryLifecycleStatus.Superseded);
  expect(repository.listPending()).toHaveLength(0);
});

test('BUG-3: FinalizeSession retries on HTTP 503 and succeeds on next drain', async () => {
  let finalizeCalls = 0;
  const { db, repository, service } = await createHarness((req, res, url) => {
    if (req.method === 'POST' && url.pathname.endsWith('/finalize')) {
      finalizeCalls += 1;
      if (finalizeCalls === 1) return sendJson(res, 503, { error: 'unavailable' });
      return sendJson(res, 200, {
        session_id: 'session-bug3',
        state: 'finalized',
        summary_id: 501,
        already_finalized: false,
      });
    }
    sendJson(res, 404, {});
  });

  service.finalizeSessionsForDeletion(() => [
    { sessionId: 'session-bug3', workingDirectory: '/work', summary: 'final notes' },
  ]);

  expect(await service.drainOutbox()).toBe(0);
  expect(finalizeCalls).toBe(1);
  expect(repository.nextPendingAvailableAt()).not.toBeNull();

  expect(await service.retryPendingOutbox()).toBe(1);
  expect(finalizeCalls).toBe(2);
  expect(
    db
      .prepare(
        "SELECT status FROM memory_session_finalizations WHERE runtime_session_id = 'session-bug3'",
      )
      .get(),
  ).toEqual({ status: MemoryOutboxStatus.Completed });
});

test('BUG-4, BUG-01a/b, & BUG-06a: forget past 25-item backlog, archive guard, confirm dedup', async () => {
  let deleteCalls = 0;
  const { repository, service, setAvailable } = await createHarness((req, res, url) => {
    if (req.method === 'DELETE' && url.pathname === '/observations/88') {
      deleteCalls += 1;
      return sendJson(res, 200, {});
    }
    sendJson(res, 201, { id: 89 });
  });

  for (let i = 0; i < 25; i += 1) {
    repository.enqueue(
      MemoryOutboxOperation.Confirm,
      confirmPayload({ linkId: `backlog-${i}` }),
      `backlog-${i}`,
    );
  }
  seedLink(repository, 'target-link', 88);

  await expect(service.forgetMemory('target-link', false)).resolves.toBe(true);
  expect(deleteCalls).toBe(1);
  expect(() => service.archiveMemory('target-link')).toThrow('Only active memories');
  service.restoreMemory('target-link');
  expect(repository.getLink('target-link')?.status).toBe(MemoryLifecycleStatus.Deleted);

  setAvailable(false);
  const candId = service.proposePersonalMemory({
    sessionId: 'session-cand',
    workingDirectory: '/work',
    type: MemoryKind.Preference,
    title: 'Dedup confirm',
    content: 'Single outbox row',
  });
  await service.confirmPersonalCandidate(candId);
  await service.confirmPersonalCandidate(candId);
  await service.confirmPersonalCandidate(candId);
  repository.makePendingAvailable();
  expect(repository.listPending(50).filter(item => item.linkId === candId)).toHaveLength(1);
});

test('BUG-9a/b, BUG-10, & BUG-19: delayed writes after delete/archive/finalize never POST and poison pills fail', async () => {
  let postObservations = 0;
  let postSessions = 0;
  const { db, repository, adapter, service } = await createHarness((req, res, url) => {
    if (req.method === 'POST' && url.pathname === '/sessions') {
      postSessions += 1;
      return sendJson(res, 201, { id: 'session-deleted:resume:2' });
    }
    if (req.method === 'POST' && url.pathname === '/observations') {
      postObservations += 1;
      return sendJson(res, 201, { id: 900 + postObservations });
    }
    if (req.method === 'DELETE') return sendJson(res, 200, {});
    if (req.method === 'POST' && url.pathname.endsWith('/finalize')) {
      return sendJson(res, 200, {
        session_id: 'session-deleted',
        state: 'finalized',
        summary_id: 601,
        already_finalized: false,
      });
    }
    sendJson(res, 404, {});
  });

  seedLink(repository, 'link-hard', 42);
  repository.enqueue(
    MemoryOutboxOperation.Confirm,
    confirmPayload({ linkId: 'link-hard' }),
    'link-hard',
  );
  await expect(service.forgetMemory('link-hard', true)).resolves.toBe(true);
  await service.retryPendingOutbox();
  expect(repository.getLink('link-hard')).toBeNull();

  seedLink(repository, 'link-archived', 43);
  service.archiveMemory('link-archived');
  repository.enqueue(
    MemoryOutboxOperation.Confirm,
    confirmPayload({ linkId: 'link-archived' }),
    'link-archived',
  );
  repository.enqueue(
    MemoryOutboxOperation.Confirm,
    confirmPayload({ linkId: 'deleted-cand', candidateBacked: true }),
    'deleted-cand',
  );
  await service.drainOutbox();

  service.finalizeSessionsForDeletion(() => [
    { sessionId: 'session-deleted', workingDirectory: '/work', summary: 'closed' },
  ]);
  await service.drainOutbox();
  const lateId = repository.enqueue(
    MemoryOutboxOperation.SessionSummary,
    confirmPayload({
      sessionId: 'session-deleted',
      type: MemoryKind.SessionSummary,
      topicKey: 'session/session-deleted/checkpoint/late-1',
      sourceKind: MemorySourceKind.SessionSummary,
      scope: MemoryScope.Session,
      linkId: 'late-1',
    }),
    'late-1',
  );
  await processMemoryOutboxItem(repository, adapter, repository.listPending()[0]);
  expect(postObservations).toBe(0);
  expect(postSessions).toBe(0);
  expect(db.prepare('SELECT status FROM memory_outbox WHERE id = ?').get(lateId)).toEqual({
    status: MemoryOutboxStatus.Failed,
  });

  const poisonId = repository.enqueue(
    MemoryOutboxOperation.Supersede,
    confirmPayload({
      linkId: 'poison-link',
      supersedesLinkId: 'link-archived',
      supersededObservationId: 43,
    }),
    'poison-link',
  );
  await service.drainOutbox();
  expect(repository.listPending()).toHaveLength(0);
  expect(db.prepare('SELECT status FROM memory_outbox WHERE id = ?').get(poisonId)).toEqual({
    status: MemoryOutboxStatus.Failed,
  });
});

test('BUG-13 & BUG-14: shutdown blocks queued writes and scheduler catches nextAvailableAt errors', async () => {
  const firstEntered = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  let postCalls = 0;
  let writesAfterShutdown = 0;
  let shutdownStarted = false;

  const { service } = await createHarness(async (req, res, url) => {
    if (req.method === 'POST' && url.pathname === '/sessions') {
      return sendJson(res, 201, { id: 'session-shutdown' });
    }
    if (req.method === 'POST' && url.pathname === '/observations') {
      postCalls += 1;
      if (shutdownStarted) writesAfterShutdown += 1;
      if (postCalls === 1) {
        firstEntered.resolve();
        await releaseFirst.promise;
      }
      return sendJson(res, 201, { id: 100 + postCalls });
    }
    sendJson(res, 404, {});
  });

  const first = service.saveProjectMemory({
    sessionId: 'session-shutdown',
    workingDirectory: '/work',
    type: MemoryKind.Decision,
    title: 'First',
    content: 'In-flight',
  });
  await firstEntered.promise;
  const second = service.saveProjectMemory({
    sessionId: 'session-shutdown',
    workingDirectory: '/work',
    type: MemoryKind.Decision,
    title: 'Second',
    content: 'Queued',
  });
  shutdownStarted = true;
  const shuttingDown = service.shutdown();
  releaseFirst.resolve();
  await Promise.all([first, second, shuttingDown]);
  expect(writesAfterShutdown).toBe(0);
  expect(postCalls).toBe(1);

  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => rejections.push(reason);
  process.on('unhandledRejection', onRejection);
  const errors: unknown[] = [];
  try {
    const scheduler = new MemoryOutboxScheduler({
      drain: async () => {},
      nextAvailableAt: () => {
        throw new Error('database closed');
      },
      onError: error => errors.push(error),
    });
    scheduler.start();
    await new Promise(resolve => setTimeout(resolve, 25));
    await scheduler.stop();
  } finally {
    process.off('unhandledRejection', onRejection);
  }
  expect(errors).toHaveLength(1);
  expect(rejections).toHaveLength(0);
});

test('BUG-17 & BUG-18: recall keeps newer updated_at; dedup collapses same-turn delta and evicts deleted keys', async () => {
  const { repository, adapter } = await createHarness((req, res, url) => {
    if (req.method === 'GET' && url.pathname === '/search') {
      return sendJson(res, 200, [
        {
          id: 10,
          sync_id: 'sync-10',
          session_id: 'session-live',
          type: MemoryKind.Decision,
          title: 'Storage',
          content: 'NEW v2',
          project: 'workspace-work',
          scope: MemoryScope.Project,
          revision_count: 2,
          duplicate_count: 0,
          created_at: '2026-12-01T00:00:00.000Z',
          updated_at: '2026-12-02T00:00:00.000Z',
        },
        {
          id: 10,
          sync_id: 'sync-10',
          session_id: 'session-live',
          type: MemoryKind.Decision,
          title: 'Storage',
          content: 'STALE v1',
          project: 'workspace-work',
          scope: MemoryScope.Project,
          revision_count: 1,
          duplicate_count: 0,
          created_at: '2026-12-01T00:00:00.000Z',
          updated_at: '2026-12-01T00:00:00.000Z',
        },
      ]);
    }
    sendJson(res, 200, []);
  });

  seedLink(repository, 'link-rev', 10, { title: 'Storage', content: 'NEW v2' });
  const recalled = await recallMemoryScope(repository, adapter, {
    query: 'Storage',
    projectId: 'workspace-work',
    scope: MemoryScope.Project,
  });
  expect(recalled).toHaveLength(1);
  expect(recalled[0]?.content).toBe('NEW v2');

  const dedup = new MemoryInjectionDedup();
  const delta = dedup.takeDelta(
    'session-1',
    'Workspace:\n- [memory:10] Storage: v1\n- [memory:10] Storage: v2',
  );
  expect(delta).toContain('Storage: v2');
  expect(delta).not.toContain('Storage: v1');

  dedup.update('session-2', 'Workspace:\n- [memory:10] Storage: v2\n- [memory:11] Cache: on');
  const afterDelete = dedup.update('session-2', 'Workspace:\n- [memory:11] Cache: on');
  expect(afterDelete).toContain('[memory:11]');
  expect(afterDelete).not.toContain('[memory:10]');
});
