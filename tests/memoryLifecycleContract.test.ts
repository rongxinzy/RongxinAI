import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

import {
  MemoryKind,
  MemoryLifecycleStatus,
  MemoryScope,
  MemorySensitivity,
  MemorySourceKind,
  PERSONAL_MEMORY_PROJECT_ID,
} from '../src/shared/memory';
import { createCoworkSessionDeletion } from '../src/main/coworkSessionDeletion';
import { CoworkStore } from '../src/main/coworkStore';
import { IMStore } from '../src/main/im/imStore';
import { MemoryOutboxOperation, MemoryOutboxStatus } from '../src/main/memory/constants';
import { processMemoryOutboxItem } from '../src/main/memory/memoryOutboxProcessor';
import { resolveProjectIdentity } from '../src/main/memory/projectIdentity';
import { ProjectMemoryService } from '../src/main/memory/projectMemoryService';
import {
  MemoryRepository,
  type MemoryLinkInput,
  type PersonalMemoryCandidateInput,
} from '../src/main/memory/repository';
import { getSessionFinalization } from '../src/main/memory/sessionLifecycleRepository';
import { SqliteStore } from '../src/main/sqliteStore';
import { WorkbenchTaskService } from '../src/main/workbenchTask/taskService';

const { Active, Deleted, Expired, Superseded } = MemoryLifecycleStatus;
const { Confirm, FinalizeSession, SessionSummary, Supersede } = MemoryOutboxOperation;
const { Completed, Pending } = MemoryOutboxStatus;

const openStores: Array<{ store: SqliteStore; dir: string }> = [];

afterEach(() => {
  vi.useRealTimers();
  while (openStores.length > 0) {
    const entry = openStores.pop()!;
    entry.store.close();
    fs.rmSync(entry.dir, { recursive: true, force: true });
  }
});

async function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiyuan-mem-life-'));
  const store = await SqliteStore.create(dir);
  openStores.push({ store, dir });
  const db = store.getDatabase();
  const repository = new MemoryRepository(db);
  const adapter = {
    saveCandidate: vi.fn((input: Record<string, unknown>) => ({ id: 'cand', ...input })),
    confirmMemory: vi.fn(async () => 101),
    supersede: vi.fn(async () => 202),
    forget: vi.fn(async () => true),
    finalizeSession: vi.fn(async ({ sessionId }: { sessionId: string }) => ({
      sessionId,
      state: 'finalized',
      summaryId: 303,
      alreadyFinalized: false,
    })),
  };
  const service = new ProjectMemoryService(
    repository,
    adapter as never,
    resolveProjectIdentity,
    path.join(dir, 'personal'),
  );
  const workspaceDir = path.join(dir, 'workspace');
  const project = resolveProjectIdentity(workspaceDir);
  const linkInput = (o: Partial<MemoryLinkInput> & { id: string; memoryId: number }) => ({
    projectId: project.id,
    scope: MemoryScope.Project,
    sessionId: 'sess-1',
    sourceKind: MemorySourceKind.Explicit,
    title: o.id,
    content: o.id,
    kind: MemoryKind.Decision,
    metadata: { manual: true },
    ...o,
  });
  const seedLink = (o: Partial<MemoryLinkInput> & { id: string; memoryId: number }) =>
    repository.createLink(linkInput(o));
  const seedCandidate = (o: Partial<PersonalMemoryCandidateInput> & { id: string }) =>
    repository.createPersonalCandidate({
      sessionId: 'sess-1',
      sourceKind: MemorySourceKind.ModelProposal,
      title: o.id,
      content: o.id,
      kind: MemoryKind.Preference,
      ...o,
    });
  const confirmPayload = (linkId: string, overrides: Record<string, unknown> = {}) => ({
    sessionId: 'sess-1',
    projectId: project.id,
    projectRoot: project.root,
    type: MemoryKind.Decision,
    title: linkId,
    content: linkId,
    sourceKind: MemorySourceKind.Explicit,
    scope: MemoryScope.Project,
    linkId,
    ...overrides,
  });
  const queueClose = (sessionId: string, summary: string, projectId = project.id) =>
    repository.lifecycle.queueSessionFinalizations(() => [{ sessionId, projectId, summary }]);
  const saveCp = (id: string, sessionId: string, summary: string, expiresAt: string) =>
    repository.saveSessionCheckpoint({
      id,
      sessionId,
      projectId: project.id,
      projectRoot: project.root,
      summary,
      expiresAt,
    });
  const seedSessionLink = (
    id: string,
    memoryId: number,
    sessionId: string,
    extra: Partial<MemoryLinkInput> = {},
  ) =>
    seedLink({
      id,
      memoryId,
      scope: MemoryScope.Session,
      sessionId,
      sourceKind: MemorySourceKind.SessionSummary,
      kind: MemoryKind.SessionSummary,
      ...extra,
    });
  return {
    db,
    repository,
    adapter,
    service,
    workspaceDir,
    project,
    linkInput,
    seedLink,
    seedSessionLink,
    seedCandidate,
    confirmPayload,
    queueClose,
    saveCp,
  };
}

test('BUG-01a/b: archiveMemory and restoreMemory never resurrect deleted or superseded links', async () => {
  const { repository, service, seedLink } = await createFixture();
  const archiveError = /Only active memories|Invalid memory lifecycle transition/;
  seedLink({ id: 'soft-del', memoryId: 10 });
  await service.forgetMemory('soft-del', false);
  expect(() => service.archiveMemory('soft-del')).toThrow(archiveError);
  expect(() => repository.setLinkStatus('soft-del', MemoryLifecycleStatus.Archived)).toThrow(
    'Invalid memory lifecycle transition',
  );
  service.restoreMemory('soft-del');
  expect(repository.getLink('soft-del')?.status).toBe(Deleted);

  seedLink({ id: 'v1', memoryId: 11 });
  seedLink({ id: 'v2', memoryId: 12 });
  repository.setLinkStatus('v1', Superseded, 'v2');
  expect(() => service.archiveMemory('v1')).toThrow(archiveError);
  expect(() => repository.setLinkStatus('v1', MemoryLifecycleStatus.Archived)).toThrow(
    'Invalid memory lifecycle transition',
  );
  service.restoreMemory('v1');
  expect(repository.getLink('v1')).toMatchObject({ status: Superseded, supersededBy: 'v2' });
});

test('BUG-02 & BUG-03: rejected candidates and hard-deleted links never resurrect on confirmation', async () => {
  const { repository, service, linkInput, seedLink, seedCandidate, confirmPayload } =
    await createFixture();
  const candId = seedCandidate({
    id: 'legacy-cand',
    sourceKind: MemorySourceKind.LegacyFileImport,
  });
  const candOutbox = repository.enqueue(Confirm, confirmPayload(candId), candId);
  await service.forgetMemory(candId, true);
  expect(repository.hasImportRejection(candId)).toBe(true);
  repository.confirmOutboxDelivery({
    outboxId: candOutbox,
    link: linkInput({
      id: candId,
      memoryId: 303,
      projectId: PERSONAL_MEMORY_PROJECT_ID,
      scope: MemoryScope.Personal,
      sessionId: 'personal:sess-1',
      sourceKind: MemorySourceKind.LegacyFileImport,
      kind: MemoryKind.Preference,
    }),
    candidateBacked: true,
    superseded: null,
  });
  expect(repository.getLink(candId)).toBeNull();

  seedLink({ id: 'link-hard-del', memoryId: 400 });
  const pendingConfirm = repository.enqueue(
    Confirm,
    confirmPayload('link-hard-del'),
    'link-hard-del',
  );
  await service.forgetMemory('link-hard-del', true);
  expect(repository.findPendingByLinkId('link-hard-del', Confirm)).toBeNull();
  repository.confirmOutboxDelivery({
    outboxId: pendingConfirm,
    link: linkInput({ id: 'link-hard-del', memoryId: 404 }),
    superseded: null,
  });
  expect(repository.getLink('link-hard-del')).toBeNull();
});

test('BUG-04a/b/c: finalization isolates lifecycles, avoids completed reuse, and preserves active leases', async () => {
  const { db, repository, adapter, project, queueClose } = await createFixture();
  const bind = (localSessionId: string, runtimeSessionId: string) =>
    repository.lifecycle.saveRuntimeSessionId({
      localSessionId,
      runtimeSessionId,
      projectId: project.id,
      projectRoot: project.root,
    });

  bind('sess-reuse', 'rt-lifecycle-1');
  queueClose('sess-reuse', 'Lifecycle 1 summary');
  bind('sess-reuse', 'rt-lifecycle-2');
  await processMemoryOutboxItem(repository, adapter as never, repository.listPending()[0]);
  expect(adapter.finalizeSession).toHaveBeenCalledWith({
    sessionId: 'rt-lifecycle-1',
    project: project.id,
    summary: 'Lifecycle 1 summary',
  });
  expect(getSessionFinalization(db, 'rt-lifecycle-1')?.status).toBe(Completed);
  expect(getSessionFinalization(db, 'rt-lifecycle-2')).toBeNull();
  expect(repository.lifecycle.hasCompletedSessionFinalization('sess-reuse')).toBe(true);

  bind('sess-b', 'rt-1');
  queueClose('sess-b', 'close 1');
  await processMemoryOutboxItem(repository, adapter as never, repository.listPending()[0]);
  const writeId = repository.enqueue(Confirm, { sessionId: 'sess-b', linkId: 'w-1' }, 'w-1');
  queueClose('sess-b', 'close 2a');
  queueClose('sess-b', 'close 2b');
  const pendingFins = repository.listPending().filter(item => item.operation === FinalizeSession);
  expect(pendingFins).toHaveLength(1);
  repository.markCompleted(writeId);
  bind('sess-b', 'rt-2');
  await processMemoryOutboxItem(repository, adapter as never, pendingFins[0]);
  const finARow = db
    .prepare("SELECT status FROM memory_outbox WHERE link_id = 'finalize:rt-2'")
    .get() as { status: string };
  expect(finARow.status).toBe(Completed);

  bind('sess-c', 'rt-c');
  queueClose('sess-c', 'initial summary');
  const pendingC = repository.listPending().find(item => item.linkId === 'finalize:rt-c')!;
  const claim1 = repository.claimOutbox(pendingC.id);
  expect(claim1.item).not.toBeNull();
  queueClose('sess-c', 'refreshed summary');
  expect(repository.claimOutbox(pendingC.id).item).toBeNull();
  repository.lifecycle.failSessionFinalization(pendingC.id, 'permanent', claim1.item!.availableAt);
  queueClose('sess-c', 'retry summary', 'project-updated');
  expect(getSessionFinalization(db, 'rt-c')).toMatchObject({
    projectId: 'project-updated',
    summary: 'retry summary',
    status: Pending,
  });
});

test('BUG-05a/b & BUG-06b/c: self-supersession, TOCTOU supersession, candidate delivery, and edit sync', async () => {
  const {
    repository,
    adapter,
    service,
    project,
    workspaceDir,
    seedLink,
    seedCandidate,
    confirmPayload,
  } = await createFixture();
  seedLink({ id: 'self-A', memoryId: 50 });
  seedCandidate({
    id: 'self-A',
    projectId: project.id,
    projectRoot: project.root,
    scope: MemoryScope.Project,
    sourceKind: MemorySourceKind.Explicit,
    kind: MemoryKind.Decision,
    supersedesLinkId: 'self-A',
  });
  await expect(service.confirmMemoryCandidate('self-A')).rejects.toThrow(
    'A memory cannot supersede itself.',
  );
  expect(repository.getLink('self-A')).toMatchObject({ status: Active, supersededBy: null });

  seedLink({ id: 'target-toctou', memoryId: 51 });
  const toctouAdapter = {
    saveCandidate: vi.fn((input: Record<string, unknown>) => ({ id: 'c', ...input })),
    supersede: vi.fn(async () => {
      repository.setLinkStatus('target-toctou', Deleted);
      return 52;
    }),
  };
  repository.enqueue(
    Supersede,
    confirmPayload('replacement-toctou', {
      supersedesLinkId: 'target-toctou',
      supersededObservationId: 51,
    }),
    'replacement-toctou',
  );
  await processMemoryOutboxItem(repository, toctouAdapter as never, repository.listPending()[0]);
  expect(repository.getLink('replacement-toctou')).toBeNull();

  const candB = seedCandidate({ id: 'cand-06b', content: 'Keep delivery status' });
  await service.confirmPersonalCandidate(candB);
  expect(repository.getLink(candB)?.deliveryStatus).toBe(Completed);

  const candC = seedCandidate({ id: 'cand-06c', title: 'Old', content: 'OLD_CONTENT' });
  const outboxC = repository.enqueue(
    Confirm,
    confirmPayload(candC, {
      sessionId: 'personal:sess-1',
      projectId: PERSONAL_MEMORY_PROJECT_ID,
      type: MemoryKind.Preference,
      title: 'Old',
      content: 'OLD_CONTENT',
      sourceKind: MemorySourceKind.ModelProposal,
      scope: MemoryScope.Personal,
      candidateBacked: true,
    }),
    candC,
  );
  await service.updateManualMemory({
    id: candC,
    workingDirectory: workspaceDir,
    title: 'New',
    content: 'NEW_CORRECTED_CONTENT',
    kind: MemoryKind.Preference,
    sensitivity: MemorySensitivity.Normal,
  });
  await processMemoryOutboxItem(
    repository,
    adapter as never,
    repository.listPending().find(item => item.id === outboxC) ?? null,
  );
  expect(repository.getLink(candC)?.content).toBe('NEW_CORRECTED_CONTENT');
});

test('BUG-07a/b/c: atomic session deletion cleanup, late checkpoint refusal, and checkpoint hard-delete', async () => {
  const { db, repository, service, workspaceDir, seedLink, seedSessionLink, saveCp } =
    await createFixture();
  const coworkStore = new CoworkStore(db);
  const deleteSessions = createCoworkSessionDeletion({
    getCoworkStore: () => coworkStore,
    getProjectMemoryService: () => service,
    getIMStore: () => new IMStore(db),
    getWorkbenchTaskService: () => new WorkbenchTaskService(db),
    forgetSession: async () => {},
  });
  const futureIso = new Date(Date.now() + 86_400_000).toISOString();
  const session = coworkStore.createSession('Session A', workspaceDir);
  saveCp(`${session.id}:turn-1`, session.id, 'Turn 1 summary', futureIso);
  seedSessionLink(`${session.id}:link-1`, 71, session.id);
  seedLink({ id: 'project-memory-survives', memoryId: 72, sessionId: session.id });

  await deleteSessions({ ids: [session.id] });
  expect(repository.getLink(`${session.id}:link-1`)).toBeNull();
  expect(repository.getSessionCheckpoint(`${session.id}:turn-1`)).toBeNull();
  expect(repository.listPending().filter(item => item.operation === SessionSummary)).toEqual([]);
  expect(repository.getLink('project-memory-survives')?.status).toBe(Active);

  expect(() => saveCp(`${session.id}:late-turn`, session.id, 'Late', futureIso)).toThrow(
    'Cannot commit a session checkpoint for a finalized session.',
  );

  const activeSession = coworkStore.createSession('Session B', workspaceDir);
  const cpId = `${activeSession.id}:cp-1`;
  saveCp(cpId, activeSession.id, 'Active summary', futureIso);
  seedSessionLink(cpId, 73, activeSession.id);
  await service.forgetMemory(cpId, true);
  expect(
    service.getActiveSessionSummary({
      sessionId: activeSession.id,
      workingDirectory: workspaceDir,
    }),
  ).toBeNull();
});

test('BUG-08a/b & BUG-09a: shared observation forget, active lookup priority, and expiry on direct lookups', async () => {
  const { repository, adapter, service, workspaceDir, project, seedLink, seedSessionLink } =
    await createFixture();
  seedLink({ id: 'topic-v1', memoryId: 1301 });
  seedLink({ id: 'topic-v2', memoryId: 1301 });
  repository.setLinkStatus('topic-v1', Superseded, 'topic-v2');
  await service.forgetMemory('topic-v2', true);
  expect(adapter.forget).toHaveBeenCalledWith(1301, true, project.id);

  seedLink({ id: 'shared-v1', memoryId: 1401 });
  seedLink({ id: 'shared-v2', memoryId: 1401 });
  repository.setLinkStatus('shared-v1', Superseded, 'shared-v2');
  repository.setLinkStatus('shared-v1', Deleted);
  expect(
    service.getRecallableMemoryById({
      workingDirectory: workspaceDir,
      sessionId: 'sess-1',
      memoryId: 1401,
    })?.id,
  ).toBe('shared-v2');

  seedSessionLink('expired-sess', 1501, 'sess-1', {
    expiresAt: '2020-01-01T00:00:00.000Z',
    metadata: { format: 'agent-checkpoint' },
  });
  expect(
    service.getRecallableMemoryById({
      workingDirectory: workspaceDir,
      sessionId: 'sess-1',
      memoryId: 1501,
    }),
  ).toBeNull();
  expect(repository.getLink('expired-sess')?.status).toBe(Expired);
});

test('BUG-1, BUG-2a/b/c, & BUG-11: fenced leases prevent duplicate claims, stale overwrites, and finalize starvation', async () => {
  vi.useFakeTimers();
  vi.setSystemTime('2026-12-23T12:00:00.000Z');
  const { db, repository, queueClose, saveCp } = await createFixture();

  const outboxId = repository.enqueue(
    Confirm,
    { linkId: 'lease-1', sessionId: 'sess-1' },
    'lease-1',
  );
  const claim1 = repository.claimOutbox(outboxId);
  expect(claim1.item).not.toBeNull();
  repository.makePendingAvailable();
  expect(repository.claimOutbox(outboxId).item).toBeNull();

  vi.advanceTimersByTime(61_000);
  const claim2 = repository.claimOutbox(outboxId);
  expect(claim2.item).not.toBeNull();
  expect(repository.markRetry(outboxId, 1, 'stale worker 1', claim1.item!.availableAt)).toBe(false);
  expect(repository.claimOutbox(outboxId).item).toBeNull();

  saveCp('cp-fence', 'sess-cp', 'Fence test', '2027-01-01T00:00:00.000Z');
  const cpOutbox = repository.findPendingByLinkId('cp-fence', SessionSummary)!;
  const cpClaim = repository.claimOutbox(cpOutbox.id);
  expect(repository.markCompleted(cpOutbox.id, cpClaim.item!.availableAt)).toBe(true);
  expect(repository.markRetry(cpOutbox.id, 1, 'late 500')).toBe(false);
  expect(repository.getSessionCheckpoint('cp-fence')).toMatchObject({
    syncStatus: Completed,
    syncError: null,
  });

  queueClose('sess-fin', 'Final');
  const finOutbox = repository.findPendingByLinkId('finalize:sess-fin', FinalizeSession)!;
  const finClaim = repository.claimOutbox(finOutbox.id);
  expect(
    repository.lifecycle.completeSessionFinalization(finOutbox.id, finClaim.item!.availableAt),
  ).toBe(true);
  expect(repository.lifecycle.failSessionFinalization(finOutbox.id, 'late 500')).toBe(false);
  expect(getSessionFinalization(db, 'sess-fin')?.status).toBe(Completed);

  for (let i = 0; i < 20; i += 1) queueClose(`starve-${i}`, `s-${i}`);
  const blockingWriteId = repository.enqueue(
    SessionSummary,
    { sessionId: 'starve-0', linkId: 'block-0' },
    'block-0',
  );
  expect(repository.listPending(20)[0].id).toBe(blockingWriteId);
  const finStarve0 = repository.findPendingByLinkId('finalize:starve-0', FinalizeSession)!;
  const beforeDefer = new Date().toISOString();
  expect(repository.lifecycle.deferSessionFinalization(finStarve0.id, 'starve-0')).toBe(true);
  const afterDefer = db
    .prepare('SELECT available_at FROM memory_outbox WHERE id = ?')
    .get(finStarve0.id) as { available_at: string };
  expect(afterDefer.available_at > beforeDefer).toBe(true);
});
