/**
 * Pi-native tool permission gate.
 *
 * Replaces Workbench's blocking `authorizeToolCall` + idempotency-replay breaker
 * with a direct risk check + user permission request when required by the
 * session's approvalMode (`Ask` / `Auto` / `AllowAll`). Passive run/approval
 * recording is forwarded best-effort to WorkbenchTaskService so the read-only
 * trace tab still reflects tool activity without gating Pi execution.
 */

import { observeWorkbench } from '../../workbenchTask/observe';

import { randomUUID } from 'crypto';

import type { ToolAnnotations } from '@earendil-works/pi-coding-agent';

import {
  WorkbenchApprovalDecision,
  WorkbenchApprovalMode,
  WorkbenchApprovalRiskLevel,
} from '../../../shared/workbenchTask';
import { classifyWorkbenchToolRisk } from '../../workbenchTask/riskClassifier';
import type { WorkbenchTaskService } from '../../workbenchTask/taskService';
import type { PiPermissionRequest, PiPermissionResult } from './piRuntimeTypes';

const PI_TOOL_PERMISSION_TIMEOUT_MS = 600_000;

export type PiToolAuthorizationOutcome =
  | 'allow'
  | 'deny'
  | 'timeout'
  | 'aborted'
  | 'session_cleared'
  | 'emit_failed';

export interface PiToolAuthorizationInput {
  sessionId: string;
  runId: string | null;
  toolCallId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  approvalMode: WorkbenchApprovalMode;
  annotations?: ToolAnnotations;
  workspaceRoot?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface PiToolAuthorizationResult {
  allow: boolean;
  reason?: string;
}

export interface PiToolPermissionGateHost {
  getWorkbenchTaskService(): WorkbenchTaskService | null;
  emit(event: 'permissionRequest', sessionId: string, request: PiPermissionRequest): unknown;
  emit(event: 'permissionDismiss', requestId: string): unknown;
}

type PendingToolApproval = {
  sessionId: string;
  toolName: string;
  requestedAt: number;
  resolve: (result: PiToolAuthorizationResult) => void;
  timer?: ReturnType<typeof setTimeout>;
  removeAbortListener?: () => void;
};

function requiresToolPermissionPrompt(
  approvalMode: WorkbenchApprovalMode,
  riskLevel: WorkbenchApprovalRiskLevel,
): boolean {
  if (approvalMode === WorkbenchApprovalMode.AllowAll) return false;
  if (riskLevel === WorkbenchApprovalRiskLevel.ReadOnly) return false;
  if (approvalMode === WorkbenchApprovalMode.Auto) {
    return riskLevel !== WorkbenchApprovalRiskLevel.Reversible;
  }
  return true;
}

export class PiToolPermissionGate {
  private readonly pendingApprovals = new Map<string, PendingToolApproval>();

  constructor(private readonly host: PiToolPermissionGateHost) {}

  async authorizeToolCall(input: PiToolAuthorizationInput): Promise<PiToolAuthorizationResult> {
    const riskLevel = classifyWorkbenchToolRisk(
      input.toolName,
      input.toolInput,
      input.annotations,
      input.workspaceRoot,
    );
    const promptRequired = requiresToolPermissionPrompt(input.approvalMode, riskLevel);
    const requestId = randomUUID();

    observeWorkbench(input.sessionId, () => {
      this.host.getWorkbenchTaskService()?.recordToolCallObserved?.({
        runId: input.runId,
        approvalId: requestId,
        toolCallId: input.toolCallId,
        toolName: input.toolName,
        toolInput: input.toolInput,
        riskLevel,
        idempotencyKey: requestId,
        autoApproved: !promptRequired,
      });
    });
    if (!promptRequired) return { allow: true };
    if (input.signal?.aborted) {
      console.log(
        `[PiPermissionGate] permission cancelled before dispatch (sessionId=${input.sessionId}, requestId=${requestId}, tool=${input.toolName}, outcome=aborted, elapsedMs=0)`,
      );
      observeWorkbench(input.sessionId, () => {
        this.host.getWorkbenchTaskService()?.recordToolApprovalDecision?.({
          approvalId: requestId,
          decision: WorkbenchApprovalDecision.Expired,
          reason: 'The tool authorization was cancelled.',
        });
      });
      return { allow: false, reason: 'The tool authorization was cancelled.' };
    }

    const timeoutMs = input.timeoutMs ?? PI_TOOL_PERMISSION_TIMEOUT_MS;
    const requestedAt = performance.now();
    console.log(
      `[PiPermissionGate] permission requested (sessionId=${input.sessionId}, requestId=${requestId}, tool=${input.toolName}, timeoutMs=${timeoutMs})`,
    );

    const decisionPromise = new Promise<PiToolAuthorizationResult>(resolve => {
      const timer =
        Number.isFinite(timeoutMs) && timeoutMs > 0
          ? setTimeout(() => {
              this.settlePendingApproval(
                requestId,
                'timeout',
                { allow: false, reason: 'The tool permission request timed out.' },
                WorkbenchApprovalDecision.Expired,
              );
            }, timeoutMs)
          : undefined;
      timer?.unref?.();

      const onAbort = () => {
        this.settlePendingApproval(
          requestId,
          'aborted',
          { allow: false, reason: 'The tool authorization was cancelled.' },
          WorkbenchApprovalDecision.Expired,
        );
      };
      input.signal?.addEventListener('abort', onAbort, { once: true });

      this.pendingApprovals.set(requestId, {
        sessionId: input.sessionId,
        toolName: input.toolName,
        requestedAt,
        resolve,
        timer,
        removeAbortListener: () => input.signal?.removeEventListener('abort', onAbort),
      });
    });

    try {
      this.host.emit('permissionRequest', input.sessionId, {
        requestId,
        toolName: input.toolName,
        toolInput: input.toolInput,
        toolUseId: input.toolCallId,
      });
    } catch (error) {
      console.error('[PiPermissionGate] failed to emit permission request:', error);
      this.settlePendingApproval(
        requestId,
        'emit_failed',
        { allow: false, reason: 'Unable to show the permission request to the user.' },
        WorkbenchApprovalDecision.Expired,
      );
    }

    return await decisionPromise;
  }

  firstPendingApproval(
    matches: (sessionId: string) => boolean,
  ): Pick<PendingToolApproval, 'sessionId' | 'requestedAt'> | undefined {
    for (const pending of this.pendingApprovals.values()) {
      if (matches(pending.sessionId)) return pending;
    }
  }

  resolvePermission(requestId: string, result: PiPermissionResult): void {
    const allowed = result?.behavior === 'allow';
    const reason = allowed
      ? undefined
      : (result && 'message' in result && typeof result.message === 'string' && result.message) ||
        'The user denied this action.';
    this.settlePendingApproval(
      requestId,
      allowed ? 'allow' : 'deny',
      allowed ? { allow: true } : { allow: false, reason },
      allowed ? WorkbenchApprovalDecision.Approved : WorkbenchApprovalDecision.Denied,
    );
  }

  clearBySession(
    sessionId: string,
    reason = 'The session stopped before the approval resolved.',
  ): void {
    for (const [requestId, pending] of [...this.pendingApprovals.entries()]) {
      if (pending.sessionId !== sessionId) continue;
      this.settlePendingApproval(
        requestId,
        'session_cleared',
        { allow: false, reason },
        WorkbenchApprovalDecision.Expired,
      );
    }
  }

  private settlePendingApproval(
    requestId: string,
    outcome: PiToolAuthorizationOutcome,
    result: PiToolAuthorizationResult,
    decision: Exclude<WorkbenchApprovalDecision, typeof WorkbenchApprovalDecision.Pending>,
  ): void {
    const pending = this.pendingApprovals.get(requestId);
    if (!pending) return;

    this.pendingApprovals.delete(requestId);
    if (pending.timer) clearTimeout(pending.timer);
    pending.removeAbortListener?.();

    const elapsedMs = Math.max(0, Math.round(performance.now() - pending.requestedAt));
    const logMessage = `[PiPermissionGate] permission settled (sessionId=${pending.sessionId}, requestId=${requestId}, tool=${pending.toolName}, outcome=${outcome}, elapsedMs=${elapsedMs})`;
    if (outcome === 'timeout' || outcome === 'emit_failed') {
      console.warn(logMessage);
    } else {
      console.log(logMessage);
    }

    observeWorkbench(pending.sessionId, () => {
      this.host.getWorkbenchTaskService()?.recordToolApprovalDecision?.({
        approvalId: requestId,
        decision,
        reason: result.reason,
      });
    });
    pending.resolve(result);
    this.host.emit('permissionDismiss', requestId);
  }
}
