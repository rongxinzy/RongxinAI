import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, expect, test, vi } from 'vitest';

import { DB_FILENAME } from './appConstants';
import { applyCoreSchema } from './coreSchema';
import { SqliteStore } from './sqliteStore';
import { SCHEMA_MIGRATIONS_TABLE } from './sqliteMigrations';
import { initializeWorkbenchTaskSchema } from './workbenchTask/schema';
import { MemoryRepository } from './memory/repository';

vi.mock('electron', () => ({
  app: {
    getAppPath: () => process.cwd(),
    getPath: () => '/tmp',
  },
}));

let tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
  vi.restoreAllMocks();
});

const createTempUserDataPath = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiyuan-schema-migrations-'));
  tempDirs.push(dir);
  return dir;
};

const scopeRow = (
  db: Database.Database,
  scope: string,
): { version: number; updated_at: number } | undefined => {
  const hasTable = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(SCHEMA_MIGRATIONS_TABLE);
  if (!hasTable) return undefined;
  return db
    .prepare(`SELECT version, updated_at FROM ${SCHEMA_MIGRATIONS_TABLE} WHERE scope = ?`)
    .get(scope) as { version: number; updated_at: number } | undefined;
};

const columnNames = (db: Database.Database, table: string): Set<string> =>
  new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
      column => column.name,
    ),
  );

test('fresh database: schema initializes, versions recorded, migrations do not re-run', async () => {
  const userDataPath = createTempUserDataPath();

  const store = await SqliteStore.create(userDataPath);
  const db = store.getDatabase();

  expect(scopeRow(db, 'workbench-task')?.version).toBe(2);
  expect(scopeRow(db, 'core')?.version).toBe(3);
  expect(columnNames(db, 'cowork_sessions').has('pi_history_key')).toBe(true);
  expect(columnNames(db, 'cowork_messages').has('sequence')).toBe(true);
  expect(columnNames(db, 'agents').has('working_directory')).toBe(true);

  const coreRow = scopeRow(db, 'core');
  const workbenchRow = scopeRow(db, 'workbench-task');
  store.close();

  // Reopen: recorded versions are unchanged (no migration re-ran).
  const reopenedStore = await SqliteStore.create(userDataPath);
  const reopenedDb = reopenedStore.getDatabase();
  expect(scopeRow(reopenedDb, 'core')).toEqual(coreRow);
  expect(scopeRow(reopenedDb, 'workbench-task')).toEqual(workbenchRow);
  reopenedStore.close();
});

test('legacy cowork database: columns added, sequence backfilled, version recorded once', async () => {
  const userDataPath = createTempUserDataPath();
  const dbPath = path.join(userDataPath, DB_FILENAME);
  const now = Date.now();

  const legacy = new Database(dbPath);
  legacy.exec(`
    CREATE TABLE kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE cowork_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'idle',
      mode TEXT NOT NULL DEFAULT 'work',
      cwd TEXT NOT NULL,
      system_prompt TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE cowork_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata TEXT,
      created_at INTEGER NOT NULL
    );
  `);
  const insertSession = legacy.prepare(
    `INSERT INTO cowork_sessions (id, title, status, mode, cwd, system_prompt, created_at, updated_at)
     VALUES (?, ?, 'idle', 'work', '/repo', '', ?, ?)`,
  );
  insertSession.run('session-1', 'first session', now, now);
  insertSession.run('session-2', 'second session', now + 100, now + 100);
  const insertMessage = legacy.prepare(
    `INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at)
     VALUES (?, ?, 'assistant', 'hello', NULL, ?)`,
  );
  // Deliberately interleaved insert order with distinct created_at values.
  insertMessage.run('s2-m1', 'session-2', now + 300);
  insertMessage.run('s1-m2', 'session-1', now + 200);
  insertMessage.run('s1-m1', 'session-1', now + 100);
  insertMessage.run('s2-m2', 'session-2', now + 400);
  legacy.close();

  const store = await SqliteStore.create(userDataPath);
  const migrated = store.getDatabase();

  const sessionColumns = columnNames(migrated, 'cowork_sessions');
  for (const column of [
    'title_user_renamed',
    'pinned',
    'pin_order',
    'model_override',
    'execution_mode',
    'workspace_id',
    'source',
    'agent_id',
  ]) {
    expect(sessionColumns.has(column)).toBe(true);
  }
  expect(columnNames(migrated, 'cowork_messages').has('sequence')).toBe(true);
  expect(columnNames(migrated, 'agents').has('working_directory')).toBe(true);
  expect(columnNames(migrated, 'workspaces').has('is_hidden')).toBe(true);

  // sequence backfilled per session in created_at order.
  const sequences = migrated
    .prepare('SELECT id, sequence FROM cowork_messages ORDER BY id')
    .all() as Array<{ id: string; sequence: number }>;
  expect(sequences).toEqual([
    { id: 's1-m1', sequence: 1 },
    { id: 's1-m2', sequence: 2 },
    { id: 's2-m1', sequence: 1 },
    { id: 's2-m2', sequence: 2 },
  ]);

  // workspace_id backfilled for every legacy session.
  const workspaceBackfill = migrated
    .prepare(
      "SELECT COUNT(*) AS count FROM cowork_sessions WHERE workspace_id IS NULL OR workspace_id = ''",
    )
    .get() as { count: number };
  expect(workspaceBackfill.count).toBe(0);

  // The message-order expression index exists and is usable.
  const plan = migrated
    .prepare(
      `EXPLAIN QUERY PLAN SELECT id FROM cowork_messages WHERE session_id = ?
       ORDER BY COALESCE(sequence, created_at) DESC, created_at DESC, ROWID DESC LIMIT 1`,
    )
    .all('session-1') as Array<{ detail: string }>;
  expect(plan.map(row => row.detail).join('\n')).not.toContain('TEMP B-TREE');

  expect(scopeRow(migrated, 'core')?.version).toBe(3);
  expect(
    migrated.prepare('SELECT pi_history_key FROM cowork_sessions WHERE id = ?').get('session-1'),
  ).toEqual({ pi_history_key: null });
  const coreRow = scopeRow(migrated, 'core');
  store.close();

  // Reopen: the version row is untouched, so no probe runs again.
  const reopenedStore = await SqliteStore.create(userDataPath);
  expect(scopeRow(reopenedStore.getDatabase(), 'core')).toEqual(coreRow);
  reopenedStore.close();
});

test('legacy workbench task database: run columns added and version recorded', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE workbench_tasks (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        goal TEXT NOT NULL,
        status TEXT NOT NULL,
        contract_json TEXT NOT NULL,
        active_run_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER
      );
      CREATE TABLE workbench_runs (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        status TEXT NOT NULL,
        trigger TEXT NOT NULL,
        started_at INTEGER,
        ended_at INTEGER,
        verification_result_json TEXT,
        failure_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (task_id) REFERENCES workbench_tasks(id),
        UNIQUE(task_id, attempt)
      );
    `);
    const now = Date.now();
    db.prepare(
      `INSERT INTO workbench_tasks (id, session_id, goal, status, contract_json, created_at, updated_at)
       VALUES ('task-1', 'session-1', 'Goal', 'pending', '{}', ?, ?)`,
    ).run(now, now);
    db.prepare(
      `INSERT INTO workbench_runs (id, task_id, attempt, status, trigger, created_at, updated_at)
       VALUES ('run-1', 'task-1', 1, 'running', 'manual', ?, ?)`,
    ).run(now, now);

    initializeWorkbenchTaskSchema(db);

    const runColumns = columnNames(db, 'workbench_runs');
    expect(runColumns.has('context_json')).toBe(true);
    expect(runColumns.has('terminal_after_sequence')).toBe(true);
    expect(runColumns.has('final_answer_json')).toBe(false);
    expect(db.prepare('SELECT COUNT(*) AS c FROM workbench_runs').get()).toEqual({ c: 1 });

    expect(scopeRow(db, 'workbench-task')?.version).toBe(2);
    const versionRow = scopeRow(db, 'workbench-task');

    initializeWorkbenchTaskSchema(db);
    expect(scopeRow(db, 'workbench-task')).toEqual(versionRow);
  } finally {
    db.close();
  }
});

test('core scope failure rolls back and rethrows, leaving the version un-advanced', async () => {
  const userDataPath = createTempUserDataPath();
  const dbPath = path.join(userDataPath, DB_FILENAME);
  const legacy = new Database(dbPath);
  legacy.exec(`
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE cowork_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'idle',
      mode TEXT NOT NULL DEFAULT 'work',
      cwd TEXT NOT NULL,
      system_prompt TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE cowork_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata TEXT,
      created_at INTEGER NOT NULL
    );
    -- Abort the reconcile partway through: the trigger fires when the
    -- working-directory backfill marker is written to kv.
    CREATE TRIGGER reject_core_migration
    BEFORE INSERT ON kv
    WHEN NEW.key = 'agents.workingDirectoryBackfill.v1.completed'
    BEGIN SELECT RAISE(ABORT, 'simulated core migration failure'); END;
  `);
  legacy.close();

  const db = new Database(dbPath);
  expect(() => applyCoreSchema(db, userDataPath)).toThrow('simulated core migration failure');
  // The failed migration's version bump rolled back with its body: the scope
  // has no row at all instead of advancing to the failed version.
  expect(scopeRow(db, 'core')).toBeUndefined();
  // The column adds executed earlier inside the same migration rolled back.
  expect(columnNames(db, 'cowork_sessions').has('pinned')).toBe(false);
  expect(columnNames(db, 'cowork_messages').has('sequence')).toBe(false);
  db.close();
});

test('memory repository records its scope version and does not re-run reconcile', () => {
  const db = new Database(':memory:');
  try {
    new MemoryRepository(db);
    expect(scopeRow(db, 'memory')?.version).toBe(4);
    expect(columnNames(db, 'memory_checkpoints').has('checkpoint_sequence')).toBe(true);
    expect(columnNames(db, 'memory_runtime_sessions').has('runtime_session_id')).toBe(true);
    expect(columnNames(db, 'memory_runtime_sessions').has('is_current')).toBe(true);
    expect(columnNames(db, 'memory_session_finalizations').has('status')).toBe(true);
    const versionRow = scopeRow(db, 'memory');

    new MemoryRepository(db);
    expect(scopeRow(db, 'memory')).toEqual(versionRow);
  } finally {
    db.close();
  }
});
