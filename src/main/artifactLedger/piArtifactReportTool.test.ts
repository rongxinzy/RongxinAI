import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import Database from 'better-sqlite3';

import { ArtifactLedger } from './artifactLedger';
import { ArtifactRecorder } from './artifactRecorder';
import { buildPiArtifactReportTool } from './piArtifactReportTool';
import {
  setArtifactStagePublisher,
  setArtifactUpsertPublisher,
  type ArtifactUpsertEvent,
} from './publisher';
import type { ArtifactStageEvent } from '../../shared/cowork/artifacts';
import { initializeArtifactLedgerSchema } from './schema';

const roots: string[] = [];
const databases: Database.Database[] = [];

afterEach(async () => {
  setArtifactUpsertPublisher(() => {});
  setArtifactStagePublisher(() => {});
  for (const db of databases.splice(0)) db.close();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

test('report_artifact publishes a generated outside-workspace workbook and records declared work', async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-tool-workspace-'));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-tool-outside-'));
  roots.push(workspace, outside);
  const db = new Database(':memory:');
  databases.push(db);
  db.exec(
    'CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)',
  );
  initializeArtifactLedgerSchema(db);
  const ledger = new ArtifactLedger(db);
  const recorder = new ArtifactRecorder({
    sessionId: 'session-1',
    workspaceRoot: workspace,
    ledger,
  });
  const events: ArtifactUpsertEvent[] = [];
  setArtifactUpsertPublisher(event => events.push(event));
  const stageEvents: ArtifactStageEvent[] = [];
  setArtifactStagePublisher(event => stageEvents.push(event));
  const tool = buildPiArtifactReportTool({
    getRecorder: () => recorder,
    getMessageId: () => 'assistant-message',
  });

  recorder.onRunStart('run-1');
  await recorder.flushDiffs();
  const workbook = path.join(outside, '销售数据.xlsx');
  await fs.writeFile(workbook, Buffer.from('xlsx'));
  const justBeforeRun = new Date(Date.now() - 100);
  await fs.utimes(workbook, justBeforeRun, justBeforeRun);
  const result = await tool.execute('call-1', { path: workbook, title: '销售数据' });

  expect(result).toMatchObject({
    details: { path: workbook, type: 'document', title: '销售数据', role: 'deliverable' },
  });
  expect(ledger.list('session-1')).toEqual([
    expect.objectContaining({
      filePath: workbook,
      toolCallId: 'call-1',
      runId: 'run-1',
      declared: true,
    }),
  ]);
  expect(events).toHaveLength(1);
  expect(stageEvents).toEqual([
    {
      scopeId: 'session-1',
      action: 'present',
      activePath: workbook,
      activeArtifactId: 'artifact-declare-call-1',
    },
  ]);
  expect(recorder.recordedWorkVersion()).toBe(1);
  recorder.dispose();
});

test('report_artifact rejects missing and pre-existing outside-workspace files', async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-tool-validation-'));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-tool-validation-outside-'));
  roots.push(workspace, outside);
  const db = new Database(':memory:');
  databases.push(db);
  db.exec(
    'CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)',
  );
  initializeArtifactLedgerSchema(db);
  const ledger = new ArtifactLedger(db);
  const recorder = new ArtifactRecorder({
    sessionId: 'session-1',
    workspaceRoot: workspace,
    ledger,
  });
  const tool = buildPiArtifactReportTool({
    getRecorder: () => recorder,
    getMessageId: toolCallId => toolCallId,
  });
  const stale = path.join(outside, 'stale-artifact.xlsx');
  await fs.writeFile(stale, 'old');
  await fs.utimes(stale, new Date(0), new Date(0));
  recorder.onRunStart('run-1');

  await expect(
    tool.execute('missing', { path: path.join(workspace, 'missing.xlsx') }),
  ).resolves.toMatchObject({
    isError: true,
  });
  await expect(tool.execute('stale', { path: stale })).resolves.toMatchObject({ isError: true });
  expect(ledger.list('session-1')).toEqual([]);
  recorder.dispose();
});
