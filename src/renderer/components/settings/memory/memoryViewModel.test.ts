import { expect, test } from 'vitest';

import {
  MemoryDeliveryStatus,
  MemoryKind,
  MemoryLifecycleStatus,
  MemoryScope,
  MemorySensitivity,
  MemorySourceKind,
  type ManagedMemoryRecord,
} from '../../../../shared/memory';
import { parseMemoryTimestamp } from '../../../../shared/memory/timestamps';
import { ManagedMemoryTab } from './constants';
import {
  collectMemorySourceSessionIds,
  countFailedSyncMemories,
  deriveMemoryTitle,
  getPendingCandidateMemories,
  getScopedActiveMemories,
  hasDistinctMemoryTitle,
} from './memoryViewModel';

function record(id: string, overrides: Partial<ManagedMemoryRecord> = {}): ManagedMemoryRecord {
  return {
    id,
    memoryId: 1,
    projectId: 'project-a',
    scope: MemoryScope.Project,
    sessionId: 'session-a',
    sourceKind: MemorySourceKind.Explicit,
    taskId: null,
    runId: null,
    artifactId: null,
    approvalId: null,
    status: MemoryLifecycleStatus.Active,
    title: `Title ${id}`,
    content: `Content ${id}`,
    kind: MemoryKind.Decision,
    topicKey: null,
    importance: 0.8,
    confidence: 0.9,
    sensitivity: MemorySensitivity.Normal,
    expiresAt: null,
    supersededBy: null,
    promotedFromLinkId: null,
    promotionSourceProjectId: null,
    promotionSourceSessionId: null,
    createdAt: '2026-08-18T01:00:00.000Z',
    updatedAt: '2026-08-18T01:00:00.000Z',
    deliveryStatus: MemoryDeliveryStatus.Completed,
    deliveryError: null,
    ...overrides,
  };
}

test('collects current and promotion source session ids without duplicates', () => {
  expect(
    collectMemorySourceSessionIds([
      record('first', { sessionId: 'session-a' }),
      record('second', {
        sessionId: 'session-a',
        promotionSourceSessionId: 'session-b',
      }),
    ]),
  ).toEqual(['session-a', 'session-b']);
});

test('counts only failed delivery records for inline retry banner', () => {
  expect(
    countFailedSyncMemories([
      record('ok', { deliveryStatus: MemoryDeliveryStatus.Completed }),
      record('pending', { deliveryStatus: MemoryDeliveryStatus.Pending }),
      record('failed', { deliveryStatus: MemoryDeliveryStatus.Failed }),
      record('none', { deliveryStatus: null }),
    ]),
  ).toBe(1);
});

test('extracts long-term review candidates newest first and excludes session summaries', () => {
  const records = [
    record('older', {
      scope: MemoryScope.Personal,
      status: MemoryLifecycleStatus.NeedsReview,
      updatedAt: '2026-08-17T01:00:00.000Z',
    }),
    record('newer', {
      scope: MemoryScope.Project,
      status: MemoryLifecycleStatus.NeedsReview,
      updatedAt: '2026-08-18T02:00:00.000Z',
    }),
    record('session-review', {
      scope: MemoryScope.Session,
      status: MemoryLifecycleStatus.NeedsReview,
    }),
    record('active', {
      scope: MemoryScope.Personal,
      status: MemoryLifecycleStatus.Active,
    }),
  ];

  expect(getPendingCandidateMemories(records).map(item => item.id)).toEqual(['newer', 'older']);
});

test('filters active memories by scope and query with UTC timestamp sorting', () => {
  expect(parseMemoryTimestamp('2026-09-09 11:14:18')).toBe(Date.parse('2026-09-09T11:14:18Z'));
  const records = [
    record('personal-match', {
      scope: MemoryScope.Personal,
      content: 'Prefer concise English comments',
      updatedAt: '2026-09-09 11:14:18',
    }),
    record('personal-older', {
      scope: MemoryScope.Personal,
      content: 'Prefer concise bullet points',
      updatedAt: '2026-09-09T11:10:34.000Z',
    }),
    record('personal-archived', {
      scope: MemoryScope.Personal,
      status: MemoryLifecycleStatus.Archived,
      content: 'Concise archived item',
    }),
    record('project-active', {
      scope: MemoryScope.Project,
      content: 'Concise project convention',
    }),
  ];

  expect(
    getScopedActiveMemories(records, ManagedMemoryTab.Personal, 'CONCISE').map(i => i.id),
  ).toEqual(['personal-match', 'personal-older']);
  expect(getScopedActiveMemories(records, ManagedMemoryTab.Project, '').map(i => i.id)).toEqual([
    'project-active',
  ]);
});

test('derives clean titles when blank and avoids duplicating auto-derived titles', () => {
  expect(deriveMemoryTitle('Custom title', 'Body content')).toBe('Custom title');
  expect(deriveMemoryTitle('  ', 'Keep answers brief\nSecond line')).toBe('Keep answers brief');
  const longContent =
    'Always use TypeScript strict mode and prefer composition over inheritance across all modules';
  const derived = deriveMemoryTitle('', longContent);
  expect(derived.endsWith('…')).toBe(true);
  expect(derived.length).toBeLessThanOrEqual(48);

  expect(hasDistinctMemoryTitle(record('auto', { title: derived, content: longContent }))).toBe(
    false,
  );
  expect(
    hasDistinctMemoryTitle(record('same', { title: 'Short note', content: 'Short note' })),
  ).toBe(false);
  expect(
    hasDistinctMemoryTitle(record('distinct', { title: 'Coding style', content: 'Use 2 spaces' })),
  ).toBe(true);
});
