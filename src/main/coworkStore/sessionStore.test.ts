/**
 * Session CRUD and listing tests for CoworkStore.
 * Moved from src/main/coworkStore.test.ts (issue #1069); drives the public
 * CoworkStore facade so the split modules stay contract-compatible.
 */
import path from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getAppPath: () => '/mock' },
}));

import {
  COWORK_MESSAGE_PAGE_SIZE,
  CoworkExecutionMode,
  CoworkSessionMode,
  CoworkSessionSource,
  CoworkSessionStatus,
} from '../../shared/cowork/constants';
import { CoworkSessionExpertSource } from '../../shared/cowork/sessionExperts';
import { getDefaultConversationWorkspacePath } from '../defaultConversationWorkspace';
import {
  createCoworkStoreHarness,
  insertMessageRow,
  insertSessionRow,
  type CoworkStoreTestHarness,
} from './coworkStore.testHarness';

let harness: CoworkStoreTestHarness;

beforeEach(() => {
  harness = createCoworkStoreHarness();
});

test('sessions are grouped by workspace independently of their agent snapshot', () => {
  const { store } = harness;
  const first = store.createSession('first', '/tmp/workspace-a', '', 'local', [], 'agent-a');
  const second = store.createSession('second', '/tmp/workspace-a', '', 'local', [], 'agent-b');
  store.createSession('third', '/tmp/workspace-b', '', 'local', [], 'agent-a');

  expect(first.workspaceId).toBe(second.workspaceId);
  expect(first.agentId).not.toBe(second.agentId);
  expect(
    store
      .listSessions(10, 0, undefined, first.workspaceId)
      .sessions.map(session => session.id)
      .sort(),
  ).toEqual([first.id, second.id].sort());
});

test('round-trips sessions using only the product session identity', () => {
  const { store } = harness;
  const session = store.createSession('contract', '/tmp/contract', '', CoworkExecutionMode.Local);
  store.updateSession(session.id, { systemPrompt: 'updated prompt' });
  const restored = store.getSession(session.id);
  expect(restored).toMatchObject({
    id: session.id,
    systemPrompt: 'updated prompt',
    executionMode: CoworkExecutionMode.Local,
  });
  expect(restored).not.toHaveProperty('claudeSessionId');
  const columns = harness.db.prepare('PRAGMA table_info(cowork_sessions)').all() as Array<{
    name: string;
  }>;
  expect(columns.map(column => column.name)).not.toContain('claude_session_id');
});

test('recreating the same session at the same millisecond assigns new Pi history', () => {
  const { store } = harness;
  const now = vi.spyOn(Date, 'now').mockReturnValue(1720000000000);
  const id = 'scheduled-task:recreated';
  const create = () =>
    store.createSession('task', '/tmp/task', '', 'local', [], 'main', '', 'work', id);
  try {
    const first = create();
    const firstKey = store.getPiHistoryKey(id);
    expect(firstKey).toEqual(expect.any(String));
    expect(store.deleteSessions([id])).toBe(1);
    expect(create().createdAt).toBe(first.createdAt);
    expect(store.getPiHistoryKey(id)).toEqual(expect.any(String));
    expect(store.getPiHistoryKey(id)).not.toBe(firstKey);
  } finally {
    now.mockRestore();
  }
});

test('listSessions paginates independently by session source', () => {
  const { db, store } = harness;
  const workspace = store.workspaces.ensureWorkspace('/tmp/workspace-source');
  const scheduled = store.createSession(
    'scheduled',
    workspace.path,
    '',
    'local',
    [],
    'main',
    '',
    CoworkSessionMode.Work,
    undefined,
    workspace.id,
    [],
    CoworkSessionSource.Scheduled,
  );
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1, scheduled.id);
  for (let index = 0; index < 8; index += 1) {
    const manual = store.createSession(`manual-${index}`, workspace.path);
    db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(index + 2, manual.id);
  }

  const scheduledSources = [CoworkSessionSource.Scheduled];
  const regularSources = [CoworkSessionSource.Manual, CoworkSessionSource.Im];

  expect(
    store
      .listSessions(6, 0, undefined, workspace.id, CoworkSessionMode.Work, scheduledSources)
      .sessions.map(session => session.id),
  ).toEqual([scheduled.id]);
  const regularPage = store.listSessions(
    6,
    0,
    undefined,
    workspace.id,
    CoworkSessionMode.Work,
    regularSources,
  );
  expect(regularPage.sessions).toHaveLength(6);
  expect(regularPage.hasMore).toBe(true);
});

test('listSessions filters by mode without mixing work and chat history', () => {
  const { store } = harness;
  const work = store.createSession('work', '/tmp/workspace-a');
  const chat = store.createSession(
    'chat',
    '/tmp/workspace-a',
    '',
    'local',
    [],
    'main',
    '',
    CoworkSessionMode.Chat,
  );
  const otherChat = store.createSession(
    'other chat',
    '/tmp/workspace-b',
    '',
    'local',
    [],
    'main',
    '',
    CoworkSessionMode.Chat,
  );

  expect(
    store
      .listSessions(10, 0, undefined, undefined, CoworkSessionMode.Chat)
      .sessions.map(s => s.id)
      .sort(),
  ).toEqual([chat.id, otherChat.id].sort());
  expect(
    store
      .listSessions(10, 0, undefined, work.workspaceId, CoworkSessionMode.Work)
      .sessions.map(s => s.id),
  ).toEqual([work.id]);
});

test('listSessions and countSessions return both work and legacy chat sessions when mode is omitted', () => {
  const { store } = harness;
  const work = store.createSession('work', '/tmp/workspace-unified');
  const chat = store.createSession(
    'legacy chat',
    '/tmp/workspace-unified',
    '',
    'local',
    [],
    'main',
    '',
    CoworkSessionMode.Chat,
  );

  expect(work.workspaceId).toBe(chat.workspaceId);
  expect(
    store.listSessions(10, 0, undefined, work.workspaceId).sessions.map(session => session.id),
  ).toEqual(expect.arrayContaining([work.id, chat.id]));
});

test('legacy chat sessions with empty or null workspace_id appear under the default conversation workspace', () => {
  const { db, store } = harness;
  const defaultWorkspace = store.workspaces.ensureWorkspace(getDefaultConversationWorkspacePath());
  const projectWorkspace = store.workspaces.ensureWorkspace('/tmp/project-workspace');
  const workInDefault = store.createSession(
    'work in default',
    defaultWorkspace.path,
    '',
    'local',
    [],
    'main',
    '',
    CoworkSessionMode.Work,
    undefined,
    defaultWorkspace.id,
  );

  db.prepare(
    `INSERT INTO cowork_sessions
       (id, title, status, mode, pinned, pin_order, cwd, system_prompt, execution_mode, active_skill_ids, workspace_id, agent_id, created_at, updated_at)
     VALUES (?, ?, 'idle', 'chat', 0, NULL, '', '', 'local', '[]', NULL, 'main', 100, 100)`,
  ).run('legacy-chat-null-ws', 'Legacy Chat Null WS');
  db.prepare(
    `INSERT INTO cowork_sessions
       (id, title, status, mode, pinned, pin_order, cwd, system_prompt, execution_mode, active_skill_ids, workspace_id, agent_id, created_at, updated_at)
     VALUES (?, ?, 'idle', 'chat', 0, NULL, '', '', 'local', '[]', '', 'main', 200, 200)`,
  ).run('legacy-chat-empty-ws', 'Legacy Chat Empty WS');

  const defaultSessions = store.listSessions(10, 0, undefined, defaultWorkspace.id).sessions;
  expect(defaultSessions).toHaveLength(3);
  expect(defaultSessions.map(session => session.id)).toEqual(
    expect.arrayContaining([workInDefault.id, 'legacy-chat-null-ws', 'legacy-chat-empty-ws']),
  );
  for (const session of defaultSessions) {
    expect(session.workspaceId).toBe(defaultWorkspace.id);
  }

  expect(store.listSessions(10, 0, undefined, projectWorkspace.id).sessions).toEqual([]);

  const loadedNullWs = store.getSession('legacy-chat-null-ws');
  expect(loadedNullWs?.mode).toBe(CoworkSessionMode.Chat);
  expect(loadedNullWs?.workspaceId).toBe(defaultWorkspace.id);
});

test('session expert snapshots persist independently from workspace and agent state', () => {
  const { store } = harness;
  const snapshot = {
    expertId: 'expert-a',
    packageId: 'package-a',
    expertName: 'Expert A',
    source: CoworkSessionExpertSource.Package,
    promptSnapshot: 'Use the expert instructions for this session.',
    skillIds: ['skill-a'],
    capabilityPolicy: {},
    contentHash: 'hash-a',
  };
  const session = store.createSession(
    'expert session',
    '/tmp/workspace-a',
    snapshot.promptSnapshot,
    'local',
    [],
    'main',
    '',
    'work',
    undefined,
    undefined,
    [snapshot],
  );

  const loaded = store.getSession(session.id);
  expect(loaded?.experts).toEqual([
    expect.objectContaining({
      expertId: 'expert-a',
      packageId: 'package-a',
      promptSnapshot: snapshot.promptSnapshot,
      skillIds: ['skill-a'],
      contentHash: 'hash-a',
    }),
  ]);

  store.updateSessionPrompt(session.id, { expertSnapshots: [] });
  expect(store.getSession(session.id)?.experts).toEqual([]);
});

test('updateSession refreshes the session updated time by default', () => {
  const { db, store } = harness;
  const sid = 'sess-update-session-time';
  insertSessionRow(db, sid);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);

  const beforeUpdate = Date.now();

  store.updateSession(sid, { status: 'completed' });

  const session = store.getSession(sid);
  expect(session?.status).toBe('completed');
  expect(session?.updatedAt).toBeGreaterThanOrEqual(beforeUpdate);
});

test('updateSession can patch model override without refreshing the session updated time', () => {
  const { db, store } = harness;
  const sid = 'sess-model-only';
  insertSessionRow(db, sid);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);

  store.updateSession(sid, { modelOverride: 'deepseek/qwen3.6-plus' }, { touchUpdatedAt: false });

  const session = store.getSession(sid);
  expect(session?.modelOverride).toBe('deepseek/qwen3.6-plus');
  expect(session?.updatedAt).toBe(1000);
});

test('settling an already idle session leaves its last message activity timestamp alone', () => {
  const { db, store } = harness;
  const sid = 'sess-idle';
  insertSessionRow(db, sid);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);

  store.updateSession(sid, { status: CoworkSessionStatus.Idle });
  expect(store.getSession(sid)?.updatedAt).toBe(1000);

  store.updateSession(sid, { status: CoworkSessionStatus.Error });
  store.updateSession(sid, { status: CoworkSessionStatus.Idle });
  expect(store.getSession(sid)).toMatchObject({ status: CoworkSessionStatus.Idle });
  expect(store.getSession(sid)!.updatedAt).toBeGreaterThan(1000);

  store.updateSession(sid, { status: CoworkSessionStatus.Idle, title: 'Updated title' });
  expect(store.getSession(sid)?.title).toBe('Updated title');
});

test('getSession returns all messages when one has corrupt metadata', () => {
  const { db, store } = harness;
  const sid = 'sess-1';
  insertSessionRow(db, sid);

  insertMessageRow(db, 'msg-valid', sid, 'user', 'hello', '{"key":"value"}', 1);
  insertMessageRow(db, 'msg-corrupt', sid, 'tool_use', 'do something', '{broken', 2);
  insertMessageRow(db, 'msg-null', sid, 'assistant', 'reply', null, 3);

  const session = store.getSession(sid);
  expect(session).not.toBeNull();
  expect(session!.messages).toHaveLength(3);

  // Valid metadata preserved
  const validMsg = session!.messages.find(m => m.id === 'msg-valid')!;
  expect(validMsg.metadata).toEqual({ key: 'value' });

  // Corrupt metadata discarded
  const corruptMsg = session!.messages.find(m => m.id === 'msg-corrupt')!;
  expect(corruptMsg.metadata).toBeUndefined();
  expect(corruptMsg.content).toBe('do something');
  expect(corruptMsg.type).toBe('tool_use');

  // Null metadata → undefined
  const nullMsg = session!.messages.find(m => m.id === 'msg-null')!;
  expect(nullMsg.metadata).toBeUndefined();
});

test('getSession returns ledger artifacts even when their messages fall outside the loaded page', () => {
  const { db, store } = harness;
  const sid = 'artifact-session';
  insertSessionRow(db, sid);
  const recordedAt = 1_000;
  db.prepare(
    `INSERT INTO artifact_ledger (
       scope_id, artifact_key, id, message_id, type, title, content, file_path,
       source, role, declared, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    sid,
    'path:/work/history-preview.html',
    'artifact-tool-artifact-message',
    'artifact-message',
    'html',
    'History preview',
    '<h1>old</h1>',
    '/work/history-preview.html',
    'tool',
    'deliverable',
    1,
    recordedAt,
    recordedAt,
  );
  for (let sequence = 1; sequence <= 35; sequence += 1) {
    insertMessageRow(
      db,
      `message-${sequence}`,
      sid,
      'user',
      `message ${sequence}`,
      null,
      sequence,
      sequence,
    );
  }

  const session = store.getSession(sid);

  // The artifact message is outside the first page, but the ledger row is
  // returned regardless of transcript paging.
  expect(session?.messagesOffset).toBe(5);
  expect(session?.messages.some(message => message.id === 'artifact-message')).toBe(false);
  expect(session?.artifacts).toEqual([
    expect.objectContaining({
      messageId: 'artifact-message',
      title: 'History preview',
      content: '<h1>old</h1>',
      declared: true,
    }),
  ]);
});

test('getSession can return the complete transcript for a virtualized renderer', () => {
  const { db, store } = harness;
  const sid = 'full-history-session';
  insertSessionRow(db, sid);
  for (let sequence = 1; sequence <= 75; sequence += 1) {
    insertMessageRow(
      db,
      `message-${sequence}`,
      sid,
      sequence % 2 === 0 ? 'assistant' : 'user',
      `message ${sequence}`,
      null,
      sequence,
      sequence,
    );
  }

  const pagedSession = store.getSession(sid);
  const completeSession = store.getSession(sid, null);

  expect(pagedSession?.messages).toHaveLength(COWORK_MESSAGE_PAGE_SIZE);
  expect(pagedSession?.messagesOffset).toBe(45);
  expect(completeSession?.messages).toHaveLength(75);
  expect(completeSession?.messagesOffset).toBe(0);
  expect(completeSession?.totalMessages).toBe(75);
});

test('setSessionPinned assigns per-workspace pin order and re-pins at the tail', () => {
  const { store } = harness;
  const first = store.createSession('first', '/tmp/pin-workspace');
  const second = store.createSession('second', '/tmp/pin-workspace');
  const otherWorkspace = store.createSession('other', '/tmp/pin-other-workspace');

  expect(store.setSessionPinned(first.id, true)).toBe(1);
  expect(store.setSessionPinned(second.id, true)).toBe(2);
  // Pin order is scoped per workspace.
  expect(store.setSessionPinned(otherWorkspace.id, true)).toBe(1);

  expect(store.setSessionPinned(first.id, false)).toBeNull();
  expect(store.getSession(first.id)).toMatchObject({ pinned: false, pinOrder: null });

  expect(store.setSessionPinned(first.id, true)).toBe(3);
  expect(store.getSession(first.id)).toMatchObject({ pinned: true, pinOrder: 3 });

  expect(store.setSessionPinned('missing-session', true)).toBeNull();
});

test('finalization snapshots select only the owned sessions', () => {
  const { store } = harness;
  const first = store.createSession('a1', '/tmp/agent-a', '', 'local', [], 'agent-a');
  const second = store.createSession('a2', '/tmp/agent-a', '', 'local', [], 'agent-a');
  store.createSession('b1', '/tmp/agent-b', '', 'local', [], 'agent-b');

  const removed = store.getSessionFinalizationSnapshots({ agentId: 'agent-a' }).map(row => row.id);

  expect(removed.sort()).toEqual([first.id, second.id].sort());
  expect(store.deleteSessions(removed)).toBe(2);
  expect(store.getSession(first.id)).toBeNull();
  expect(store.getSession(second.id)).toBeNull();
  expect(store.listSessions(10, 0, 'agent-b').sessions).toHaveLength(1);
});

test('reads old running markers as idle without rewriting sidebar recency', () => {
  const { db, store } = harness;
  const sid = store.createSession('running', '/tmp/reset-running').id;
  db.prepare("UPDATE cowork_sessions SET status = 'running', updated_at = 1 WHERE id = ?").run(sid);

  expect(store.getSession(sid)).toMatchObject({ status: CoworkSessionStatus.Idle, updatedAt: 1 });
  expect(store.listSessions().sessions).toEqual([
    expect.objectContaining({ id: sid, status: CoworkSessionStatus.Idle, updatedAt: 1 }),
  ]);
  expect(
    db.prepare('SELECT status, updated_at FROM cowork_sessions WHERE id = ?').get(sid),
  ).toEqual({
    status: 'running',
    updated_at: 1,
  });
});

test('listRecentCwds returns unique normalized directories newest first', () => {
  const { db, store } = harness;
  const first = store.createSession('recent-a', '/tmp/recent-a');
  const second = store.createSession('recent-a-dup', '/tmp/recent-a/');
  const third = store.createSession('recent-b', '/tmp/recent-b');
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(300, first.id);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(200, second.id);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(100, third.id);

  const recent = store.listRecentCwds(2);

  // '/tmp/recent-a' and '/tmp/recent-a/' normalize to one entry.
  expect(recent).toEqual([path.resolve(first.cwd), path.resolve(third.cwd)]);
  expect(store.listRecentCwds(0)).toEqual([]);
});
