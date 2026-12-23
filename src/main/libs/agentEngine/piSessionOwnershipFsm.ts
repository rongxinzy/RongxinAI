/**
 * Closed finite state machine and pure ownership guards for Pi sessions.
 *
 * Enforces single-active-owner mutual exclusion across continuation, model
 * patching, queue admission, unattended approval isolation, and failure/stop
 * cleanup.
 */

import { WorkbenchApprovalMode } from '../../../shared/workbenchTask';

export const PiSessionOwnershipPhase = {
  Idle: 'idle',
  Continuing: 'continuing',
  Revalidating: 'revalidating',
  Running: 'running',
  WaitingInteraction: 'waiting_interaction',
  Stopping: 'stopping',
  Disposed: 'disposed',
} as const;
export type PiSessionOwnershipPhase =
  (typeof PiSessionOwnershipPhase)[keyof typeof PiSessionOwnershipPhase];

export const PiSessionTerminalOutcome = {
  None: 'none',
  Completed: 'completed',
  Failed: 'failed',
  Stopped: 'stopped',
} as const;
export type PiSessionTerminalOutcome =
  (typeof PiSessionTerminalOutcome)[keyof typeof PiSessionTerminalOutcome];

export const PiQueueAdmissionKind = { FollowUp: 'followUp', Steer: 'steer' } as const;
export type PiQueueAdmissionKind = (typeof PiQueueAdmissionKind)[keyof typeof PiQueueAdmissionKind];

export const PiContinueRejectReason = { Compacting: 'compacting', Busy: 'busy' } as const;
export type PiContinueRejectReason =
  (typeof PiContinueRejectReason)[keyof typeof PiContinueRejectReason];

export const PiPatchRejectReason = { Inactive: 'inactive', Busy: 'busy' } as const;
export type PiPatchRejectReason = (typeof PiPatchRejectReason)[keyof typeof PiPatchRejectReason];

export const PiQueueRejectReason = {
  NotWorkSession: 'not_work_session',
  NotRunning: 'not_running',
  ScheduledReserved: 'scheduled_reserved',
  TurnFailed: 'turn_failed',
  PendingInteraction: 'pending_interaction',
  NotStreaming: 'not_streaming',
  Settling: 'settling',
} as const;
export type PiQueueRejectReason = (typeof PiQueueRejectReason)[keyof typeof PiQueueRejectReason];

export const PiSessionOwnershipEventType = {
  BeginContinue: 'begin_continue',
  BeginRevalidate: 'begin_revalidate',
  RevalidateFailed: 'revalidate_failed',
  BeginRun: 'begin_run',
  EnqueueFollowUp: 'enqueue_follow_up',
  EnqueueSteer: 'enqueue_steer',
  DrainFollowUp: 'drain_follow_up',
  DrainSteer: 'drain_steer',
  BeginInteraction: 'begin_interaction',
  EndInteraction: 'end_interaction',
  PatchModel: 'patch_model',
  TurnFailure: 'turn_failure',
  TurnSettledComplete: 'turn_settled_complete',
  TurnSettledFailed: 'turn_settled_failed',
  StopSession: 'stop_session',
  DisposeSession: 'dispose_session',
  EnqueueControlAction: 'enqueue_control_action',
} as const;
export type PiSessionOwnershipEventType =
  (typeof PiSessionOwnershipEventType)[keyof typeof PiSessionOwnershipEventType];

export interface PiSessionOwnershipSnapshot {
  initializing: boolean;
  hasActiveSession: boolean;
  aborted: boolean;
  isRunning: boolean;
  revalidatingModelScope: boolean;
  continuingSession: boolean;
}

export interface PiSessionContinueGuardInput extends PiSessionOwnershipSnapshot {
  isCompacting: boolean;
}

export interface PiSessionPatchGuardInput {
  hasActiveSession: boolean;
  aborted: boolean;
  isRunning: boolean;
  revalidatingModelScope: boolean;
  continuingSession: boolean;
  isCompacting: boolean;
  hasModelChange: boolean;
}

export interface PiQueueAdmissionGuardInput {
  hasActiveSession: boolean;
  isWorkSession: boolean;
  isRunning: boolean;
  aborted: boolean;
  revalidatingModelScope: boolean;
  continuingSession: boolean;
  isCompacting: boolean;
  turnFailed: boolean;
  errorSurfaced: boolean;
  unattendedReserved: boolean;
  hasPendingInteraction: boolean;
  nativeStreaming: boolean | undefined;
  turnAgentStarted: boolean;
  kind: PiQueueAdmissionKind;
}

export interface PiContinuedApprovalModeInput {
  previousApprovalMode: WorkbenchApprovalMode;
  previousUnattended: boolean;
  nextUnattended: boolean;
  explicitApprovalMode?: WorkbenchApprovalMode;
}

export function isSessionBusyForOwnership(snapshot: PiSessionOwnershipSnapshot): boolean {
  if (snapshot.initializing) return true;
  if (!snapshot.hasActiveSession || snapshot.aborted) return false;
  return snapshot.isRunning || snapshot.revalidatingModelScope || snapshot.continuingSession;
}

export type PiGuardResult<R extends string> =
  | { allowed: true; reason?: undefined }
  | { allowed: false; reason: R };

export function canAcceptContinue(
  snapshot: PiSessionContinueGuardInput,
): PiGuardResult<PiContinueRejectReason> {
  if (snapshot.hasActiveSession && !snapshot.aborted && snapshot.isCompacting) {
    return { allowed: false, reason: PiContinueRejectReason.Compacting };
  }
  if (isSessionBusyForOwnership(snapshot)) {
    return { allowed: false, reason: PiContinueRejectReason.Busy };
  }
  return { allowed: true };
}

export function canAcceptPatch(
  snapshot: PiSessionPatchGuardInput,
): PiGuardResult<PiPatchRejectReason> {
  if (!snapshot.hasActiveSession || snapshot.aborted) {
    return { allowed: false, reason: PiPatchRejectReason.Inactive };
  }
  if (
    snapshot.hasModelChange &&
    (snapshot.isRunning ||
      snapshot.revalidatingModelScope ||
      snapshot.continuingSession ||
      snapshot.isCompacting)
  ) {
    return { allowed: false, reason: PiPatchRejectReason.Busy };
  }
  return { allowed: true };
}

export function canAcceptQueueAdmission(
  input: PiQueueAdmissionGuardInput,
): PiGuardResult<PiQueueRejectReason> {
  if (!input.isWorkSession) {
    return { allowed: false, reason: PiQueueRejectReason.NotWorkSession };
  }
  if (
    !input.hasActiveSession ||
    input.aborted ||
    !input.isRunning ||
    input.revalidatingModelScope ||
    input.continuingSession ||
    input.isCompacting
  ) {
    return { allowed: false, reason: PiQueueRejectReason.NotRunning };
  }
  if (input.unattendedReserved) {
    return { allowed: false, reason: PiQueueRejectReason.ScheduledReserved };
  }
  if (input.turnFailed || input.errorSurfaced) {
    return { allowed: false, reason: PiQueueRejectReason.TurnFailed };
  }
  if (input.hasPendingInteraction) {
    return { allowed: false, reason: PiQueueRejectReason.PendingInteraction };
  }
  if (input.kind === PiQueueAdmissionKind.Steer && input.nativeStreaming === false) {
    return { allowed: false, reason: PiQueueRejectReason.NotStreaming };
  }
  if (
    input.kind === PiQueueAdmissionKind.FollowUp &&
    input.turnAgentStarted &&
    input.nativeStreaming === false
  ) {
    return { allowed: false, reason: PiQueueRejectReason.Settling };
  }
  return { allowed: true };
}

/** Prevents unattended/cron AllowAll from leaking into foreground continuations. */
export function resolveContinuedApprovalMode(
  input: PiContinuedApprovalModeInput,
): WorkbenchApprovalMode {
  if (input.explicitApprovalMode !== undefined) return input.explicitApprovalMode;
  if (input.previousUnattended && !input.nextUnattended) return WorkbenchApprovalMode.Ask;
  return input.previousApprovalMode;
}

export interface PiSessionQueueOwnershipState {
  phase: PiSessionOwnershipPhase;
  activeOwners: 0 | 1;
  unattended: boolean;
  approvalMode: WorkbenchApprovalMode;
  allowAllLeaked: boolean;
  queuedFollowUps: number;
  queuedSteers: number;
  pendingInteractions: number;
  controlActionsQueued: number;
  turnFailed: boolean;
  terminalOutcome: PiSessionTerminalOutcome;
  terminalCountThisTurn: number;
  dualTerminalOutcome: boolean;
  mutatedAfterStop: boolean;
  modelId: string;
}

export type PiSessionOwnershipEvent =
  | {
      type: typeof PiSessionOwnershipEventType.BeginContinue;
      unattended?: boolean;
      explicitApprovalMode?: WorkbenchApprovalMode;
    }
  | { type: typeof PiSessionOwnershipEventType.BeginRevalidate }
  | { type: typeof PiSessionOwnershipEventType.RevalidateFailed }
  | { type: typeof PiSessionOwnershipEventType.BeginRun }
  | { type: typeof PiSessionOwnershipEventType.EnqueueFollowUp }
  | { type: typeof PiSessionOwnershipEventType.EnqueueSteer }
  | { type: typeof PiSessionOwnershipEventType.DrainFollowUp }
  | { type: typeof PiSessionOwnershipEventType.DrainSteer }
  | { type: typeof PiSessionOwnershipEventType.BeginInteraction }
  | { type: typeof PiSessionOwnershipEventType.EndInteraction }
  | { type: typeof PiSessionOwnershipEventType.PatchModel; modelId: string }
  | { type: typeof PiSessionOwnershipEventType.TurnFailure }
  | { type: typeof PiSessionOwnershipEventType.TurnSettledComplete }
  | { type: typeof PiSessionOwnershipEventType.TurnSettledFailed }
  | { type: typeof PiSessionOwnershipEventType.StopSession }
  | { type: typeof PiSessionOwnershipEventType.DisposeSession }
  | { type: typeof PiSessionOwnershipEventType.EnqueueControlAction };

export function createInitialSessionQueueOwnershipState(
  initial?: Partial<Pick<PiSessionQueueOwnershipState, 'approvalMode' | 'modelId'>>,
): PiSessionQueueOwnershipState {
  return {
    phase: PiSessionOwnershipPhase.Idle,
    activeOwners: 0,
    unattended: false,
    approvalMode: initial?.approvalMode ?? WorkbenchApprovalMode.Ask,
    allowAllLeaked: false,
    queuedFollowUps: 0,
    queuedSteers: 0,
    pendingInteractions: 0,
    controlActionsQueued: 0,
    turnFailed: false,
    terminalOutcome: PiSessionTerminalOutcome.None,
    terminalCountThisTurn: 0,
    dualTerminalOutcome: false,
    mutatedAfterStop: false,
    modelId: initial?.modelId ?? 'default-model',
  };
}

const isStoppedOrDisposed = (phase: PiSessionOwnershipPhase): boolean =>
  phase === PiSessionOwnershipPhase.Stopping || phase === PiSessionOwnershipPhase.Disposed;

const CLEARED_IDLE_FIELDS = {
  activeOwners: 0 as const,
  queuedFollowUps: 0,
  queuedSteers: 0,
  pendingInteractions: 0,
  controlActionsQueued: 0,
  turnFailed: false,
};

function queueInputForState(
  state: PiSessionQueueOwnershipState,
  kind: PiQueueAdmissionKind,
): PiQueueAdmissionGuardInput {
  const running = state.phase === PiSessionOwnershipPhase.Running;
  return {
    hasActiveSession: !isStoppedOrDisposed(state.phase),
    isWorkSession: true,
    isRunning: running,
    aborted: isStoppedOrDisposed(state.phase),
    revalidatingModelScope: state.phase === PiSessionOwnershipPhase.Revalidating,
    continuingSession: state.phase === PiSessionOwnershipPhase.Continuing,
    isCompacting: false,
    turnFailed: state.turnFailed,
    errorSurfaced: state.terminalOutcome !== PiSessionTerminalOutcome.None,
    unattendedReserved: state.unattended,
    hasPendingInteraction:
      state.pendingInteractions > 0 || state.phase === PiSessionOwnershipPhase.WaitingInteraction,
    nativeStreaming: running,
    turnAgentStarted: running,
    kind,
  };
}

export function reduceSessionQueueOwnership(
  state: PiSessionQueueOwnershipState,
  event: PiSessionOwnershipEvent,
): PiSessionQueueOwnershipState {
  switch (event.type) {
    case PiSessionOwnershipEventType.BeginContinue: {
      if (state.phase !== PiSessionOwnershipPhase.Idle || state.activeOwners !== 0) return state;
      const nextUnattended = event.unattended === true;
      const nextApprovalMode = resolveContinuedApprovalMode({
        previousApprovalMode: state.approvalMode,
        previousUnattended: state.unattended,
        nextUnattended,
        explicitApprovalMode: event.explicitApprovalMode,
      });
      const leaked =
        state.unattended &&
        !nextUnattended &&
        event.explicitApprovalMode === undefined &&
        nextApprovalMode === WorkbenchApprovalMode.AllowAll;
      return {
        ...state,
        phase: PiSessionOwnershipPhase.Continuing,
        activeOwners: 1,
        unattended: nextUnattended,
        approvalMode: nextApprovalMode,
        allowAllLeaked: state.allowAllLeaked || leaked,
        queuedFollowUps: 0,
        queuedSteers: 0,
        pendingInteractions: 0,
        turnFailed: false,
        terminalOutcome: PiSessionTerminalOutcome.None,
        terminalCountThisTurn: 0,
      };
    }

    case PiSessionOwnershipEventType.BeginRevalidate:
      return state.phase === PiSessionOwnershipPhase.Continuing
        ? { ...state, phase: PiSessionOwnershipPhase.Revalidating }
        : state;

    case PiSessionOwnershipEventType.RevalidateFailed:
      return state.phase === PiSessionOwnershipPhase.Revalidating
        ? { ...state, phase: PiSessionOwnershipPhase.Idle, ...CLEARED_IDLE_FIELDS }
        : state;

    case PiSessionOwnershipEventType.BeginRun:
      return state.phase === PiSessionOwnershipPhase.Continuing ||
        state.phase === PiSessionOwnershipPhase.Revalidating
        ? { ...state, phase: PiSessionOwnershipPhase.Running, activeOwners: 1 }
        : state;

    case PiSessionOwnershipEventType.EnqueueFollowUp:
      return canAcceptQueueAdmission(queueInputForState(state, PiQueueAdmissionKind.FollowUp))
        .allowed
        ? { ...state, queuedFollowUps: state.queuedFollowUps + 1 }
        : state;

    case PiSessionOwnershipEventType.EnqueueSteer:
      return canAcceptQueueAdmission(queueInputForState(state, PiQueueAdmissionKind.Steer)).allowed
        ? { ...state, queuedSteers: state.queuedSteers + 1 }
        : state;

    case PiSessionOwnershipEventType.DrainFollowUp:
      return state.phase === PiSessionOwnershipPhase.Running &&
        !state.turnFailed &&
        state.terminalOutcome === PiSessionTerminalOutcome.None &&
        state.queuedFollowUps > 0
        ? { ...state, queuedFollowUps: state.queuedFollowUps - 1 }
        : state;

    case PiSessionOwnershipEventType.DrainSteer:
      return state.phase === PiSessionOwnershipPhase.Running &&
        !state.turnFailed &&
        state.terminalOutcome === PiSessionTerminalOutcome.None &&
        state.queuedSteers > 0
        ? { ...state, queuedSteers: state.queuedSteers - 1 }
        : state;

    case PiSessionOwnershipEventType.BeginInteraction:
      return state.phase === PiSessionOwnershipPhase.Running && !state.turnFailed
        ? {
            ...state,
            phase: PiSessionOwnershipPhase.WaitingInteraction,
            pendingInteractions: state.pendingInteractions + 1,
          }
        : state;

    case PiSessionOwnershipEventType.EndInteraction: {
      if (state.phase !== PiSessionOwnershipPhase.WaitingInteraction) return state;
      const remaining = Math.max(0, state.pendingInteractions - 1);
      return {
        ...state,
        phase:
          remaining === 0
            ? PiSessionOwnershipPhase.Running
            : PiSessionOwnershipPhase.WaitingInteraction,
        pendingInteractions: remaining,
      };
    }

    case PiSessionOwnershipEventType.PatchModel: {
      const check = canAcceptPatch({
        hasActiveSession: !isStoppedOrDisposed(state.phase),
        aborted: isStoppedOrDisposed(state.phase),
        isRunning:
          state.phase === PiSessionOwnershipPhase.Running ||
          state.phase === PiSessionOwnershipPhase.WaitingInteraction,
        revalidatingModelScope: state.phase === PiSessionOwnershipPhase.Revalidating,
        continuingSession: state.phase === PiSessionOwnershipPhase.Continuing,
        isCompacting: false,
        hasModelChange: true,
      });
      return check.allowed ? { ...state, modelId: event.modelId } : state;
    }

    case PiSessionOwnershipEventType.TurnFailure:
      return state.phase === PiSessionOwnershipPhase.Running ||
        state.phase === PiSessionOwnershipPhase.WaitingInteraction
        ? {
            ...state,
            phase: PiSessionOwnershipPhase.Running,
            turnFailed: true,
            queuedFollowUps: 0,
            queuedSteers: 0,
            pendingInteractions: 0,
          }
        : state;

    case PiSessionOwnershipEventType.TurnSettledComplete: {
      if (state.phase !== PiSessionOwnershipPhase.Running) return state;
      if (state.turnFailed || state.terminalOutcome !== PiSessionTerminalOutcome.None) {
        return {
          ...state,
          phase: PiSessionOwnershipPhase.Idle,
          ...CLEARED_IDLE_FIELDS,
          terminalOutcome: PiSessionTerminalOutcome.Failed,
          terminalCountThisTurn:
            state.terminalCountThisTurn === 0 ? 1 : state.terminalCountThisTurn,
        };
      }
      const nextCount = state.terminalCountThisTurn + 1;
      return {
        ...state,
        phase: PiSessionOwnershipPhase.Idle,
        ...CLEARED_IDLE_FIELDS,
        terminalOutcome: PiSessionTerminalOutcome.Completed,
        terminalCountThisTurn: nextCount,
        dualTerminalOutcome: state.dualTerminalOutcome || nextCount > 1,
      };
    }

    case PiSessionOwnershipEventType.TurnSettledFailed: {
      if (
        state.phase !== PiSessionOwnershipPhase.Continuing &&
        state.phase !== PiSessionOwnershipPhase.Running &&
        state.phase !== PiSessionOwnershipPhase.WaitingInteraction
      ) {
        return state;
      }
      const alreadyTerminated = state.terminalOutcome !== PiSessionTerminalOutcome.None;
      const nextCount = alreadyTerminated
        ? state.terminalCountThisTurn
        : state.terminalCountThisTurn + 1;
      return {
        ...state,
        phase: PiSessionOwnershipPhase.Idle,
        ...CLEARED_IDLE_FIELDS,
        terminalOutcome: PiSessionTerminalOutcome.Failed,
        terminalCountThisTurn: nextCount,
        dualTerminalOutcome: state.dualTerminalOutcome || nextCount > 1,
      };
    }

    case PiSessionOwnershipEventType.StopSession: {
      if (state.phase === PiSessionOwnershipPhase.Disposed) return state;
      const wasActive = state.activeOwners === 1;
      const nextCount =
        wasActive && state.terminalOutcome === PiSessionTerminalOutcome.None
          ? state.terminalCountThisTurn + 1
          : state.terminalCountThisTurn;
      return {
        ...state,
        phase: PiSessionOwnershipPhase.Stopping,
        ...CLEARED_IDLE_FIELDS,
        terminalOutcome: wasActive ? PiSessionTerminalOutcome.Stopped : state.terminalOutcome,
        terminalCountThisTurn: nextCount,
        dualTerminalOutcome: state.dualTerminalOutcome || nextCount > 1,
      };
    }

    case PiSessionOwnershipEventType.DisposeSession:
      return { ...state, phase: PiSessionOwnershipPhase.Disposed, ...CLEARED_IDLE_FIELDS };

    case PiSessionOwnershipEventType.EnqueueControlAction:
      if (isStoppedOrDisposed(state.phase) || state.phase === PiSessionOwnershipPhase.Idle) {
        return state;
      }
      return { ...state, controlActionsQueued: state.controlActionsQueued + 1 };
  }
}
