import { describe, expect, test } from 'vitest';

import { CoworkErrorKind, makeCoworkError } from '../../../common/coworkError';
import { PiCompactionReason } from './piStreamConstants';
import { PiAssistantStopReason, PiContentBlockType } from './piToolConstants';
import {
  createInitialPiTurnRecoveryState,
  evaluateTruncatedToolCallStreak,
  MAX_CONSECUTIVE_TRUNCATED_TOOL_CALLS,
  PiTurnRecoveryEventType,
  PiTurnRecoveryPhase,
  reducePiTurnRecovery,
  resolvePiCompactionFailureError,
  type PiTurnRecoveryEvent,
  type PiTurnRecoveryState,
} from './piTurnRecoveryFsm';

const VALID_PHASES = new Set<string>(Object.values(PiTurnRecoveryPhase));

const PROTECTED_ROOT_CAUSES = new Set<CoworkErrorKind>([
  CoworkErrorKind.InputTooLong,
  CoworkErrorKind.OutputTruncated,
  CoworkErrorKind.AuthExpired,
  CoworkErrorKind.BudgetExceeded,
]);

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

const KNOWN_ERROR_KINDS: readonly CoworkErrorKind[] = [
  CoworkErrorKind.InputTooLong,
  CoworkErrorKind.OutputTruncated,
  CoworkErrorKind.AuthExpired,
  CoworkErrorKind.BudgetExceeded,
  CoworkErrorKind.RateLimited,
  CoworkErrorKind.ServerError,
  CoworkErrorKind.StreamInterrupted,
  CoworkErrorKind.Unknown,
];

function generateRandomEvent(rng: () => number): PiTurnRecoveryEvent {
  const roll = rng();
  if (roll < 0.08) {
    return { type: PiTurnRecoveryEventType.UserTurnStart };
  }
  if (roll < 0.22) {
    const kind = pick(rng, KNOWN_ERROR_KINDS);
    return {
      type: PiTurnRecoveryEventType.AssistantError,
      error: makeCoworkError(kind, `synthetic-${kind}`),
    };
  }
  if (roll < 0.56) {
    const variant = pick(rng, [
      'valid_stop',
      'empty_stop',
      'tool_use',
      'truncated_tool',
      'truncated_text',
      'aborted',
      'error',
    ] as const);
    switch (variant) {
      case 'valid_stop':
        return {
          type: PiTurnRecoveryEventType.AssistantMessage,
          message: {
            stopReason: PiAssistantStopReason.Stop,
            content: [{ type: PiContentBlockType.Text, text: 'Completed answer.' }],
          },
        };
      case 'empty_stop':
        return {
          type: PiTurnRecoveryEventType.AssistantMessage,
          message: { stopReason: PiAssistantStopReason.Stop, content: [] },
        };
      case 'tool_use':
        return {
          type: PiTurnRecoveryEventType.AssistantMessage,
          message: {
            stopReason: PiAssistantStopReason.ToolUse,
            content: [{ type: PiContentBlockType.ToolCall, id: 'tc-1', name: 'read' }],
          },
        };
      case 'truncated_tool':
        return {
          type: PiTurnRecoveryEventType.AssistantMessage,
          message: {
            stopReason: PiAssistantStopReason.Length,
            content: [{ type: PiContentBlockType.ToolCall, id: 'tc-cut', name: 'write' }],
          },
        };
      case 'truncated_text':
        return {
          type: PiTurnRecoveryEventType.AssistantMessage,
          message: {
            stopReason: PiAssistantStopReason.Length,
            content: [{ type: PiContentBlockType.Text, text: 'Truncated reply...' }],
          },
        };
      case 'aborted':
        return {
          type: PiTurnRecoveryEventType.AssistantMessage,
          message: { stopReason: PiAssistantStopReason.Aborted, content: [] },
        };
      case 'error':
        return {
          type: PiTurnRecoveryEventType.AssistantMessage,
          message: { stopReason: PiAssistantStopReason.Error, content: [] },
        };
    }
  }
  if (roll < 0.64) {
    return { type: PiTurnRecoveryEventType.AutoRetryStart };
  }
  if (roll < 0.72) {
    const success = rng() < 0.5;
    const kind = pick(rng, KNOWN_ERROR_KINDS);
    return {
      type: PiTurnRecoveryEventType.AutoRetryEnd,
      success,
      ...(success ? {} : { finalError: makeCoworkError(kind, `retry-final-${kind}`) }),
    };
  }
  if (roll < 0.8) {
    return {
      type: PiTurnRecoveryEventType.CompactionStart,
      reason: pick(rng, [
        PiCompactionReason.Overflow,
        PiCompactionReason.Threshold,
        PiCompactionReason.Manual,
      ]),
    };
  }
  if (roll < 0.91) {
    const failed = rng() < 0.7;
    const kind = pick(rng, [
      CoworkErrorKind.Unknown,
      CoworkErrorKind.Unknown,
      CoworkErrorKind.AuthExpired,
      CoworkErrorKind.RateLimited,
    ]);
    return {
      type: PiTurnRecoveryEventType.CompactionEnd,
      reason: pick(rng, [
        PiCompactionReason.Overflow,
        PiCompactionReason.Threshold,
        PiCompactionReason.Manual,
      ]),
      aborted: !failed && rng() < 0.3,
      ...(failed
        ? {
            errorMessage: `compaction-err-${kind}`,
            classified: makeCoworkError(kind, `compaction-err-${kind}`),
          }
        : {}),
    };
  }
  return { type: PiTurnRecoveryEventType.AgentSettled };
}

function assertInvariants(
  prev: PiTurnRecoveryState,
  event: PiTurnRecoveryEvent,
  next: PiTurnRecoveryState,
  traceIndex: number,
  stepIndex: number,
): void {
  const ctx = `trace=${traceIndex} step=${stepIndex} event=${event.type}`;

  // 1. Valid phase & non-negative counters.
  expect(VALID_PHASES.has(next.phase), `${ctx}: invalid phase ${next.phase}`).toBe(true);
  expect(next.consecutiveTruncatedToolCalls, `${ctx}: negative streak`).toBeGreaterThanOrEqual(0);

  // 2. Bounded termination: streak never exceeds MAX_CONSECUTIVE_TRUNCATED_TOOL_CALLS.
  expect(next.consecutiveTruncatedToolCalls, `${ctx}: streak exceeded ceiling`).toBeLessThanOrEqual(
    MAX_CONSECUTIVE_TRUNCATED_TOOL_CALLS,
  );
  if (next.consecutiveTruncatedToolCalls === MAX_CONSECUTIVE_TRUNCATED_TOOL_CALLS) {
    expect(next.phase, `${ctx}: breaker must fail at ceiling`).toBe(PiTurnRecoveryPhase.Failed);
    expect(next.rootCause?.kind, `${ctx}: breaker root cause`).toBe(
      CoworkErrorKind.OutputTruncated,
    );
  }

  // 3. NoFalseComplete: never completed after unhandled error or invalid final reply.
  if (next.phase === PiTurnRecoveryPhase.Completed) {
    expect(next.rootCause, `${ctx}: completed with rootCause`).toBeNull();
    expect(prev.phase, `${ctx}: completed from failed`).not.toBe(PiTurnRecoveryPhase.Failed);
    expect(prev.rootCause, `${ctx}: completed with prior unhandled error`).toBeNull();
    expect(prev.hasValidFinalResponse, `${ctx}: completed without valid final reply`).toBe(true);
  }

  // 4. RootCauseMonotonicity: protected root causes never degrade to Unknown on compaction failure.
  if (
    event.type === PiTurnRecoveryEventType.CompactionEnd &&
    event.errorMessage &&
    !event.aborted &&
    event.reason !== PiCompactionReason.Manual &&
    prev.rootCause &&
    PROTECTED_ROOT_CAUSES.has(prev.rootCause.kind)
  ) {
    expect(next.rootCause?.kind, `${ctx}: root cause degraded to Unknown`).not.toBe(
      CoworkErrorKind.Unknown,
    );
  }

  // 5. Clean reset on new turn.
  if (event.type === PiTurnRecoveryEventType.UserTurnStart) {
    expect(next, `${ctx}: dirty reset on new turn`).toEqual({
      phase: PiTurnRecoveryPhase.Streaming,
      rootCause: null,
      consecutiveTruncatedToolCalls: 0,
      compactionTrigger: null,
      lastAssistantStopReason: undefined,
      hasValidFinalResponse: false,
    });
  }
}

describe('piTurnRecoveryFsm', () => {
  test('model-based randomized trace conformance across 1,500 deterministic seeded sequences', () => {
    const rng = createSeededRng(0x20261223);
    let totalSteps = 0;
    let breakerTrips = 0;
    let completedTurns = 0;
    let preservedOverflows = 0;

    for (let trace = 0; trace < 1500; trace++) {
      let state = createInitialPiTurnRecoveryState();
      const length = 10 + Math.floor(rng() * 25);
      for (let step = 0; step < length; step++) {
        const event = generateRandomEvent(rng);
        const next = reducePiTurnRecovery(state, event);
        assertInvariants(state, event, next, trace, step);
        if (
          state.phase !== PiTurnRecoveryPhase.Failed &&
          next.phase === PiTurnRecoveryPhase.Failed &&
          next.consecutiveTruncatedToolCalls === MAX_CONSECUTIVE_TRUNCATED_TOOL_CALLS
        ) {
          breakerTrips += 1;
        }
        if (
          state.phase !== PiTurnRecoveryPhase.Completed &&
          next.phase === PiTurnRecoveryPhase.Completed
        ) {
          completedTurns += 1;
        }
        if (
          event.type === PiTurnRecoveryEventType.CompactionEnd &&
          event.reason === PiCompactionReason.Overflow &&
          event.errorMessage &&
          event.classified?.kind === CoworkErrorKind.Unknown &&
          state.rootCause?.kind === CoworkErrorKind.InputTooLong &&
          next.rootCause?.kind === CoworkErrorKind.InputTooLong
        ) {
          preservedOverflows += 1;
        }
        state = next;
        totalSteps += 1;
      }
    }

    expect(totalSteps).toBeGreaterThan(25_000);
    expect(breakerTrips).toBeGreaterThan(20);
    expect(completedTurns).toBeGreaterThan(50);
    expect(preservedOverflows).toBeGreaterThan(10);
  });

  test('resolvePiCompactionFailureError preserves specific kinds, length fallback, and prior root cause', () => {
    const specific = resolvePiCompactionFailureError({
      priorError: makeCoworkError(CoworkErrorKind.InputTooLong, 'overflow'),
      lastAssistantStopReason: PiAssistantStopReason.Length,
      compactionReason: PiCompactionReason.Overflow,
      errorMessage: '401 unauthorized',
      classified: makeCoworkError(CoworkErrorKind.AuthExpired, '401 unauthorized'),
    });
    expect(specific.kind).toBe(CoworkErrorKind.AuthExpired);

    const lengthFallback = resolvePiCompactionFailureError({
      priorError: null,
      lastAssistantStopReason: PiAssistantStopReason.Length,
      compactionReason: PiCompactionReason.Overflow,
      errorMessage: 'Auto-recovery failed',
      classified: makeCoworkError(CoworkErrorKind.Unknown, 'Auto-recovery failed'),
    });
    expect(lengthFallback.kind).toBe(CoworkErrorKind.OutputTruncated);

    const priorInputTooLong = resolvePiCompactionFailureError({
      priorError: makeCoworkError(CoworkErrorKind.InputTooLong, 'maximum context length'),
      lastAssistantStopReason: PiAssistantStopReason.Error,
      compactionReason: PiCompactionReason.Overflow,
      errorMessage: 'Summary instructions leave no room for source text in the model context',
      classified: makeCoworkError(
        CoworkErrorKind.Unknown,
        'Summary instructions leave no room for source text in the model context',
      ),
    });
    expect(priorInputTooLong.kind).toBe(CoworkErrorKind.InputTooLong);

    const nonOverflow = resolvePiCompactionFailureError({
      priorError: makeCoworkError(CoworkErrorKind.InputTooLong, 'overflow'),
      lastAssistantStopReason: PiAssistantStopReason.Error,
      compactionReason: PiCompactionReason.Threshold,
      errorMessage: 'opaque error',
      classified: makeCoworkError(CoworkErrorKind.Unknown, 'opaque error'),
    });
    expect(nonOverflow.kind).toBe(CoworkErrorKind.Unknown);
  });

  test('evaluateTruncatedToolCallStreak allows 1 self-recovery and trips on 2nd consecutive truncation', () => {
    const truncatedTool = {
      stopReason: PiAssistantStopReason.Length,
      content: [{ type: PiContentBlockType.ToolCall, id: 'tc-1', name: 'write' }],
    };
    const truncatedText = {
      stopReason: PiAssistantStopReason.Length,
      content: [{ type: PiContentBlockType.Text, text: 'half sentence' }],
    };
    const validStop = {
      stopReason: PiAssistantStopReason.Stop,
      content: [{ type: PiContentBlockType.Text, text: 'done' }],
    };

    const first = evaluateTruncatedToolCallStreak(0, truncatedTool);
    expect(first).toEqual({ nextStreak: 1, shouldTripBreaker: false });

    const second = evaluateTruncatedToolCallStreak(first.nextStreak, truncatedTool);
    expect(second).toEqual({ nextStreak: 2, shouldTripBreaker: true });

    // Non-tool length stop or valid stop resets the streak.
    expect(evaluateTruncatedToolCallStreak(1, truncatedText)).toEqual({
      nextStreak: 0,
      shouldTripBreaker: false,
    });
    expect(evaluateTruncatedToolCallStreak(1, validStop)).toEqual({
      nextStreak: 0,
      shouldTripBreaker: false,
    });
  });
});
