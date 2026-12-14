import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { openPersistentPiSessionManager, piSessionDirFor } from './piSessionStore';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-session-store-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('openPersistentPiSessionManager', () => {
  it('repairs truncated tail and orphaned toolCall before opening and logs a warning', async () => {
    const rootDir = makeTempDir();
    const workspaceRoot = makeTempDir();
    const sessionId = 'session-crash-recover';
    const sessionDir = piSessionDirFor(rootDir, sessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    const sessionFile = path.join(sessionDir, '2026-01-01T00-00-00-000Z_crash.jsonl');
    const lines = [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: sessionId,
        timestamp: '2026-01-01T00:00:00.000Z',
        cwd: workspaceRoot,
      }),
      JSON.stringify({
        type: 'message',
        id: 'u1',
        parentId: null,
        timestamp: '2026-01-01T00:00:01.000Z',
        message: { role: 'user', content: 'Run tool', timestamp: 1 },
      }),
      JSON.stringify({
        type: 'message',
        id: 'a1',
        parentId: 'u1',
        timestamp: '2026-01-01T00:00:02.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'tc-orphan', name: 'bash', arguments: {} }],
          stopReason: 'toolUse',
          timestamp: 2,
        },
      }),
    ];
    fs.writeFileSync(sessionFile, `${lines.join('\n')}\n{"type":"message","corrupt`, 'utf8');

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const openSpy = vi.fn((file: string) => {
      // File must already be repaired on disk when SessionManager.open runs.
      const parsed = fs
        .readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map(
          line =>
            JSON.parse(line) as {
              message?: { role?: string; toolCallId?: string; isError?: boolean };
            },
        );
      expect(parsed).toHaveLength(4);
      expect(parsed[3]?.message).toMatchObject({
        role: 'toolResult',
        toolCallId: 'tc-orphan',
        isError: true,
      });
      return { getEntries: () => [], getBranch: () => [] };
    });
    const createSpy = vi.fn();

    const result = await openPersistentPiSessionManager(
      { open: openSpy, create: createSpy },
      rootDir,
      sessionId,
      workspaceRoot,
      new AbortController().signal,
    );

    expect(result.reusedFile).toBe(true);
    expect(openSpy).toHaveBeenCalledWith(sessionFile, sessionDir, workspaceRoot);
    expect(createSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[PiSessionStore] repaired persisted session JSONL'),
    );
  });

  it('does not warn or rewrite when the persisted JSONL file is already valid', async () => {
    const rootDir = makeTempDir();
    const workspaceRoot = makeTempDir();
    const sessionId = 'session-valid';
    const sessionDir = piSessionDirFor(rootDir, sessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    const sessionFile = path.join(sessionDir, '2026-01-01T00-00-00-000Z_valid.jsonl');
    fs.writeFileSync(
      sessionFile,
      [
        JSON.stringify({
          type: 'session',
          version: 3,
          id: sessionId,
          timestamp: '2026-01-01T00:00:00.000Z',
          cwd: workspaceRoot,
        }),
        JSON.stringify({
          type: 'message',
          id: 'u1',
          parentId: null,
          timestamp: '2026-01-01T00:00:01.000Z',
          message: { role: 'user', content: 'Hi', timestamp: 1 },
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const writeSpy = vi.spyOn(fs.promises, 'writeFile');
    const openSpy = vi.fn(() => ({ getEntries: () => [], getBranch: () => [] }));

    await openPersistentPiSessionManager(
      { open: openSpy, create: vi.fn() },
      rootDir,
      sessionId,
      workspaceRoot,
      new AbortController().signal,
    );

    expect(openSpy).toHaveBeenCalledOnce();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
  });
});
