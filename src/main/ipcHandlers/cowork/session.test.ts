import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { expect, test, vi } from 'vitest';
import { recoverPendingCoworkStartImages } from '../../coworkImageAttachments';
import { CoworkStore } from '../../coworkStore';
import { createCoworkStoreHarness } from '../../coworkStore/coworkStore.testHarness';
import { handleIpcContract } from '../../ipc/handleIpcContract';
import { lifecycleRuntime } from '../../appBootstrap/lifecycleRuntimeState';
import { classifyCoworkError } from '../../../common/coworkError';
import { PiRuntimeAdapter } from '../../libs/agentEngine/piRuntimeAdapter';
import * as sessionExperts from '../../appBootstrap/sessionExperts';
import {
  CoworkSessionExpertSource,
  type CoworkSessionExpertInput,
} from '../../../shared/cowork/sessionExperts';
import { registerCoworkQueueIpc, type CoworkQueueIpcDeps } from './queue';
import { registerCoworkSessionIpc, type CoworkSessionIpcDeps } from './session';
import { startCoworkSession } from './sessionStart';
import { initializeWorkbenchTaskSchema } from '../../workbenchTask/schema';
import { WorkbenchTaskService } from '../../workbenchTask/taskService';
import { WorkbenchExecutionStatus } from '../../../shared/workbenchTask';
import { CoworkSubmissionErrorCode } from '../../../shared/cowork/constants';

vi.mock('../../ipc/handleIpcContract', () => ({ handleIpcContract: vi.fn() }));

test('rejects a stale frontend submission during native compaction without mutating or failing the run', async () => {
  const runtime = {
    isSessionReservedForDelivery: () => false,
    isSessionCompacting: () => true,
    continueSession: vi.fn(),
    recovery: { reportRejectedSubmission: vi.fn() },
  };
  const getCoworkStore = vi.fn();
  registerCoworkSessionIpc({
    getPiRuntimeAdapter: () => runtime,
    getCoworkStore,
  } as unknown as CoworkSessionIpcDeps);
  const handlers = vi.mocked(handleIpcContract).mock.lastCall?.[1];
  await expect(
    handlers!.continueSession({} as never, { sessionId: 'work', prompt: 'Retry' }),
  ).resolves.toEqual({ success: false, code: CoworkSubmissionErrorCode.Compacting });
  expect(getCoworkStore).not.toHaveBeenCalled();
  expect(runtime.continueSession).not.toHaveBeenCalled();
  expect(runtime.recovery.reportRejectedSubmission).not.toHaveBeenCalled();

  registerCoworkQueueIpc({ getPiRuntimeAdapter: () => runtime } as unknown as CoworkQueueIpcDeps);
  const queueHandlers = vi.mocked(handleIpcContract).mock.lastCall?.[1];
  await expect(
    queueHandlers!.enqueuePendingMessage({} as never, { sessionId: 'work', text: 'Retry' }),
  ).resolves.toMatchObject({ success: false, error: expect.any(String) });
});
vi.mock('../../appBootstrap/sessionExperts', async importOriginal => ({
  ...(await importOriginal<typeof import('../../appBootstrap/sessionExperts')>()),
  resolveCoworkPromptLanguage: () => 'en',
}));
vi.mock('../../workbenchTask/artifactWorkerPool', () => ({
  decodeCoworkImageAsync: async (data: string) => ({
    bytes: Uint8Array.from(Buffer.from(data, 'base64')).buffer,
    hash: 'a'.repeat(32),
  }),
}));

test('forwards a permission response from session IPC to the current Pi adapter', async () => {
  const respondToPermission = vi.fn();
  registerCoworkSessionIpc({
    getPiRuntimeAdapter: () => ({ respondToPermission }),
  } as unknown as CoworkSessionIpcDeps);
  const handlers = vi.mocked(handleIpcContract).mock.lastCall?.[1];
  const result = { behavior: 'deny', message: 'Permission denied' };

  await expect(
    handlers!.respondToPermission({} as never, { requestId: 'request-1', result }),
  ).resolves.toEqual({ success: true });
  expect(respondToPermission).toHaveBeenCalledWith('request-1', result);
});

test('rejects foreground input reserved for scheduled delivery without publishing a run error', async () => {
  const runtime = {
    isSessionReservedForDelivery: vi.fn(() => true),
    continueSession: vi.fn(),
    emit: vi.fn(),
  };
  const getCoworkStore = vi.fn();
  registerCoworkSessionIpc({
    getPiRuntimeAdapter: () => runtime,
    getCoworkStore,
  } as unknown as CoworkSessionIpcDeps);
  const handlers = vi.mocked(handleIpcContract).mock.calls.at(-1)?.[1] as {
    continueSession: (event: unknown, input: { sessionId: string; prompt: string }) => unknown;
  };

  await expect(
    handlers.continueSession({}, { sessionId: 'scheduled', prompt: 'Foreground request' }),
  ).resolves.toMatchObject({ success: false, error: expect.any(String) });
  expect(runtime.isSessionReservedForDelivery).toHaveBeenCalledWith('scheduled');
  expect(getCoworkStore).not.toHaveBeenCalled();
  expect(runtime.continueSession).not.toHaveBeenCalled();
  expect(runtime.emit).not.toHaveBeenCalled();
});

test('Work continuation reports a new dispatch failure after an earlier terminal error', async () => {
  const { db, store } = createCoworkStoreHarness();
  const error = new Error('No enabled provider found for model: qwen-local');
  const runtime = new PiRuntimeAdapter({ coworkStore: store });
  const publish = vi.fn();
  runtime.on('error', publish);
  vi.spyOn(runtime, 'continueSession').mockRejectedValue(error);
  try {
    const { id } = store.createSession('Retry a Work session', process.cwd());
    store.recordTerminalError(id, classifyCoworkError('Request timed out'), vi.fn());
    registerCoworkSessionIpc({
      getPiRuntimeAdapter: () => runtime,
      getCoworkStore: () => store,
    } as unknown as CoworkSessionIpcDeps);
    const handlers = vi.mocked(handleIpcContract).mock.lastCall?.[1];
    await expect(
      handlers!.continueSession({} as never, { sessionId: id, prompt: 'Retry.' }),
    ).resolves.toMatchObject({ success: true });
    await vi.waitFor(() =>
      expect(publish).toHaveBeenCalledExactlyOnceWith(id, classifyCoworkError(error.message)),
    );
    expect(store.messages.getSessionMessages(id).map(message => message.metadata?.error)).toEqual([
      'Request timed out',
      error.message,
    ]);
  } finally {
    db.close();
  }
});

test('Work continuation appends new session skills and skips writes for unchanged selections', async () => {
  const { db, store } = createCoworkStoreHarness();
  const runtime = new PiRuntimeAdapter({ coworkStore: store });
  const dispatch = vi.spyOn(runtime, 'continueSession').mockResolvedValue(undefined);
  try {
    const { id } = store.createSession('Work skills', process.cwd(), '', 'local', ['pptx']);
    db.exec(`
      CREATE TABLE skill_writes (session_id TEXT);
      CREATE TRIGGER record_skill_write AFTER UPDATE OF active_skill_ids ON cowork_sessions
      BEGIN INSERT INTO skill_writes VALUES (NEW.id); END;
    `);
    registerCoworkSessionIpc({
      getPiRuntimeAdapter: () => runtime,
      getCoworkStore: () => store,
    } as unknown as CoworkSessionIpcDeps);
    const handlers = vi.mocked(handleIpcContract).mock.lastCall?.[1];
    for (const activeSkillIds of [undefined, [], ['docx', 'pptx'], ['docx']]) {
      await expect(
        handlers!.continueSession({} as never, {
          sessionId: id,
          prompt: 'Continue',
          activeSkillIds,
        }),
      ).resolves.toMatchObject({ success: true });
    }
    expect(db.prepare('SELECT session_id FROM skill_writes').all()).toEqual([{ session_id: id }]);
    expect(store.getSession(id)?.activeSkillIds).toEqual(['pptx', 'docx']);
    expect(dispatch).toHaveBeenLastCalledWith(
      id,
      'Continue',
      expect.objectContaining({
        skillIds: ['pptx', 'docx'],
        attachedSkillIds: ['docx'],
      }),
    );
  } finally {
    db.close();
  }
});

test('an expert switch rolls back if its composed prompt cannot be persisted', async () => {
  const { db, store } = createCoworkStoreHarness();
  const expert: CoworkSessionExpertInput = {
    expertId: 'old',
    packageId: 'old',
    expertName: 'Old',
    source: CoworkSessionExpertSource.Package,
    promptSnapshot: 'Previous expert instructions',
    skillIds: [],
    contentHash: 'old',
  };
  const resolveExpert = vi
    .spyOn(sessionExperts, 'resolveSessionExpertSnapshots')
    .mockResolvedValue([
      { ...expert, expertId: 'new', promptSnapshot: 'Replacement expert instructions' },
    ]);
  const dispatch = vi.fn(async () => {});
  try {
    const { id } = store.createSession(
      'Expert work',
      process.cwd(),
      expert.promptSnapshot,
      undefined,
      [],
      undefined,
      '',
      'work',
      undefined,
      undefined,
      [expert],
    );
    db.exec(`CREATE TEMP TRIGGER reject_prompt BEFORE UPDATE OF system_prompt ON cowork_sessions
      BEGIN SELECT RAISE(ABORT, 'prompt write rejected'); END`);
    registerCoworkSessionIpc({
      getCoworkStore: () => store,
      getPiRuntimeAdapter: () => ({
        continueSession: dispatch,
        isSessionReservedForDelivery: () => false,
        isSessionCompacting: () => false,
        isSessionRunning: () => false,
      }),
    } as unknown as CoworkSessionIpcDeps);
    const handlers = vi.mocked(handleIpcContract).mock.lastCall?.[1];
    const input = { sessionId: id, prompt: 'Proceed', expertIds: ['new'] };
    await expect(handlers!.continueSession({} as never, input)).resolves.toMatchObject({
      success: false,
    });
    expect(store.getSession(id)).toMatchObject({
      systemPrompt: expert.promptSnapshot,
      experts: [{ expertId: 'old' }],
    });
    expect(dispatch).not.toHaveBeenCalled();
    db.exec('DROP TRIGGER reject_prompt');
    await expect(handlers!.continueSession({} as never, input)).resolves.toMatchObject({
      success: true,
    });
    expect(store.getSession(id)).toMatchObject({
      systemPrompt: expect.stringContaining('Replacement expert instructions'),
      experts: [{ expertId: 'new' }],
    });
    expect(dispatch).toHaveBeenCalledOnce();
  } finally {
    resolveExpert.mockRestore();
    db.close();
  }
});

test('rechecks scheduled delivery ownership after loading a changed expert', async () => {
  const pending = Promise.withResolvers<CoworkSessionExpertInput[]>();
  const resolveExpert = vi
    .spyOn(sessionExperts, 'resolveSessionExpertSnapshots')
    .mockReturnValue(pending.promise);
  const runtime = {
    isSessionReservedForDelivery: vi.fn(() => false),
    isSessionCompacting: () => false,
    continueSession: vi.fn(),
    emit: vi.fn(),
  };
  const localStore = {
    getSession: vi.fn(() => ({ experts: [] })),
    updateSessionPrompt: vi.fn(),
  };
  registerCoworkSessionIpc({
    getPiRuntimeAdapter: () => runtime,
    getCoworkStore: () => localStore,
  } as unknown as CoworkSessionIpcDeps);
  const handlers = vi.mocked(handleIpcContract).mock.lastCall?.[1];
  try {
    const continuation = handlers!.continueSession({} as never, {
      sessionId: 'work',
      prompt: 'Proceed',
      expertIds: ['new'],
    });
    expect(resolveExpert).toHaveBeenCalledWith(['new']);
    runtime.isSessionReservedForDelivery.mockReturnValue(true);
    pending.resolve([]);
    await expect(continuation).resolves.toMatchObject({ success: false });
    expect(localStore.updateSessionPrompt).not.toHaveBeenCalled();
    expect(runtime.continueSession).not.toHaveBeenCalled();
    expect(runtime.emit).not.toHaveBeenCalled();
  } finally {
    resolveExpert.mockRestore();
  }
});

test('quit closes Cowork continuation before it reads or changes the session', async () => {
  const getCoworkStore = vi.fn();
  const getPiRuntimeAdapter = vi.fn();
  registerCoworkSessionIpc({
    getPiRuntimeAdapter,
    getCoworkStore,
  } as unknown as CoworkSessionIpcDeps);
  const handlers = vi.mocked(handleIpcContract).mock.lastCall?.[1];
  lifecycleRuntime.isQuitting = true;
  try {
    await expect(
      handlers!.continueSession({} as never, { sessionId: 'active', prompt: 'Late turn' }),
    ).resolves.toEqual({ success: false, error: 'The application is shutting down.' });
    expect(getCoworkStore).not.toHaveBeenCalled();
    expect(getPiRuntimeAdapter).not.toHaveBeenCalled();
  } finally {
    lifecycleRuntime.isQuitting = false;
  }
});
