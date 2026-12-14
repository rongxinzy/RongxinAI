import Database from 'better-sqlite3';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

import { ArtifactLedger } from './artifactLedger';
import { ArtifactRecorder } from './artifactRecorder';
import { setArtifactUpsertPublisher, type ArtifactUpsertEvent } from './publisher';
import { initializeArtifactLedgerSchema } from './schema';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  setArtifactUpsertPublisher(() => {});
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-recorder-'));
  const db = new Database(':memory:');
  db.exec(
    'CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)',
  );
  initializeArtifactLedgerSchema(db);
  const ledger = new ArtifactLedger(db);
  const upserts: ArtifactUpsertEvent[] = [];
  setArtifactUpsertPublisher(event => upserts.push(event));
  const recorder = new ArtifactRecorder({ sessionId: 'session-1', workspaceRoot: root, ledger });

  cleanups.push(async () => {
    recorder.dispose();
    db.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  recorder.onRunStart('run-1');
  return { root, ledger, recorder, upserts };
}

test('does not heuristically scan or capture files created on disk by bash/python tools', async () => {
  const { root, ledger, recorder, upserts } = await setup();
  await fs.writeFile(path.join(root, 'deck.json'), '{"slides":[]}');
  await fs.writeFile(path.join(root, 'helper.py'), 'print(1)');
  await fs.writeFile(path.join(root, 'slides.html'), '<h1>Slides</h1>');

  recorder.onToolStart('call-bash', 'bash', { command: 'python helper.py' });
  recorder.onToolEnd({
    toolCallId: 'call-bash',
    toolName: 'bash',
    isError: false,
    resultMessageId: 'msg-bash',
  });
  await recorder.flushDiffs();
  const finalWorkVersion = await recorder.onRunSettled('final-answer');

  expect(ledger.list('session-1')).toHaveLength(0);
  expect(upserts).toHaveLength(0);
  expect(finalWorkVersion).toBe(0);
});

test('write and edit tools increment workVersion without guessing deliverables in the ledger', async () => {
  const { root, ledger, recorder, upserts } = await setup();
  await fs.writeFile(path.join(root, 'deck.json'), '{}');

  recorder.onToolStart('call-write', 'write', { file_path: 'deck.json', content: '{}' });
  recorder.onToolEnd({
    toolCallId: 'call-write',
    toolName: 'write',
    isError: false,
    resultMessageId: 'msg-write',
  });

  expect(ledger.list('session-1')).toHaveLength(0);
  expect(upserts).toHaveLength(0);
  expect(recorder.hasRecordedFiles()).toBe(true);
  expect(recorder.recordedWorkVersion()).toBe(1);

  // Errored writes do not increment workVersion.
  recorder.onToolEnd({
    toolCallId: 'call-err',
    toolName: 'edit',
    args: { file_path: 'deck.json' },
    isError: true,
    resultMessageId: 'msg-err',
  });
  expect(recorder.recordedWorkVersion()).toBe(1);
});

test('recordDeclaredWork increments workVersion and resets on a new run', async () => {
  const { root, recorder } = await setup();
  expect(recorder.hasRecordedFiles()).toBe(false);

  recorder.recordDeclaredWork(path.join(root, 'report.pdf'));
  expect(recorder.hasRecordedFiles()).toBe(true);
  expect(recorder.recordedWorkVersion()).toBe(1);

  // Re-entering the same runId preserves workVersion.
  recorder.onRunStart('run-1');
  expect(recorder.recordedWorkVersion()).toBe(1);

  // A new run resets workVersion.
  recorder.onRunStart('run-2');
  expect(recorder.hasRecordedFiles()).toBe(false);
  expect(recorder.recordedWorkVersion()).toBe(0);
});
