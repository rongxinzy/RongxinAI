import { expect, test, vi } from 'vitest';

import { MemoryScope } from '../../shared/memory';
import { recallMemoryScope } from './memoryRecallSupport';
import { EngramRequestError } from './zhiyuanEngramAdapter';

test('treats an unknown project as an empty recall branch instead of failing', async () => {
  const adapter = {
    recall: vi.fn(async () => {
      throw new EngramRequestError(
        404,
        'GET',
        '/search',
        'unknown_project',
        '{"code":"unknown_project"}',
      );
    }),
    recent: vi.fn(),
  };
  const repository = { getRecallMetadata: vi.fn(() => new Map()) };

  await expect(
    recallMemoryScope(repository as never, adapter as never, {
      query: '发票',
      projectId: 'workspace-without-records',
      scope: MemoryScope.Personal,
    }),
  ).resolves.toEqual([]);
  expect(adapter.recent).not.toHaveBeenCalled();
});

test('does not swallow other runtime failures as empty recall results', async () => {
  const adapter = {
    recall: vi.fn(async () => {
      throw new EngramRequestError(500, 'GET', '/search', 'internal_error', 'boom');
    }),
    recent: vi.fn(),
  };
  const repository = { getRecallMetadata: vi.fn(() => new Map()) };

  await expect(
    recallMemoryScope(repository as never, adapter as never, {
      query: '发票',
      projectId: 'workspace-a',
      scope: MemoryScope.Project,
    }),
  ).rejects.toThrow('HTTP 500');
});

test('deduplicates duplicate observation ids by keeping the newer updated_at revision', async () => {
  const adapter = {
    recall: vi.fn(async () => [
      { id: 10, title: 'DB', content: 'NEW v2', updated_at: '2026-12-02T00:00:00.000Z' },
      { id: 10, title: 'DB', content: 'STALE v1', updated_at: '2026-12-01T00:00:00.000Z' },
    ]),
    recent: vi.fn(),
  };
  const repository = {
    filterRecallableMemoryIds: vi.fn(() => new Set([10])),
    getRecallMetadata: vi.fn(() => new Map()),
  };

  const results = await recallMemoryScope(repository as never, adapter as never, {
    query: 'DB',
    projectId: 'workspace-a',
    scope: MemoryScope.Project,
  });
  expect(results).toHaveLength(1);
  expect(results[0]?.content).toBe('NEW v2');
});
