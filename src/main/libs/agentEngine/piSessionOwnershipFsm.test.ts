import { describe, expect, test } from 'vitest';

import { WorkbenchApprovalMode } from '../../../shared/workbenchTask';
import {
  canAcceptContinue,
  canAcceptPatch,
  canAcceptQueueAdmission,
  createInitialSessionQueueOwnershipState,
  isSessionBusyForOwnership,
  PiContinueRejectReason,
  PiPatchRejectReason,
  PiQueueAdmissionKind,
  PiQueueRejectReason,
  PiSessionOwnershipEventType,
  PiSessionOwnershipPhase,
  PiSessionTerminalOutcome,
  reduceSessionQueueOwnership,
  resolveContinuedApprovalMode,
  type PiSessionOwnershipEvent,
  type PiSessionQueueOwnershipState,
} from './piSessionOwnershipFsm';

const VALID_PHASES = new Set<string>(Object.values(PiSessionOwnershipPhase));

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

const APPROVAL_MODES: readonly (WorkbenchApprovalMode | undefined)[] = [
  undefined,
  WorkbenchApprovalMode.Ask,
  WorkbenchApprovalMode.Auto,
  WorkbenchApprovalMode.AllowAll,
];

function generateRandomEvent(rng: () => number): PiSessionOwnershipEvent {
  const roll = rng();
  if (roll < 0.14) {
    const unattended = rng() < 0.35;
    const explicitApprovalMode = unattended
      ? WorkbenchApprovalMode.AllowAll
      : pick(rng, APPROVAL_MODES);
    return {
      type: PiSessionOwnershipEventType.BeginContinue,
      unattended,
      explicitApprovalMode,
    };
  }
  if (roll < 0.2) return { type: PiSessionOwnershipEventType.BeginRevalidate };
  if (roll < 0.24) return { type: PiSessionOwnershipEventType.RevalidateFailed };
  if (roll < 0.34) return { type: PiSessionOwnershipEventType.BeginRun };
  if (roll < 0.44) return { type: PiSessionOwnershipEventType.EnqueueFollowUp };
  if (roll < 0.51) return { type: PiSessionOwnershipEventType.EnqueueSteer };
  if (roll < 0.57) return { type: PiSessionOwnershipEventType.DrainFollowUp };
  if (roll < 0.61) return { type: PiSessionOwnershipEventType.DrainSteer };
  if (roll < 0.67) return { type: PiSessionOwnershipEventType.BeginInteraction };
  if (roll < 0.72) return { type: PiSessionOwnershipEventType.EndInteraction };
  if (roll < 0.78) {
    return {
      type: PiSessionOwnershipEventType.PatchModel,
      modelId: pick(rng, ['model-a', 'model-b', 'model-c']),
    };
  }
  if (roll < 0.84) return { type: PiSessionOwnershipEventType.TurnFailure };
  if (roll < 0.9) return { type: PiSessionOwnershipEventType.TurnSettledComplete };
  if (roll < 0.94) return { type: PiSessionOwnershipEventType.TurnSettledFailed };
  if (roll < 0.97) return { type: PiSessionOwnershipEventType.EnqueueControlAction };
  if (roll < 0.99) return { type: PiSessionOwnershipEventType.StopSession };
  return { type: PiSessionOwnershipEventType.DisposeSession };
}

function assertInvariants(
  prev: PiSessionQueueOwnershipState,
  event: PiSessionOwnershipEvent,
  next: PiSessionQueueOwnershipState,
  traceIndex: number,
  stepIndex: number,
): void {
  const ctx = `trace=${traceIndex} step=${stepIndex} event=${event.type}`;

  expect(VALID_PHASES.has(next.phase), `${ctx}: invalid phase ${next.phase}`).toBe(true);

  // 1. SingleActiveOwner: at most one active owner, and 0 when idle/stopping/disposed.
  expect(next.activeOwners, `${ctx}: activeOwners out of bounds`).toBeLessThanOrEqual(1);
  if (
    next.phase === PiSessionOwnershipPhase.Idle ||
    next.phase === PiSessionOwnershipPhase.Stopping ||
    next.phase === PiSessionOwnershipPhase.Disposed
  ) {
    expect(next.activeOwners, `${ctx}: non-idle owner count`).toBe(0);
  } else {
    expect(next.activeOwners, `${ctx}: active phase must hold single owner`).toBe(1);
  }

  // 2. NoDualTerminalOutcome: a turn never emits two terminal outcomes.
  expect(next.dualTerminalOutcome, `${ctx}: dual terminal outcome`).toBe(false);
  expect(next.terminalCountThisTurn, `${ctx}: >1 terminal outcomes`).toBeLessThanOrEqual(1);

  // 3. NoStuckQueueWhenIdle: idle/stopping/disposed sessions never hold queued follow-ups/steers/interactions/turnFailed.
  if (
    next.phase === PiSessionOwnershipPhase.Idle ||
    next.phase === PiSessionOwnershipPhase.Stopping ||
    next.phase === PiSessionOwnershipPhase.Disposed
  ) {
    expect(next.queuedFollowUps, `${ctx}: stuck queuedFollowUps`).toBe(0);
    expect(next.queuedSteers, `${ctx}: stuck queuedSteers`).toBe(0);
    expect(next.pendingInteractions, `${ctx}: stuck pendingInteractions`).toBe(0);
    expect(next.turnFailed, `${ctx}: stale turnFailed when idle`).toBe(false);
  }
  if (next.turnFailed) {
    expect(next.queuedFollowUps, `${ctx}: follow-ups not cleared on turnFailed`).toBe(0);
    expect(next.queuedSteers, `${ctx}: steers not cleared on turnFailed`).toBe(0);
  }

  // 4. NoUnattendedAllowAllLeak: exiting unattended without explicit approvalMode never keeps AllowAll.
  expect(next.allowAllLeaked, `${ctx}: unattended AllowAll leaked`).toBe(false);
  if (
    event.type === PiSessionOwnershipEventType.BeginContinue &&
    prev.phase === PiSessionOwnershipPhase.Idle &&
    prev.unattended &&
    !event.unattended &&
    event.explicitApprovalMode === undefined
  ) {
    expect(next.approvalMode, `${ctx}: foreground turn inherited unattended AllowAll`).not.toBe(
      WorkbenchApprovalMode.AllowAll,
    );
  }

  // 5. NoMutationAfterStop: stopping/disposed sessions ignore patchModel, continue, and queue admissions.
  expect(next.mutatedAfterStop, `${ctx}: mutated after stop`).toBe(false);
  if (
    prev.phase === PiSessionOwnershipPhase.Stopping ||
    prev.phase === PiSessionOwnershipPhase.Disposed
  ) {
    if (event.type === PiSessionOwnershipEventType.PatchModel) {
      expect(next.modelId, `${ctx}: model mutated after stop`).toBe(prev.modelId);
    }
    if (
      event.type === PiSessionOwnershipEventType.BeginContinue ||
      event.type === PiSessionOwnershipEventType.EnqueueFollowUp ||
      event.type === PiSessionOwnershipEventType.EnqueueSteer
    ) {
      expect(next, `${ctx}: state mutated after stop/dispose`).toEqual(prev);
    }
  }
}

describe('piSessionOwnershipFsm', () => {
  test('model-based randomized trace conformance across 1,500 deterministic seeded sequences', () => {
    const rng = createSeededRng(0x20261224);
    let totalSteps = 0;
    let completedTurns = 0;
    let failedTurns = 0;
    let stoppedSessions = 0;
    let unattendedExits = 0;
    let patchedModels = 0;

    for (let trace = 0; trace < 1500; trace++) {
      let state = createInitialSessionQueueOwnershipState();
      const length = 15 + Math.floor(rng() * 30);
      for (let step = 0; step < length; step++) {
        const event = generateRandomEvent(rng);
        const next = reduceSessionQueueOwnership(state, event);
        assertInvariants(state, event, next, trace, step);
        if (
          state.phase === PiSessionOwnershipPhase.Running &&
          next.terminalOutcome === PiSessionTerminalOutcome.Completed
        ) {
          completedTurns += 1;
        }
        if (
          state.phase !== PiSessionOwnershipPhase.Idle &&
          next.phase === PiSessionOwnershipPhase.Idle &&
          next.terminalOutcome === PiSessionTerminalOutcome.Failed
        ) {
          failedTurns += 1;
        }
        if (
          state.phase !== PiSessionOwnershipPhase.Stopping &&
          next.phase === PiSessionOwnershipPhase.Stopping
        ) {
          stoppedSessions += 1;
        }
        if (
          event.type === PiSessionOwnershipEventType.BeginContinue &&
          state.phase === PiSessionOwnershipPhase.Idle &&
          state.unattended &&
          !event.unattended &&
          event.explicitApprovalMode === undefined
        ) {
          unattendedExits += 1;
        }
        if (
          event.type === PiSessionOwnershipEventType.PatchModel &&
          next.modelId !== state.modelId
        ) {
          patchedModels += 1;
        }
        state = next;
        totalSteps += 1;
      }
    }

    expect(totalSteps).toBeGreaterThan(35_000);
    expect(completedTurns).toBeGreaterThan(100);
    expect(failedTurns).toBeGreaterThan(100);
    expect(stoppedSessions).toBeGreaterThan(200);
    expect(unattendedExits).toBeGreaterThan(30);
    expect(patchedModels).toBeGreaterThan(100);
  });

  test('guard helpers enforce mutual exclusion, patch safety, queue gates, and approval isolation', () => {
    expect(
      isSessionBusyForOwnership({
        initializing: false,
        hasActiveSession: true,
        aborted: false,
        isRunning: false,
        revalidatingModelScope: true,
        continuingSession: false,
      }),
    ).toBe(true);

    expect(
      canAcceptContinue({
        initializing: false,
        hasActiveSession: true,
        aborted: false,
        isRunning: false,
        revalidatingModelScope: false,
        continuingSession: true,
        isCompacting: false,
      }),
    ).toEqual({ allowed: false, reason: PiContinueRejectReason.Busy });

    expect(
      canAcceptContinue({
        initializing: false,
        hasActiveSession: true,
        aborted: false,
        isRunning: true,
        revalidatingModelScope: false,
        continuingSession: false,
        isCompacting: true,
      }),
    ).toEqual({ allowed: false, reason: PiContinueRejectReason.Compacting });

    expect(
      canAcceptPatch({
        hasActiveSession: true,
        aborted: false,
        isRunning: true,
        revalidatingModelScope: false,
        continuingSession: false,
        isCompacting: false,
        hasModelChange: true,
      }),
    ).toEqual({ allowed: false, reason: PiPatchRejectReason.Busy });

    expect(
      canAcceptPatch({
        hasActiveSession: true,
        aborted: true,
        isRunning: false,
        revalidatingModelScope: false,
        continuingSession: false,
        isCompacting: false,
        hasModelChange: true,
      }),
    ).toEqual({ allowed: false, reason: PiPatchRejectReason.Inactive });

    expect(
      canAcceptQueueAdmission({
        hasActiveSession: true,
        isWorkSession: true,
        isRunning: true,
        aborted: false,
        revalidatingModelScope: false,
        continuingSession: false,
        isCompacting: false,
        turnFailed: false,
        errorSurfaced: false,
        unattendedReserved: false,
        hasPendingInteraction: true,
        nativeStreaming: true,
        turnAgentStarted: true,
        kind: PiQueueAdmissionKind.Steer,
      }),
    ).toEqual({ allowed: false, reason: PiQueueRejectReason.PendingInteraction });

    expect(
      canAcceptQueueAdmission({
        hasActiveSession: true,
        isWorkSession: true,
        isRunning: true,
        aborted: false,
        revalidatingModelScope: false,
        continuingSession: false,
        isCompacting: false,
        turnFailed: false,
        errorSurfaced: false,
        unattendedReserved: false,
        hasPendingInteraction: false,
        nativeStreaming: false,
        turnAgentStarted: true,
        kind: PiQueueAdmissionKind.FollowUp,
      }),
    ).toEqual({ allowed: false, reason: PiQueueRejectReason.Settling });

    // Exiting unattended never leaks AllowAll; foreground AllowAll stays preserved.
    expect(
      resolveContinuedApprovalMode({
        previousApprovalMode: WorkbenchApprovalMode.AllowAll,
        previousUnattended: true,
        nextUnattended: false,
      }),
    ).toBe(WorkbenchApprovalMode.Ask);
    expect(
      resolveContinuedApprovalMode({
        previousApprovalMode: WorkbenchApprovalMode.AllowAll,
        previousUnattended: false,
        nextUnattended: false,
      }),
    ).toBe(WorkbenchApprovalMode.AllowAll);
    expect(
      resolveContinuedApprovalMode({
        previousApprovalMode: WorkbenchApprovalMode.AllowAll,
        previousUnattended: true,
        nextUnattended: false,
        explicitApprovalMode: WorkbenchApprovalMode.Auto,
      }),
    ).toBe(WorkbenchApprovalMode.Auto);
  });
});
