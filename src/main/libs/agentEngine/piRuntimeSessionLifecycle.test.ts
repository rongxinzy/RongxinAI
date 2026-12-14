import { expect, test, vi } from 'vitest';

import type { PiRuntimeAdapterHost } from './piRuntimeAdapterHost';
import { evictIdlePiRuntimeSessions } from './piRuntimeSessionLifecycle';
import type { ActivePiSession } from './piRuntimeSessionState';

function createIdleSession(sessionId: string, lastUsedAt: number): ActivePiSession {
  return {
    sessionId,
    isRunning: false,
    revalidatingModelScope: false,
    lastUsedAt,
    artifactRecorder: { pendingFinalCapture: null, dispose: vi.fn() },
  } as unknown as ActivePiSession;
}

test('evictIdlePiRuntimeSessions evicts oldest non-expired idle sessions beyond cap and clears permissions', () => {
  const activeSessions = new Map<string, ActivePiSession>();
  const now = 1_000_000;
  for (let i = 1; i <= 6; i++) {
    activeSessions.set(`s${i}`, createIdleSession(`s${i}`, now - (7 - i) * 1000));
  }
  const stopped: string[] = [];
  const clearedPermissions: string[] = [];
  const retainedSessionIds = new Set<string>();

  const host = {
    activeSessions,
    retainedSessionIds,
    queue: {
      hasPendingFollowUp: () => false,
      hasQueuedControlActions: () => false,
      resetNativeDispatch: vi.fn(),
    },
    stopNativeSession: (sessionId: string) => {
      stopped.push(sessionId);
    },
    clearToolPermissionsBySession: (sessionId: string) => {
      clearedPermissions.push(sessionId);
    },
    memoryInjectionDedup: { reset: vi.fn() },
    transcript: { clearThrottleStateBySession: vi.fn() },
  } as unknown as PiRuntimeAdapterHost;

  evictIdlePiRuntimeSessions(host, now);

  expect(stopped).toEqual(['s1', 's2']);
  expect(clearedPermissions).toEqual(['s1', 's2']);
  expect([...activeSessions.keys()]).toEqual(['s3', 's4', 's5', 's6']);
  expect([...retainedSessionIds]).toEqual(['s1', 's2']);
});
