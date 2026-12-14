import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { createTestMagpie } from '../../../../tests/helpers/createTestMagpie';
import {
  CoworkExecutionMode,
  CoworkMessageType,
  CoworkSessionMode,
} from '../../../shared/cowork/constants';
import {
  createCoworkStoreHarness,
  insertSessionRow,
} from '../../coworkStore/coworkStore.testHarness';
import type { PiRuntimeAdapterHost } from './piRuntimeAdapterHost';
import { PiRuntimeAdapter } from './piRuntimeAdapter';
import { observePiUserAppend, preparePiMessageEdit } from './piSessionRollback';
import { truncatePiHistory, type PiRollbackInput } from './piSessionRollbackWorker';
import { openPersistentPiSessionManager, piSessionDirFor } from './piSessionStore';

const testApp = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { getAppPath: () => process.cwd(), getPath: () => testApp.userData },
}));
vi.mock('../coworkUtil', async importOriginal => ({
  ...(await importOriginal<typeof import('../coworkUtil')>()),
  applyApplicationRuntimeEnv: async () => {},
}));
vi.mock('../workerPool', () => ({
  BoundedWorkerPool: class {
    async run({ workerData }: { workerData: PiRollbackInput }) {
      return {
        prefix: new TextEncoder().encode(
          truncatePiHistory(
            await readFile(workerData.source, 'utf8'),
            workerData.targetId,
            workerData.users,
          ),
        ).buffer,
      };
    }
  },
}));

const user = (content: string) => ({ type: CoworkMessageType.User, content });
const native = (text: string) => ({
  role: 'user' as const,
  content: [{ type: 'text' as const, text }],
  timestamp: Date.now(),
});

test('replaces a pre-compaction user and its suffix using matching IDs, then reopens the committed history', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pi-rollback-test-'));
  const { db, store } = createCoworkStoreHarness();
  const id = 'editable';
  const controller = new AbortController();
  try {
    insertSessionRow(db, id);
    const manager = SessionManager.create(root, piSessionDirFor(root, id, null));
    const previous = store.messages.addMessage(id, user('retain this'));
    const before = manager.appendMessage(native(previous.content));
    const target = store.messages.addMessage(id, user('continue'));
    const sameText = store.messages.addMessage(id, user('continue'));
    const oldEntry = manager.appendMessage(native('continue with model-only attachment text'));
    const newer = manager.appendMessage(native('continue'));
    store.messages.bindPiUserEntry(id, target.id, oldEntry);
    store.messages.bindPiUserEntry(id, sameText.id, newer);
    manager.appendCompaction('summary includes the abandoned turn', newer, 1500);
    expect(manager.buildContextEntries().some(entry => entry.id === oldEntry)).toBe(false);

    const host = {
      getStore: () => store,
      getPiSessionStoreRoot: () => root,
      activeSessions: new Map(),
      isSessionRunning: () => false,
      queue: { hasPendingFollowUp: () => false, hasQueuedControlActions: () => false },
      waitForPriorArtifactCapture: () => undefined,
      waitForNativeSessionStop: () => undefined,
      // Keep both directories for inspection in this test.
      invalidatePiSessionDir: async () => {},
    } as unknown as PiRuntimeAdapterHost;
    const edit = await preparePiMessageEdit(host, id, target.id, controller.signal, {
      isLocal: () => true,
    });
    expect(store.getPiHistoryKey(id)).toBeNull();
    const staged = await openPersistentPiSessionManager(
      SessionManager,
      root,
      id,
      root,
      controller.signal,
      edit.historyKey,
    );
    const stagedManager = staged.manager as SessionManager;
    expect(stagedManager.getBranch().map(entry => entry.id)).toEqual([before]);
    const newEntry = stagedManager.appendMessage(native('edited'));
    db.exec(`CREATE TRIGGER fail_edit BEFORE INSERT ON cowork_messages
      WHEN NEW.content = 'edited' BEGIN SELECT RAISE(ABORT, 'edit write failed'); END`);
    expect(() => edit.commit(user('edited'), newEntry)).toThrow('edit write failed');
    expect(store.getPiHistoryKey(id)).toBeNull();
    expect(store.getSession(id)?.messages.map(message => message.id)).toEqual([
      previous.id,
      target.id,
      sameText.id,
    ]);
    expect(SessionManager.open(manager.getSessionFile()!).getEntry(oldEntry)).toBeDefined();

    db.exec('DROP TRIGGER fail_edit');
    const receipt = edit.commit(user('edited'), newEntry);
    expect(receipt.removedMessageIds).toEqual(expect.arrayContaining([target.id, sameText.id]));
    expect(receipt.totalMessages).toBe(2);
    const committedKey = store.getPiHistoryKey(id);
    expect(committedKey).toBe(edit.historyKey);
    expect(store.messages.getMessage(id, receipt.message.id)?.metadata?.piEntryId).toBe(newEntry);
    const reopened = await openPersistentPiSessionManager(
      SessionManager,
      root,
      id,
      root,
      controller.signal,
      committedKey,
    );
    expect((reopened.manager as SessionManager).getBranch().map(entry => entry.id)).toEqual([
      before,
      newEntry,
    ]);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects unbound duplicate or divergent legacy rows and finds a uniquely matched first turn', () => {
  const header = '{"type":"session"}';
  const entry = (id: string, parentId: string | null, text: string) =>
    JSON.stringify({ type: 'message', id, parentId, message: native(text) });
  const target = { id: 'local-first', content: 'hello', piEntryId: null };
  const second = { id: 'local-second', content: 'other', piEntryId: null };
  expect(
    truncatePiHistory([header, entry('first', null, 'hello')].join('\n'), target.id, [target]),
  ).toBe(`${header}\n`);
  expect(() =>
    truncatePiHistory(
      [header, entry('first', null, 'hello'), entry('second', 'first', 'hello')].join('\n'),
      target.id,
      [target, { ...second, content: 'hello' }],
    ),
  ).toThrow('uniquely match');
  expect(() =>
    truncatePiHistory(
      [header, entry('first', null, 'hello'), entry('second', 'first', 'different')].join('\n'),
      target.id,
      [target, second],
    ),
  ).toThrow('uniquely match');
});

test('captures a native user entry after persistence and leaves non-user entries alone', () => {
  const manager = SessionManager.inMemory();
  const observed = vi.fn((message: object, id: string) => {
    expect(manager.getEntry(id)).toMatchObject({ message });
  });
  expect(observePiUserAppend(manager, observed)).toBe(true);
  const message = native('first');
  const id = manager.appendMessage(message);
  manager.appendCompaction('summary', id, 100);
  expect(observed).toHaveBeenCalledExactlyOnceWith(message, id);
});

test('a rejected commit at the native append prevents the model request', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'pi-rollback-native-'));
  const runtime = await ModelRuntime.create({
    authPath: path.join(cwd, 'auth.json'),
    modelsPath: null,
    allowModelNetwork: false,
  });
  try {
    const model = {
      id: 'edit-test',
      name: 'Edit test',
      provider: 'edit-test',
      api: 'openai-completions' as const,
      baseUrl: 'http://unused.invalid/v1',
      reasoning: false,
      input: ['text' as const],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 65_536,
      maxTokens: 1_024,
    };
    runtime.registerProvider(model.provider, {
      api: model.api,
      baseUrl: model.baseUrl,
      models: [model],
    });
    await runtime.setRuntimeApiKey(model.provider, 'offline-test');
    const settingsManager = SettingsManager.inMemory();
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      settingsManager,
      noContextFiles: true,
      noSkills: true,
      noExtensions: true,
      noPromptTemplates: true,
      noThemes: true,
    });
    await resourceLoader.reload();
    const manager = SessionManager.inMemory(cwd);
    const { session } = await createAgentSession({
      cwd,
      model,
      modelRuntime: runtime,
      resourceLoader,
      settingsManager,
      sessionManager: manager,
      tools: [],
    });
    try {
      const request = vi.fn(() => {
        throw new Error('The provider was called');
      });
      session.agent.streamFunction = request;
      observePiUserAppend(manager, () => {
        void session.abort().catch(() => {});
        throw new Error('Rejected replacement');
      });
      await session.prompt('Edited message').catch(() => {});
      expect(request).not.toHaveBeenCalled();
      expect(
        manager
          .getBranch()
          .some(entry => entry.type === 'message' && entry.message.role === 'user'),
      ).toBe(true);
    } finally {
      session.dispose();
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('the resumed model request uses the edited history both immediately and after restarting the adapter', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pi-edit-adapter-'));
  testApp.userData = root;
  const requests: string[] = [];
  const upstream = createServer(async (request, response) => {
    requests.push(Buffer.concat(await Array.fromAsync(request)).toString('utf8'));
    const chunk = (delta: unknown, finishReason: string | null) =>
      `data: ${JSON.stringify({ id: 'edit-test', object: 'chat.completion.chunk', model: 'edit-fixture', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      chunk({ role: 'assistant', content: `Fixture reply ${requests.length}.` }, null) +
        chunk({}, 'stop') +
        'data: [DONE]\n\n',
    );
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const { modelService } = createTestMagpie({
    gatewayUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
    defaultModelId: 'edit-fixture',
  });
  const { db, store } = createCoworkStoreHarness();
  const makeAdapter = () =>
    new PiRuntimeAdapter({ modelService, coworkStore: store, piSessionStoreRoot: root }).on(
      'error',
      () => {},
    );
  let adapter = makeAdapter();
  try {
    const session = store.createSession(
      'Fixture title',
      root,
      '',
      CoworkExecutionMode.Local,
      [],
      'main',
      '',
      CoworkSessionMode.Chat,
    );
    const options = { workspaceRoot: root, sessionMode: CoworkSessionMode.Chat };
    await adapter.startSession(session.id, 'Keep this user prompt.', options);
    await adapter.continueSession(session.id, 'Remove this user prompt.', options);
    const target = store
      .getSession(session.id)
      ?.messages.find(row => row.content === 'Remove this user prompt.');
    expect(target?.metadata?.piEntryId).toEqual(expect.any(String));
    const finished = Promise.withResolvers<void>();
    const receipt = await adapter.replaceSessionMessage(
      session.id,
      target!.id,
      'Replacement user prompt.',
      {
        ...options,
        onSettled: result => {
          if (result.ok) finished.resolve();
          else finished.reject(new Error(result.error));
        },
      },
      { isLocal: () => true },
    );
    await finished.promise;
    expect(receipt.removedMessageIds).toContain(target!.id);
    expect(requests[2]).toContain('Keep this user prompt.');
    expect(requests[2]).toContain('Replacement user prompt.');
    expect(requests[2]).not.toContain('Remove this user prompt.');
    expect(requests[2]).not.toContain('Fixture reply 2.');
    await adapter.shutdown().drained;
    adapter = makeAdapter();
    await adapter.continueSession(session.id, 'After reopening.', options);
    expect(requests[3]).toContain('Replacement user prompt.');
    expect(requests[3]).toContain('After reopening.');
    expect(requests[3]).not.toContain('Remove this user prompt.');
    expect(requests[3]).not.toContain('Fixture reply 2.');
    expect(store.getSession(session.id)?.title).toBe('Fixture title');
  } finally {
    await adapter.shutdown().drained;
    db.close();
    await new Promise<void>(resolve => {
      upstream.close(() => resolve());
      upstream.closeAllConnections();
    });
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
