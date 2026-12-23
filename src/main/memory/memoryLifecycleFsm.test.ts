import { expect, test } from 'vitest';

import { MemoryLifecycleStatus } from '../../shared/memory';
import {
  ALLOWED_MEMORY_STATUS_TRANSITIONS,
  assertMemoryStatusTransition,
  canSupersedeMemoryId,
  canTransitionMemoryStatus,
  isTerminalMemoryStatus,
} from './memoryLifecycleFsm';

const ALL_STATUSES: readonly MemoryLifecycleStatus[] = [
  MemoryLifecycleStatus.Active,
  MemoryLifecycleStatus.NeedsReview,
  MemoryLifecycleStatus.Superseded,
  MemoryLifecycleStatus.Expired,
  MemoryLifecycleStatus.Archived,
  MemoryLifecycleStatus.Deleted,
];

const EXPECTED_EDGES: Readonly<Record<MemoryLifecycleStatus, readonly MemoryLifecycleStatus[]>> = {
  [MemoryLifecycleStatus.Active]: [
    MemoryLifecycleStatus.Archived,
    MemoryLifecycleStatus.Superseded,
    MemoryLifecycleStatus.Expired,
    MemoryLifecycleStatus.Deleted,
  ],
  [MemoryLifecycleStatus.Archived]: [MemoryLifecycleStatus.Active, MemoryLifecycleStatus.Deleted],
  [MemoryLifecycleStatus.Expired]: [MemoryLifecycleStatus.Active, MemoryLifecycleStatus.Deleted],
  [MemoryLifecycleStatus.Superseded]: [MemoryLifecycleStatus.Deleted],
  [MemoryLifecycleStatus.Deleted]: [],
  [MemoryLifecycleStatus.NeedsReview]: [],
};

test('transition table matches exact closed FSM edges for all 36 status pairs', () => {
  for (const from of ALL_STATUSES) {
    const allowed = new Set(EXPECTED_EDGES[from]);
    expect(ALLOWED_MEMORY_STATUS_TRANSITIONS[from]).toEqual(allowed);
    expect(isTerminalMemoryStatus(from)).toBe(from === MemoryLifecycleStatus.Deleted);
    for (const to of ALL_STATUSES) {
      const expected = allowed.has(to);
      expect(canTransitionMemoryStatus(from, to)).toBe(expected);
      if (expected) {
        expect(() => assertMemoryStatusTransition(from, to)).not.toThrow();
      } else {
        expect(() => assertMemoryStatusTransition(from, to)).toThrow(
          `Invalid memory lifecycle transition: ${from} -> ${to}.`,
        );
      }
    }
  }
  expect(canSupersedeMemoryId('link-a', 'link-a')).toBe(false);
  expect(canSupersedeMemoryId('link-b', 'link-a')).toBe(true);
  expect(canSupersedeMemoryId(undefined, 'link-a')).toBe(true);
});

type TraceEvent =
  | { kind: 'archive' }
  | { kind: 'restore' }
  | { kind: 'expire' }
  | { kind: 'supersede'; replacementId: string }
  | { kind: 'delete' }
  | { kind: 'replay_confirm' };

interface TraceState {
  id: string;
  status: MemoryLifecycleStatus;
  supersededBy: string | null;
  everDeleted: boolean;
  everSuperseded: boolean;
}

function nextSeededInt(state: { seed: number }): number {
  // Deterministic Mulberry32 PRNG for reproducible randomized property traces.
  state.seed = (state.seed + 0x6d2b79f5) | 0;
  let value = Math.imul(state.seed ^ (state.seed >>> 15), 1 | state.seed);
  value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
  return ((value ^ (value >>> 14)) >>> 0) % 1000;
}

function sampleEvent(prng: { seed: number }, linkId: string, step: number): TraceEvent {
  const roll = nextSeededInt(prng) % 7;
  if (roll === 0) return { kind: 'archive' };
  if (roll === 1) return { kind: 'restore' };
  if (roll === 2) return { kind: 'expire' };
  if (roll === 3) return { kind: 'supersede', replacementId: linkId };
  if (roll === 4) return { kind: 'supersede', replacementId: `rep-${step}` };
  if (roll === 5) return { kind: 'delete' };
  return { kind: 'replay_confirm' };
}

function applyFsmEvent(state: TraceState, event: TraceEvent): TraceState {
  if (event.kind === 'replay_confirm') {
    // Replaying a confirm onto an already non-active link must never revive it.
    return state;
  }
  if (event.kind === 'delete') {
    if (isTerminalMemoryStatus(state.status)) return state;
    if (!canTransitionMemoryStatus(state.status, MemoryLifecycleStatus.Deleted)) return state;
    return {
      ...state,
      status: MemoryLifecycleStatus.Deleted,
      everDeleted: true,
    };
  }
  if (event.kind === 'supersede') {
    if (!canSupersedeMemoryId(event.replacementId, state.id)) return state;
    if (!canTransitionMemoryStatus(state.status, MemoryLifecycleStatus.Superseded)) return state;
    return {
      ...state,
      status: MemoryLifecycleStatus.Superseded,
      supersededBy: event.replacementId,
      everSuperseded: true,
    };
  }
  const target =
    event.kind === 'archive'
      ? MemoryLifecycleStatus.Archived
      : event.kind === 'restore'
        ? MemoryLifecycleStatus.Active
        : MemoryLifecycleStatus.Expired;
  if (!canTransitionMemoryStatus(state.status, target)) return state;
  return {
    ...state,
    status: target,
    supersededBy: target === MemoryLifecycleStatus.Active ? null : state.supersededBy,
  };
}

test('1,500 randomized traces hold NoResurrectionFromDeleted, NoResurrectionFromSuperseded, NoSelfSupersession, and MonotonicTerminalDeleted', () => {
  const TRACE_COUNT = 1_500;
  const prng = { seed: 0x51a7c0de };
  let totalSteps = 0;
  let reachedDeleted = 0;
  let reachedSuperseded = 0;
  let blockedSelfSupersessions = 0;

  for (let trace = 0; trace < TRACE_COUNT; trace += 1) {
    const linkId = `link-${trace}`;
    let state: TraceState = {
      id: linkId,
      status: MemoryLifecycleStatus.Active,
      supersededBy: null,
      everDeleted: false,
      everSuperseded: false,
    };
    const length = 18 + (nextSeededInt(prng) % 17);

    for (let step = 0; step < length; step += 1) {
      const event = sampleEvent(prng, linkId, step);
      if (event.kind === 'supersede' && event.replacementId === linkId) {
        blockedSelfSupersessions += 1;
      }
      const next = applyFsmEvent(state, event);
      totalSteps += 1;

      // Invariant 1: NoResurrectionFromDeleted
      if (state.everDeleted && next.status !== MemoryLifecycleStatus.Deleted) {
        throw new Error(`NoResurrectionFromDeleted violated at trace=${trace} step=${step}`);
      }
      // Invariant 2: NoResurrectionFromSuperseded
      if (
        state.everSuperseded &&
        (next.status === MemoryLifecycleStatus.Active ||
          next.status === MemoryLifecycleStatus.Archived)
      ) {
        throw new Error(`NoResurrectionFromSuperseded violated at trace=${trace} step=${step}`);
      }
      // Invariant 3: NoSelfSupersession
      if (next.supersededBy === next.id) {
        throw new Error(`NoSelfSupersession violated at trace=${trace} step=${step}`);
      }
      // Invariant 4: MonotonicTerminalDeleted
      if (
        isTerminalMemoryStatus(state.status) &&
        (!isTerminalMemoryStatus(next.status) || next.status !== MemoryLifecycleStatus.Deleted)
      ) {
        throw new Error(`MonotonicTerminalDeleted violated at trace=${trace} step=${step}`);
      }

      state = next;
    }

    if (state.everDeleted) reachedDeleted += 1;
    if (state.everSuperseded) reachedSuperseded += 1;
  }

  expect(totalSteps).toBeGreaterThan(30_000);
  expect(reachedDeleted).toBeGreaterThan(400);
  expect(reachedSuperseded).toBeGreaterThan(400);
  expect(blockedSelfSupersessions).toBeGreaterThan(1_000);
});
