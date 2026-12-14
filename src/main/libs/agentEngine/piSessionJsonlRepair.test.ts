import fs from 'fs';
import os from 'os';
import path from 'path';

import { SessionManager } from '@earendil-works/pi-coding-agent';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  repairPiSessionJsonlIfNeeded,
  SYNTHETIC_INTERRUPTED_TOOL_RESULT_TEXT,
} from './piSessionJsonlRepair';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-jsonl-repair-'));
  tempDirs.push(dir);
  return dir;
};

const writeJsonl = (dir: string, lines: readonly (object | string)[]): string => {
  const filePath = path.join(dir, '2026-01-01T00-00-00-000Z_session.jsonl');
  const content = lines
    .map(line => (typeof line === 'string' ? line : JSON.stringify(line)))
    .join('\n');
  fs.writeFileSync(filePath, `${content}\n`, 'utf8');
  return filePath;
};

const sessionHeader = (id = 'sess-1') => ({
  type: 'session',
  version: 3,
  id,
  timestamp: '2026-01-01T00:00:00.000Z',
  cwd: process.cwd(),
});

const userEntry = (id: string, parentId: string | null, text = 'Hello') => ({
  type: 'message',
  id,
  parentId,
  timestamp: '2026-01-01T00:00:01.000Z',
  message: { role: 'user', content: text, timestamp: 1000 },
});

const assistantToolCallEntry = (
  id: string,
  parentId: string | null,
  calls: Array<{ id: string; name: string }>,
  stopReason = 'toolUse',
) => ({
  type: 'message',
  id,
  parentId,
  timestamp: '2026-01-01T00:00:02.000Z',
  message: {
    role: 'assistant',
    content: calls.map(call => ({
      type: 'toolCall',
      id: call.id,
      name: call.name,
      arguments: {},
    })),
    api: 'anthropic-messages',
    provider: 'anthropic',
    model: 'claude-sonnet',
    usage: {
      input: 10,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 20,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: 2000,
  },
});

const toolResultEntry = (
  id: string,
  parentId: string | null,
  toolCallId: string,
  toolName: string,
) => ({
  type: 'message',
  id,
  parentId,
  timestamp: '2026-01-01T00:00:03.000Z',
  message: {
    role: 'toolResult',
    toolCallId,
    toolName,
    content: [{ type: 'text', text: 'ok' }],
    isError: false,
    timestamp: 3000,
  },
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('repairPiSessionJsonlIfNeeded', () => {
  it('is a zero-write no-op for a valid and balanced JSONL file', async () => {
    const dir = makeTempDir();
    const filePath = writeJsonl(dir, [
      sessionHeader(),
      userEntry('e1', null),
      assistantToolCallEntry('e2', 'e1', [{ id: 'tc-1', name: 'read_file' }]),
      toolResultEntry('e3', 'e2', 'tc-1', 'read_file'),
    ]);

    const writeSpy = vi.spyOn(fs.promises, 'writeFile');
    const renameSpy = vi.spyOn(fs.promises, 'rename');

    const result = await repairPiSessionJsonlIfNeeded(filePath);

    expect(result).toEqual({
      repaired: false,
      truncatedTail: false,
      truncatedBytes: 0,
      orphanedToolCallIds: [],
    });
    expect(writeSpy).not.toHaveBeenCalled();
    expect(renameSpy).not.toHaveBeenCalled();
  });

  it('strips a truncated trailing JSON line atomically and is idempotent', async () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, 'truncated.jsonl');
    const validPrefix = [
      JSON.stringify(sessionHeader()),
      JSON.stringify(userEntry('e1', null)),
    ].join('\n');
    const corruptTail = '{"type":"message","id":"e2","parentId":"e1","message":{"role":"ass';
    fs.writeFileSync(filePath, `${validPrefix}\n${corruptTail}`, 'utf8');

    const first = await repairPiSessionJsonlIfNeeded(filePath);
    expect(first.repaired).toBe(true);
    expect(first.truncatedTail).toBe(true);
    expect(first.truncatedBytes).toBe(Buffer.byteLength(corruptTail, 'utf8'));
    expect(first.orphanedToolCallIds).toEqual([]);
    expect(fs.readFileSync(filePath, 'utf8')).toBe(`${validPrefix}\n`);
    expect(fs.readdirSync(dir).filter(f => f.endsWith('.tmp'))).toEqual([]);

    const writeSpy = vi.spyOn(fs.promises, 'writeFile');
    const second = await repairPiSessionJsonlIfNeeded(filePath);
    expect(second.repaired).toBe(false);
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it('appends synthetic error toolResult entries for orphaned toolCalls and loads in Pi SessionManager', async () => {
    const dir = makeTempDir();
    const filePath = writeJsonl(dir, [
      sessionHeader(),
      userEntry('e1', null),
      assistantToolCallEntry('e2', 'e1', [
        { id: 'tc-1', name: 'bash' },
        { id: 'tc-2', name: 'read_file' },
      ]),
      toolResultEntry('e3', 'e2', 'tc-1', 'bash'),
    ]);

    const first = await repairPiSessionJsonlIfNeeded(filePath);
    expect(first.repaired).toBe(true);
    expect(first.truncatedTail).toBe(false);
    expect(first.orphanedToolCallIds).toEqual(['tc-2']);

    // Verify Pi's real SessionManager can open and project the repaired file cleanly.
    const manager = SessionManager.open(filePath, dir, process.cwd());
    const context = manager.buildSessionContext();
    const toolResults = context.messages.filter(m => m.role === 'toolResult');
    expect(toolResults).toHaveLength(2);
    const synthetic = toolResults.find(m => m.toolCallId === 'tc-2');
    expect(synthetic).toMatchObject({
      role: 'toolResult',
      toolCallId: 'tc-2',
      toolName: 'read_file',
      isError: true,
      content: [{ type: 'text', text: SYNTHETIC_INTERRUPTED_TOOL_RESULT_TEXT }],
    });

    // Idempotent on second pass (zero writes).
    const writeSpy = vi.spyOn(fs.promises, 'writeFile');
    const second = await repairPiSessionJsonlIfNeeded(filePath);
    expect(second.repaired).toBe(false);
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it('repairs both a truncated tail and an orphaned toolCall in one pass', async () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, 'both.jsonl');
    const validLines = [
      JSON.stringify(sessionHeader()),
      JSON.stringify(userEntry('e1', null)),
      JSON.stringify(assistantToolCallEntry('e2', 'e1', [{ id: 'tc-crash', name: 'bash' }])),
    ];
    fs.writeFileSync(filePath, `${validLines.join('\n')}\n{"type":"message","id":"e3"`, 'utf8');

    const result = await repairPiSessionJsonlIfNeeded(filePath);
    expect(result.repaired).toBe(true);
    expect(result.truncatedTail).toBe(true);
    expect(result.orphanedToolCallIds).toEqual(['tc-crash']);

    const lines = fs
      .readFileSync(filePath, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toHaveLength(4);
    expect(lines[3]?.parentId).toBe('e2');
  });

  it('skips orphaned toolCalls on errored/aborted assistant messages and compacted-away entries', async () => {
    const dir = makeTempDir();
    const filePath = writeJsonl(dir, [
      sessionHeader(),
      userEntry('e1', null),
      assistantToolCallEntry('e2', 'e1', [{ id: 'tc-old', name: 'bash' }]),
      {
        type: 'compaction',
        id: 'e3',
        parentId: 'e2',
        timestamp: '2026-01-01T00:00:04.000Z',
        summary: 'summary',
        firstKeptEntryId: 'e4',
        tokensBefore: 100,
      },
      userEntry('e4', 'e3', 'After compaction'),
      assistantToolCallEntry('e5', 'e4', [{ id: 'tc-aborted', name: 'bash' }], 'aborted'),
    ]);

    const writeSpy = vi.spyOn(fs.promises, 'writeFile');
    const result = await repairPiSessionJsonlIfNeeded(filePath);
    expect(result.repaired).toBe(false);
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it('returns no-op for missing file and honors AbortSignal', async () => {
    const dir = makeTempDir();
    const missing = path.join(dir, 'does-not-exist.jsonl');
    const result = await repairPiSessionJsonlIfNeeded(missing);
    expect(result.repaired).toBe(false);

    const abort = new AbortController();
    abort.abort();
    await expect(repairPiSessionJsonlIfNeeded(missing, abort.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
