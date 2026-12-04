import Database from 'better-sqlite3';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

import { ArtifactLedger } from './artifactLedger';
import { ArtifactRecorder } from './artifactRecorder';
import { initializeArtifactLedgerSchema } from './schema';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function createRecorder() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'summary-work-'));
  const db = new Database(':memory:');
  db.exec(
    'CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)',
  );
  initializeArtifactLedgerSchema(db);
  const ledger = new ArtifactLedger(db);
  const recorder = new ArtifactRecorder({ sessionId: 'session-1', workspaceRoot: root, ledger });
  cleanups.push(async () => {
    recorder.dispose();
    db.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  recorder.onRunStart('run-1');
  return { root, ledger, recorder };
}

const internalStatePaths = [
  '.zhiyuan/shortcut-workflows/session-1/state.json',
  '.zhiyuan/research/session-1/research-state.json',
  '.zhiyuan/research/session-1/state/progress.json',
];

test.each(internalStatePaths)(
  'internal workflow state writes preserve checkpoint coverage: %s',
  async statePath => {
    const { root, ledger, recorder } = await createRecorder();
    for (const version of [1, 2, 3]) {
      recorder.onToolEnd({
        toolCallId: `write-${version}`,
        toolName: 'write',
        args: { file_path: 'report.md' },
        isError: false,
        resultMessageId: `message-${version}`,
      });
    }
    const coveredVersion = recorder.recordedWorkVersion();
    expect(coveredVersion).toBe(3);

    recorder.onToolEnd({
      toolCallId: 'state-write',
      toolName: 'write',
      args: { file_path: path.join(root, statePath) },
      isError: false,
      resultMessageId: 'state-written',
    });
    expect(recorder.recordedWorkVersion()).toBe(coveredVersion);
    expect(ledger.list('session-1')).toHaveLength(0);

    recorder.recordDeclaredWork(path.join(root, 'report.md'));
    expect(recorder.recordedWorkVersion()).toBeGreaterThan(coveredVersion);
  },
);

test.each(['write', 'edit'])(
  'state-only %s does not create a summary obligation',
  async toolName => {
    const { root, ledger, recorder } = await createRecorder();
    const target = path.join(root, internalStatePaths[0]);
    recorder.onToolEnd({
      toolCallId: 'state-tool',
      toolName,
      args: { file_path: target },
      isError: false,
      resultMessageId: 'state-message',
    });
    await recorder.onRunSettled('final-answer');
    expect(ledger.list('session-1')).toHaveLength(0);
    expect(recorder.hasRecordedFiles()).toBe(false);
    expect(recorder.recordedWorkVersion()).toBe(0);
  },
);

test.each([
  'state.json',
  'outputs/state.json',
  '.zhiyuan/shortcut-workflows/session-1/report.md',
  '.zhiyuan/research/session-1/report.md',
  '.zhiyuan/shortcut-workflows/session-1/exports/state.json',
])('ordinary output remains summary work: %s', async relativePath => {
  const { root, recorder } = await createRecorder();
  recorder.onToolEnd({
    toolCallId: 'write-output',
    toolName: 'write',
    args: { file_path: path.join(root, relativePath) },
    isError: false,
    resultMessageId: 'msg-output',
  });
  await recorder.onRunSettled('final-answer');
  expect(recorder.hasRecordedFiles()).toBe(true);
  expect(recorder.recordedWorkVersion()).toBe(1);
  recorder.onRunStart('run-2');
  expect(recorder.hasRecordedFiles()).toBe(false);
});
