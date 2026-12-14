import Database from 'better-sqlite3';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  ArtifactStageAction,
  CoworkArtifactRole,
  type ArtifactStageEvent,
} from '../../shared/cowork/artifacts';
import { ArtifactLedger } from './artifactLedger';
import {
  setArtifactStagePublisher,
  setArtifactUpsertPublisher,
  type ArtifactUpsertEvent,
} from './publisher';
import { initializeArtifactLedgerSchema } from './schema';
import { buildPiArtifactStageTool, PiArtifactStageToolName } from './piArtifactStageTool';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  setArtifactUpsertPublisher(() => {});
  setArtifactStagePublisher(() => {});
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-stage-'));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-outside-'));
  const db = new Database(':memory:');
  db.exec(
    'CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)',
  );
  initializeArtifactLedgerSchema(db);
  const ledger = new ArtifactLedger(db);

  const upserts: ArtifactUpsertEvent[] = [];
  const stageEvents: ArtifactStageEvent[] = [];
  setArtifactUpsertPublisher(event => upserts.push(event));
  setArtifactStagePublisher(event => stageEvents.push(event));

  const declaredWork: string[] = [];
  const tool = buildPiArtifactStageTool({
    sessionId: 'session-1',
    workspaceRoot: root,
    ledger,
    getExecutionIdentity: toolCallId => ({
      messageId: `msg-${toolCallId}`,
      runId: 'run-1',
    }),
    onDeclaredWork: filePath => declaredWork.push(filePath),
  });

  cleanups.push(async () => {
    db.close();
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  });

  const execute = (callId: string, params: Record<string, unknown>) =>
    (
      tool.execute as (
        toolCallId: string,
        params: Record<string, unknown>,
      ) => Promise<{
        content: Array<{ type: 'text'; text: string }>;
        details: Record<string, unknown>;
        isError?: boolean;
      }>
    )(callId, params);

  return { root, outside, ledger, upserts, stageEvents, declaredWork, tool, execute };
}

describe('piArtifactStageTool', () => {
  test('exposes read-only annotations and concise non-mandatory promptGuidelines', async () => {
    const { tool } = await setup();
    expect(tool.name).toBe(PiArtifactStageToolName);
    expect(tool.annotations?.readOnlyHint).toBe(true);
    expect((tool.promptGuidelines ?? []).join('\n')).toContain('artifact_stage');
  });

  test('add registers validated workspace deliverables without expanding the panel', async () => {
    const { root, ledger, upserts, stageEvents, declaredWork, execute } = await setup();
    const reportPath = path.join(root, 'report.md');
    const chartPath = path.join(root, 'chart.svg');
    await fs.writeFile(reportPath, '# Report');
    await fs.writeFile(chartPath, '<svg />');

    const result = await execute('call-add', {
      action: ArtifactStageAction.Add,
      paths: ['report.md', 'chart.svg'],
    });

    expect(result.isError).toBeUndefined();
    expect(result.details.ok).toBe(true);
    const rows = ledger.list('session-1');
    expect(rows).toHaveLength(2);
    expect(rows.every(row => row.declared && row.role === CoworkArtifactRole.Deliverable)).toBe(
      true,
    );
    expect(new Set(rows.map(row => row.id)).size).toBe(2);
    expect(upserts).toHaveLength(2);
    expect(stageEvents).toHaveLength(0);
    expect(declaredWork).toHaveLength(2);
  });

  test('present registers files and requests panel expansion focused on activePath or first path', async () => {
    const { root, ledger, upserts, stageEvents, execute } = await setup();
    await fs.writeFile(path.join(root, 'a.html'), '<h1>A</h1>');
    await fs.writeFile(path.join(root, 'b.html'), '<h1>B</h1>');

    const first = await execute('call-present-1', {
      action: ArtifactStageAction.Present,
      paths: ['a.html', 'b.html'],
      activePath: 'b.html',
    });
    expect(first.isError).toBeUndefined();
    expect(ledger.list('session-1')).toHaveLength(2);
    expect(upserts).toHaveLength(2);
    expect(stageEvents).toHaveLength(1);
    expect(stageEvents[0]).toMatchObject({
      scopeId: 'session-1',
      action: ArtifactStageAction.Present,
      activePath: await fs.realpath(path.join(root, 'b.html')),
    });

    // Without activePath, focuses the first path.
    const second = await execute('call-present-2', {
      action: ArtifactStageAction.Present,
      paths: ['a.html'],
    });
    expect(second.isError).toBeUndefined();
    expect(stageEvents).toHaveLength(2);
    expect(stageEvents[1]).toMatchObject({
      scopeId: 'session-1',
      action: ArtifactStageAction.Present,
      activePath: await fs.realpath(path.join(root, 'a.html')),
    });
  });

  test('remove drops ledger entries and notifies stage without deleting files from disk', async () => {
    const { root, ledger, stageEvents, execute } = await setup();
    const keepPath = path.join(root, 'final.html');
    const dropPath = path.join(root, 'draft.html');
    await fs.writeFile(keepPath, '<h1>Final</h1>');
    await fs.writeFile(dropPath, '<h1>Draft</h1>');

    await execute('call-add', {
      action: ArtifactStageAction.Add,
      paths: ['final.html', 'draft.html'],
    });
    expect(ledger.list('session-1')).toHaveLength(2);

    const removeResult = await execute('call-remove', {
      action: ArtifactStageAction.Remove,
      paths: ['draft.html'],
      reason: 'intermediate draft',
    });

    expect(removeResult.isError).toBeUndefined();
    expect(removeResult.details).toMatchObject({ ok: true, removedCount: 1 });
    expect(ledger.list('session-1')).toHaveLength(1);
    expect(ledger.list('session-1')[0].fileName).toBe('final.html');

    // File must remain untouched on disk!
    await expect(fs.readFile(dropPath, 'utf8')).resolves.toBe('<h1>Draft</h1>');

    expect(stageEvents).toHaveLength(1);
    expect(stageEvents[0]).toMatchObject({
      scopeId: 'session-1',
      action: ArtifactStageAction.Remove,
      filePaths: [await fs.realpath(dropPath)],
    });
  });

  test('collapse publishes a collapse stage event', async () => {
    const { stageEvents, execute } = await setup();
    const result = await execute('call-collapse', {
      action: ArtifactStageAction.Collapse,
      reason: 'done presenting',
    });
    expect(result.isError).toBeUndefined();
    expect(stageEvents).toEqual([
      {
        scopeId: 'session-1',
        action: ArtifactStageAction.Collapse,
      },
    ]);
  });

  test('rejects path traversal, outside absolute paths, symlinks escaping workspace, and missing files', async () => {
    const { root, outside, ledger, upserts, stageEvents, execute } = await setup();
    const outsideFile = path.join(outside, 'secret.txt');
    await fs.writeFile(outsideFile, 'secret');
    const escapeLink = path.join(root, 'escape.txt');
    await fs.symlink(outsideFile, escapeLink);
    const validFile = path.join(root, 'ok.md');
    await fs.writeFile(validFile, '# OK');

    for (const action of [ArtifactStageAction.Add, ArtifactStageAction.Present]) {
      // Relative traversal
      const r1 = await execute(`call-trav-${action}`, {
        action,
        paths: ['../secret.txt'],
      });
      expect(r1.isError).toBe(true);

      // Absolute outside path
      const r2 = await execute(`call-abs-${action}`, {
        action,
        paths: [outsideFile],
      });
      expect(r2.isError).toBe(true);

      // Symlink escaping workspace
      const r3 = await execute(`call-sym-${action}`, {
        action,
        paths: ['escape.txt'],
      });
      expect(r3.isError).toBe(true);

      // Missing file (mixed with a valid file: must reject atomically with no partial writes)
      const r4 = await execute(`call-missing-${action}`, {
        action,
        paths: ['ok.md', 'does-not-exist.md'],
      });
      expect(r4.isError).toBe(true);
    }

    // Remove also rejects traversal & outside paths & escaping symlinks
    const rm1 = await execute('call-rm-trav', {
      action: ArtifactStageAction.Remove,
      paths: ['../secret.txt'],
    });
    expect(rm1.isError).toBe(true);

    const rm2 = await execute('call-rm-abs', {
      action: ArtifactStageAction.Remove,
      paths: [outsideFile],
    });
    expect(rm2.isError).toBe(true);

    const rm3 = await execute('call-rm-sym', {
      action: ArtifactStageAction.Remove,
      paths: ['escape.txt'],
    });
    expect(rm3.isError).toBe(true);

    expect(ledger.list('session-1')).toHaveLength(0);
    expect(upserts).toHaveLength(0);
    expect(stageEvents).toHaveLength(0);
    // Keep vi import used for cleanliness
    expect(vi.isMockFunction(execute)).toBe(false);
  });

  test('re-staging the same path records contentSha256 and parentArtifactId lineage', async () => {
    const { root, ledger } = await setup();
    const reportPath = path.join(root, 'report.md');
    await fs.writeFile(reportPath, '# v1');

    let hashValue = 'a'.repeat(64);
    const tool = buildPiArtifactStageTool({
      sessionId: 'session-lineage',
      workspaceRoot: root,
      ledger,
      hashFile: async () => hashValue,
    });
    const run = (callId: string, params: Record<string, unknown>) =>
      (
        tool.execute as (
          toolCallId: string,
          params: Record<string, unknown>,
        ) => Promise<{ isError?: boolean }>
      )(callId, params);

    await run('call-v1', { action: ArtifactStageAction.Add, paths: ['report.md'] });
    const [v1] = ledger.list('session-lineage');
    expect(v1.id).toBe('artifact-stage-call-v1-0');
    expect(v1.contentSha256).toBe('a'.repeat(64));
    expect(v1.parentArtifactId).toBeUndefined();

    await fs.writeFile(reportPath, '# v2');
    hashValue = 'b'.repeat(64);
    await run('call-v2', { action: ArtifactStageAction.Present, paths: ['report.md'] });
    const [v2] = ledger.list('session-lineage');
    expect(v2.id).toBe('artifact-stage-call-v2-0');
    expect(v2.contentSha256).toBe('b'.repeat(64));
    expect(v2.parentArtifactId).toBe('artifact-stage-call-v1-0');
  });
});
