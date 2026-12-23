/**
 * Closed finite state machine and pure helpers for Pi turn recovery.
 *
 * Keeps root-cause classification monotonic across overflow compaction failures
 * and bounds repeated `stopReason === 'length'` truncated tool-call loops.
 */

import { CoworkErrorKind, makeCoworkError, type CoworkError } from '../../../common/coworkError';
import { isPiEmptyStopResponse, isPiFinalResponse } from './piFinalResponse';
import { PiCompactionReason } from './piStreamConstants';
import { PiAssistantStopReason, PiContentBlockType } from './piToolConstants';

export const PiTurnRecoveryPhase = {
  Idle: 'idle',
  Streaming: 'streaming',
  Retrying: 'retrying',
  Compacting: 'compacting',
  Completed: 'completed',
  Failed: 'failed',
} as const;

export type PiTurnRecoveryPhase = (typeof PiTurnRecoveryPhase)[keyof typeof PiTurnRecoveryPhase];

export const PiTurnRecoveryEventType = {
  UserTurnStart: 'user_turn_start',
  AssistantMessage: 'assistant_message',
  AssistantError: 'assistant_error',
  AutoRetryStart: 'auto_retry_start',
  AutoRetryEnd: 'auto_retry_end',
  CompactionStart: 'compaction_start',
  CompactionEnd: 'compaction_end',
  AgentSettled: 'agent_settled',
} as const;

export type PiTurnRecoveryEventType =
  (typeof PiTurnRecoveryEventType)[keyof typeof PiTurnRecoveryEventType];

/** Allow one truncated tool-call turn to self-recover; trip on the 2nd consecutive truncation. */
export const MAX_CONSECUTIVE_TRUNCATED_TOOL_CALLS = 2;

export interface PiTurnRecoveryAssistantMessage {
  stopReason?: string;
  content?: unknown;
}

export interface PiTurnRecoveryState {
  phase: PiTurnRecoveryPhase;
  rootCause: CoworkError | null;
  consecutiveTruncatedToolCalls: number;
  compactionTrigger: CoworkErrorKind | null;
  lastAssistantStopReason?: string;
  hasValidFinalResponse: boolean;
}

export type PiTurnRecoveryEvent =
  | { type: typeof PiTurnRecoveryEventType.UserTurnStart }
  | {
      type: typeof PiTurnRecoveryEventType.AssistantMessage;
      message: PiTurnRecoveryAssistantMessage;
    }
  | {
      type: typeof PiTurnRecoveryEventType.AssistantError;
      error: CoworkError;
    }
  | { type: typeof PiTurnRecoveryEventType.AutoRetryStart }
  | {
      type: typeof PiTurnRecoveryEventType.AutoRetryEnd;
      success: boolean;
      finalError?: CoworkError;
    }
  | {
      type: typeof PiTurnRecoveryEventType.CompactionStart;
      reason?: string;
    }
  | {
      type: typeof PiTurnRecoveryEventType.CompactionEnd;
      reason?: string;
      aborted?: boolean;
      errorMessage?: string;
      classified?: CoworkError;
    }
  | { type: typeof PiTurnRecoveryEventType.AgentSettled };

export function createInitialPiTurnRecoveryState(): PiTurnRecoveryState {
  return {
    phase: PiTurnRecoveryPhase.Idle,
    rootCause: null,
    consecutiveTruncatedToolCalls: 0,
    compactionTrigger: null,
    lastAssistantStopReason: undefined,
    hasValidFinalResponse: false,
  };
}

function isTruncatedToolCallMessage(
  assistantMessage: PiTurnRecoveryAssistantMessage | undefined,
): boolean {
  if (!assistantMessage || assistantMessage.stopReason !== PiAssistantStopReason.Length) {
    return false;
  }
  return (
    Array.isArray(assistantMessage.content) &&
    assistantMessage.content.some(
      block =>
        typeof block === 'object' &&
        block !== null &&
        (block as { type?: unknown }).type === PiContentBlockType.ToolCall,
    )
  );
}

export function evaluateTruncatedToolCallStreak(
  currentStreak: number,
  assistantMessage: PiTurnRecoveryAssistantMessage | undefined,
): { nextStreak: number; shouldTripBreaker: boolean } {
  const safeStreak = Number.isFinite(currentStreak) ? Math.max(0, Math.floor(currentStreak)) : 0;
  if (!isTruncatedToolCallMessage(assistantMessage)) {
    return { nextStreak: 0, shouldTripBreaker: false };
  }
  const nextStreak = Math.min(MAX_CONSECUTIVE_TRUNCATED_TOOL_CALLS, safeStreak + 1);
  return {
    nextStreak,
    shouldTripBreaker: nextStreak >= MAX_CONSECUTIVE_TRUNCATED_TOOL_CALLS,
  };
}

export function resolvePiCompactionFailureError(params: {
  priorError: CoworkError | null | undefined;
  lastAssistantStopReason?: string;
  compactionReason?: string;
  errorMessage: string;
  classified: CoworkError;
}): CoworkError {
  const { priorError, lastAssistantStopReason, compactionReason, errorMessage, classified } =
    params;
  if (classified.kind !== CoworkErrorKind.Unknown) {
    return classified;
  }
  if (compactionReason === PiCompactionReason.Overflow) {
    if (lastAssistantStopReason === PiAssistantStopReason.Length) {
      return makeCoworkError(CoworkErrorKind.OutputTruncated, errorMessage);
    }
    if (priorError && priorError.kind !== CoworkErrorKind.Unknown) {
      return makeCoworkError(priorError.kind, errorMessage);
    }
  }
  return classified;
}

function preserveKnownRootCause(
  priorError: CoworkError | null,
  candidate: CoworkError,
): CoworkError {
  if (
    candidate.kind === CoworkErrorKind.Unknown &&
    priorError &&
    priorError.kind !== CoworkErrorKind.Unknown
  ) {
    return makeCoworkError(priorError.kind, candidate.message);
  }
  return candidate;
}

function isTerminalPhase(phase: PiTurnRecoveryPhase): boolean {
  return phase === PiTurnRecoveryPhase.Completed || phase === PiTurnRecoveryPhase.Failed;
}

export function reducePiTurnRecovery(
  state: PiTurnRecoveryState,
  event: PiTurnRecoveryEvent,
): PiTurnRecoveryState {
  if (event.type === PiTurnRecoveryEventType.UserTurnStart) {
    return {
      phase: PiTurnRecoveryPhase.Streaming,
      rootCause: null,
      consecutiveTruncatedToolCalls: 0,
      compactionTrigger: null,
      lastAssistantStopReason: undefined,
      hasValidFinalResponse: false,
    };
  }

  // Terminal states hold until a new user turn resets the FSM.
  if (isTerminalPhase(state.phase)) {
    return state;
  }

  switch (event.type) {
    case PiTurnRecoveryEventType.AssistantError:
      return {
        ...state,
        phase: PiTurnRecoveryPhase.Streaming,
        rootCause: preserveKnownRootCause(state.rootCause, event.error),
        consecutiveTruncatedToolCalls: 0,
        lastAssistantStopReason: PiAssistantStopReason.Error,
        hasValidFinalResponse: false,
      };

    case PiTurnRecoveryEventType.AssistantMessage: {
      const { message } = event;
      if (message.stopReason === PiAssistantStopReason.Error) {
        return {
          ...state,
          phase: PiTurnRecoveryPhase.Streaming,
          rootCause:
            state.rootCause ?? makeCoworkError(CoworkErrorKind.Unknown, 'Assistant turn failed'),
          consecutiveTruncatedToolCalls: 0,
          lastAssistantStopReason: PiAssistantStopReason.Error,
          hasValidFinalResponse: false,
        };
      }
      if (message.stopReason === PiAssistantStopReason.Aborted) {
        return {
          ...state,
          phase: PiTurnRecoveryPhase.Streaming,
          rootCause:
            state.rootCause ??
            makeCoworkError(CoworkErrorKind.StreamInterrupted, 'Assistant turn aborted'),
          consecutiveTruncatedToolCalls: 0,
          lastAssistantStopReason: PiAssistantStopReason.Aborted,
          hasValidFinalResponse: false,
        };
      }
      const { nextStreak, shouldTripBreaker } = evaluateTruncatedToolCallStreak(
        state.consecutiveTruncatedToolCalls,
        message,
      );
      if (shouldTripBreaker) {
        return {
          ...state,
          phase: PiTurnRecoveryPhase.Failed,
          rootCause: makeCoworkError(
            CoworkErrorKind.OutputTruncated,
            'Repeated truncated tool calls exceeded recovery limit',
          ),
          consecutiveTruncatedToolCalls: nextStreak,
          compactionTrigger: null,
          lastAssistantStopReason: message.stopReason,
          hasValidFinalResponse: false,
        };
      }
      if (message.stopReason === PiAssistantStopReason.Length) {
        return {
          ...state,
          phase: PiTurnRecoveryPhase.Streaming,
          rootCause: makeCoworkError(
            CoworkErrorKind.OutputTruncated,
            'Assistant output reached maximum length',
          ),
          consecutiveTruncatedToolCalls: nextStreak,
          lastAssistantStopReason: PiAssistantStopReason.Length,
          hasValidFinalResponse: false,
        };
      }
      if (isPiFinalResponse(message)) {
        return {
          ...state,
          phase: PiTurnRecoveryPhase.Streaming,
          rootCause: null,
          consecutiveTruncatedToolCalls: 0,
          compactionTrigger: null,
          lastAssistantStopReason: message.stopReason,
          hasValidFinalResponse: true,
        };
      }
      if (isPiEmptyStopResponse(message)) {
        return {
          ...state,
          phase: PiTurnRecoveryPhase.Streaming,
          rootCause: makeCoworkError(CoworkErrorKind.EmptyResponse, 'Assistant returned no text'),
          consecutiveTruncatedToolCalls: 0,
          lastAssistantStopReason: message.stopReason,
          hasValidFinalResponse: false,
        };
      }
      return {
        ...state,
        phase: PiTurnRecoveryPhase.Streaming,
        rootCause: null,
        consecutiveTruncatedToolCalls: 0,
        lastAssistantStopReason: message.stopReason,
        hasValidFinalResponse: false,
      };
    }

    case PiTurnRecoveryEventType.AutoRetryStart:
      return {
        ...state,
        phase: PiTurnRecoveryPhase.Retrying,
      };

    case PiTurnRecoveryEventType.AutoRetryEnd:
      if (event.success) {
        return {
          ...state,
          phase: PiTurnRecoveryPhase.Streaming,
          rootCause: null,
        };
      }
      return {
        ...state,
        phase: PiTurnRecoveryPhase.Failed,
        rootCause: event.finalError
          ? preserveKnownRootCause(state.rootCause, event.finalError)
          : (state.rootCause ?? makeCoworkError(CoworkErrorKind.Unknown, 'Auto-retry exhausted')),
        compactionTrigger: null,
        hasValidFinalResponse: false,
      };

    case PiTurnRecoveryEventType.CompactionStart: {
      const trigger =
        state.rootCause?.kind && state.rootCause.kind !== CoworkErrorKind.Unknown
          ? state.rootCause.kind
          : state.lastAssistantStopReason === PiAssistantStopReason.Length
            ? CoworkErrorKind.OutputTruncated
            : null;
      return {
        ...state,
        phase: PiTurnRecoveryPhase.Compacting,
        compactionTrigger: trigger,
      };
    }

    case PiTurnRecoveryEventType.CompactionEnd: {
      if (
        event.errorMessage &&
        !event.aborted &&
        event.reason !== PiCompactionReason.Manual &&
        !state.hasValidFinalResponse
      ) {
        const classified =
          event.classified ?? makeCoworkError(CoworkErrorKind.Unknown, event.errorMessage);
        const priorError =
          state.rootCause ??
          (state.compactionTrigger
            ? makeCoworkError(state.compactionTrigger, event.errorMessage)
            : null);
        const resolved = resolvePiCompactionFailureError({
          priorError,
          lastAssistantStopReason: state.lastAssistantStopReason,
          compactionReason: event.reason,
          errorMessage: event.errorMessage,
          classified,
        });
        return {
          ...state,
          phase: PiTurnRecoveryPhase.Failed,
          rootCause: preserveKnownRootCause(priorError, resolved),
          compactionTrigger: null,
          hasValidFinalResponse: false,
        };
      }
      return {
        ...state,
        phase: PiTurnRecoveryPhase.Streaming,
        compactionTrigger: null,
      };
    }

    case PiTurnRecoveryEventType.AgentSettled: {
      if (state.rootCause !== null) {
        return {
          ...state,
          phase: PiTurnRecoveryPhase.Failed,
          compactionTrigger: null,
        };
      }
      if (!state.hasValidFinalResponse) {
        return {
          ...state,
          phase: PiTurnRecoveryPhase.Failed,
          rootCause: makeCoworkError(
            CoworkErrorKind.StreamInterrupted,
            'Turn settled without a valid final response',
          ),
          compactionTrigger: null,
        };
      }
      return {
        ...state,
        phase: PiTurnRecoveryPhase.Completed,
        consecutiveTruncatedToolCalls: 0,
        compactionTrigger: null,
      };
    }
  }
}
