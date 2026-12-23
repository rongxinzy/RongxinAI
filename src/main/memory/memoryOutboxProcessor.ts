import { MemoryLifecycleStatus } from '../../shared/memory';
import { MemoryOutboxOperation } from './constants';
import {
  parseConfirmPayload,
  parseFinalizeSessionPayload,
  parseForgetPayload,
  type ConfirmPayload,
} from './memoryOutboxPayloads';
import { validateMemoryOutboxRelationships } from './memoryRelationshipResolution';
import type { MemoryOutboxItem, MemoryRepository } from './repository';
import {
  EngramRequestError,
  isRecoverableTransportError,
  type ZhiYuanEngramAdapter,
} from './zhiyuanEngramAdapter';

const MAX_FINALIZE_ATTEMPTS = 8;

const PERMANENT_VALIDATION_ERROR_RE =
  /must be active|was not found|cannot supersede|can supersede only|must belong to|cannot be promoted|can be promoted only|provenance|same scope|same session/i;

export async function processMemoryOutboxItem(
  repository: MemoryRepository,
  adapter: ZhiYuanEngramAdapter,
  item: MemoryOutboxItem | null,
  pendingRegistration?: (sessionId: string) => Promise<void> | undefined,
): Promise<number | null> {
  if (!item) return null;
  if (
    item.operation !== MemoryOutboxOperation.Forget &&
    item.operation !== MemoryOutboxOperation.FinalizeSession &&
    item.operation !== MemoryOutboxOperation.Confirm &&
    item.operation !== MemoryOutboxOperation.SessionSummary &&
    item.operation !== MemoryOutboxOperation.Supersede
  ) {
    return null;
  }
  const claim = repository.claimOutbox?.(item.id) ?? { item, completedMemoryId: null };
  if (!claim.item) return claim.completedMemoryId;
  item = claim.item;
  const leasedAvailableAt = repository.claimOutbox ? item.availableAt : undefined;
  if (item.operation === MemoryOutboxOperation.Forget) {
    return await processMemoryForget(repository, adapter, item, leasedAvailableAt);
  }
  if (item.operation === MemoryOutboxOperation.FinalizeSession) {
    return await processSessionFinalization(
      repository,
      adapter,
      item,
      pendingRegistration,
      leasedAvailableAt,
    );
  }
  if (
    item.operation !== MemoryOutboxOperation.Confirm &&
    item.operation !== MemoryOutboxOperation.SessionSummary &&
    item.operation !== MemoryOutboxOperation.Supersede
  ) {
    return null;
  }
  const payload = parseConfirmPayload(item.payload);
  if (!payload) return retryInvalidOutboxItem(repository, item, leasedAvailableAt);
  const checkpointSequence =
    typeof payload.metadata?.checkpointSequence === 'number'
      ? payload.metadata.checkpointSequence
      : null;
  if (
    item.operation === MemoryOutboxOperation.SessionSummary &&
    payload.topicKey === `session/${payload.sessionId}` &&
    checkpointSequence !== null &&
    repository.maxConfirmedSessionCheckpointSequence(payload.sessionId) > checkpointSequence
  ) {
    markOutboxSuperseded(repository, item.id, leasedAvailableAt);
    return null;
  }
  const skipReason = getStaleWriteSkipReason(repository, payload);
  if (skipReason) {
    if (skipReason === 'finalized') {
      markOutboxFailed(
        repository,
        item.id,
        'Session has already been finalized.',
        leasedAvailableAt,
      );
    } else {
      markOutboxCompleted(repository, item.id, leasedAvailableAt);
    }
    return null;
  }
  try {
    let superseded;
    try {
      ({ superseded } = validateMemoryOutboxRelationships(repository, payload));
    } catch (error) {
      if (isSqliteError(error)) throw error;
      markOutboxFailed(
        repository,
        item.id,
        error instanceof Error ? error.message : String(error),
        leasedAvailableAt,
      );
      return null;
    }
    const runtimeSessionId =
      repository.lifecycle?.getRuntimeSessionId(payload.sessionId) ?? undefined;
    const candidate = adapter.saveCandidate({
      sessionId: payload.sessionId,
      project: payload.projectId,
      scope: payload.scope,
      type: payload.type,
      title: payload.title,
      content: payload.content,
      topicKey: payload.topicKey,
      operationId: payload.linkId,
      runtimeSessionId,
      recoverExistingResult: true,
    });
    const onRuntimeSession = (resolvedId: string, recovered = false): void => {
      repository.lifecycle?.saveRuntimeSessionId({
        localSessionId: payload.sessionId,
        runtimeSessionId: resolvedId,
        projectId: payload.projectId,
        projectRoot: payload.projectRoot,
        makeCurrent: !recovered,
      });
    };
    const memoryId =
      item.operation === MemoryOutboxOperation.Supersede && payload.supersededObservationId
        ? await adapter.supersede({
            observationId: payload.supersededObservationId,
            candidate,
            workingDirectory: payload.projectRoot,
            onRuntimeSession,
          })
        : await adapter.confirmMemory(candidate, payload.projectRoot, onRuntimeSession);
    if (memoryId === null) {
      markOutboxRetry(
        repository,
        item.id,
        item.attempts + 1,
        'Memory runtime unavailable.',
        leasedAvailableAt,
      );
      return null;
    }
    confirmOutboxDeliveryFenced(
      repository,
      {
        outboxId: item.id,
        link: {
          id: payload.linkId,
          memoryId,
          projectId: payload.projectId,
          scope: payload.scope,
          sessionId: payload.sessionId,
          sourceKind: payload.sourceKind,
          taskId: payload.taskId,
          runId: payload.runId,
          artifactId: payload.artifactId,
          approvalId: payload.approvalId,
          title: payload.title,
          content: payload.content,
          kind: payload.type,
          topicKey: payload.topicKey,
          importance: payload.importance,
          confidence: payload.confidence,
          sensitivity: payload.sensitivity,
          expiresAt: payload.expiresAt,
          promotedFromLinkId: payload.promotedFromLinkId,
          promotionSourceProjectId: payload.promotionSourceProjectId,
          promotionSourceSessionId: payload.promotionSourceSessionId,
          metadata: payload.metadata,
        },
        topicKey: payload.topicKey,
        candidateBacked: payload.candidateBacked,
        superseded,
      },
      leasedAvailableAt,
    );
    return memoryId;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isPermanentValidationError(error)) {
      markOutboxFailed(repository, item.id, message, leasedAvailableAt);
      return null;
    }
    markOutboxRetry(repository, item.id, item.attempts + 1, message, leasedAvailableAt);
    return null;
  }
}

async function processSessionFinalization(
  repository: MemoryRepository,
  adapter: ZhiYuanEngramAdapter,
  item: MemoryOutboxItem,
  pendingRegistration: ((sessionId: string) => Promise<void> | undefined) | undefined,
  leasedAvailableAt: string | undefined,
): Promise<number | null> {
  const payload = parseFinalizeSessionPayload(item.payload);
  if (!payload) return retryInvalidOutboxItem(repository, item, leasedAvailableAt);
  // Registration can advance the effective identity before the close is sent.
  const registration = pendingRegistration?.(payload.sessionId);
  const [registrationResult] = registration ? await Promise.allSettled([registration]) : [];
  if (deferSessionFinalizationFenced(repository, item.id, payload.sessionId, leasedAvailableAt)) {
    return null;
  }
  const delivery = repository.lifecycle.resolveSessionFinalization(item.id, item.linkId, payload);
  if (!delivery) return retryInvalidOutboxItem(repository, item, leasedAvailableAt);
  try {
    const result = await adapter.finalizeSession({
      sessionId: delivery.runtimeSessionId,
      project: delivery.projectId,
      summary: delivery.summary,
    });
    if (!result) {
      markOutboxRetry(
        repository,
        item.id,
        item.attempts + 1,
        'Memory runtime unavailable.',
        leasedAvailableAt,
      );
      return null;
    }
    completeSessionFinalizationFenced(repository, item.id, leasedAvailableAt);
    return result.summaryId;
  } catch (error) {
    if (
      error instanceof EngramRequestError &&
      error.status === 404 &&
      error.code === 'unknown_session' &&
      registrationResult?.status !== 'rejected' &&
      delivery.runtimeSessionId === payload.sessionId &&
      !repository.lifecycle.getRuntimeSessionId(payload.sessionId) &&
      !repository.lifecycle.getLocalSessionIdByRuntimeId(delivery.runtimeSessionId)
    ) {
      completeSessionFinalizationFenced(repository, item.id, leasedAvailableAt);
      return null;
    }
    const message = error instanceof Error ? error.message : String(error);
    if (isTransientFinalizeError(error) && item.attempts + 1 < MAX_FINALIZE_ATTEMPTS) {
      markOutboxRetry(repository, item.id, item.attempts + 1, message, leasedAvailableAt);
      return null;
    }
    failSessionFinalizationFenced(repository, item.id, message, leasedAvailableAt);
    return null;
  }
}

async function processMemoryForget(
  repository: MemoryRepository,
  adapter: ZhiYuanEngramAdapter,
  item: MemoryOutboxItem,
  leasedAvailableAt: string | undefined,
): Promise<number | null> {
  const payload = parseForgetPayload(item.payload);
  if (!payload) return retryInvalidOutboxItem(repository, item, leasedAvailableAt);
  let owner = typeof payload.projectId === 'string' ? payload.projectId.trim() : '';
  if (!owner) {
    // Payloads persisted before owner assertions existed recover the owner
    // from the still-persisted link, after checking it names the same target.
    const link = repository.getLink(payload.linkId);
    if (link && link.memoryId === payload.observationId) owner = link.projectId ?? '';
  }
  if (!owner) {
    markOutboxRetry(
      repository,
      item.id,
      item.attempts + 1,
      `Cannot resolve a trusted project owner for forget of link ${payload.linkId}.`,
      leasedAvailableAt,
    );
    return null;
  }
  try {
    if (
      repository.lifecycle?.hasOtherObservationReferences(payload.observationId, payload.linkId)
    ) {
      completeForgetFenced(
        repository,
        {
          outboxId: item.id,
          linkId: payload.linkId,
          hardDelete: payload.hardDelete,
        },
        leasedAvailableAt,
      );
      return payload.observationId;
    }
    const forgotten = await adapter.forget(payload.observationId, payload.hardDelete, owner);
    if (!forgotten) {
      markOutboxRetry(
        repository,
        item.id,
        item.attempts + 1,
        'Memory runtime unavailable.',
        leasedAvailableAt,
      );
      return null;
    }
    completeForgetFenced(
      repository,
      {
        outboxId: item.id,
        linkId: payload.linkId,
        hardDelete: payload.hardDelete,
      },
      leasedAvailableAt,
    );
    return payload.observationId;
  } catch (error) {
    markOutboxRetry(
      repository,
      item.id,
      item.attempts + 1,
      error instanceof Error ? error.message : String(error),
      leasedAvailableAt,
    );
    return null;
  }
}

function retryInvalidOutboxItem(
  repository: MemoryRepository,
  item: MemoryOutboxItem,
  leasedAvailableAt: string | undefined,
): null {
  markOutboxRetry(
    repository,
    item.id,
    item.attempts + 1,
    'Invalid memory outbox payload.',
    leasedAvailableAt,
  );
  return null;
}

function getStaleWriteSkipReason(
  repository: MemoryRepository,
  payload: ConfirmPayload,
): 'inactive' | 'rejected' | 'finalized' | null {
  const existingLink =
    typeof repository.getLink === 'function' ? repository.getLink(payload.linkId) : null;
  if (existingLink && existingLink.status !== MemoryLifecycleStatus.Active) return 'inactive';
  if (
    typeof repository.hasImportRejection === 'function' &&
    repository.hasImportRejection(payload.linkId)
  ) {
    return 'rejected';
  }
  if (!existingLink && payload.candidateBacked && typeof repository.getCandidate === 'function') {
    const candidate = repository.getCandidate(payload.linkId);
    if (!candidate || candidate.status !== MemoryLifecycleStatus.NeedsReview) return 'rejected';
  }
  if (isSessionAlreadyFinalized(repository, payload.sessionId)) return 'finalized';
  return null;
}

function isSessionAlreadyFinalized(repository: MemoryRepository, sessionId: string): boolean {
  const lifecycle = repository.lifecycle as
    | (MemoryRepository['lifecycle'] & {
        hasCompletedSessionFinalization?: (localSessionId: string) => boolean;
      })
    | undefined;
  if (!lifecycle) return false;
  if (typeof lifecycle.hasCompletedSessionFinalization === 'function') {
    return lifecycle.hasCompletedSessionFinalization(sessionId);
  }
  if (typeof lifecycle.resolveSessionFinalization !== 'function') return false;
  const runtimeSessionId = lifecycle.getRuntimeSessionId(sessionId) ?? sessionId;
  const existing = lifecycle.resolveSessionFinalization('', null, {
    sessionId,
    runtimeSessionId,
  });
  if (!existing) return false;
  if (typeof repository.findPendingByLinkId !== 'function') return false;
  return (
    repository.findPendingByLinkId(
      `finalize:${existing.runtimeSessionId}`,
      MemoryOutboxOperation.FinalizeSession,
    ) === null
  );
}

function confirmOutboxDeliveryFenced(
  repository: MemoryRepository,
  input: Parameters<MemoryRepository['confirmOutboxDelivery']>[0],
  expectedAvailableAt: string | undefined,
): void {
  if (expectedAvailableAt !== undefined) {
    const fn = repository.confirmOutboxDelivery as (
      payload: Parameters<MemoryRepository['confirmOutboxDelivery']>[0] & {
        expectedAvailableAt?: string;
      },
    ) => void;
    fn.call(repository, { ...input, expectedAvailableAt });
  } else {
    repository.confirmOutboxDelivery(input);
  }
}

function completeForgetFenced(
  repository: MemoryRepository,
  input: Parameters<MemoryRepository['completeForget']>[0],
  expectedAvailableAt: string | undefined,
): void {
  if (expectedAvailableAt !== undefined) {
    const fn = repository.completeForget as (
      payload: Parameters<MemoryRepository['completeForget']>[0] & {
        expectedAvailableAt?: string;
      },
    ) => void;
    fn.call(repository, { ...input, expectedAvailableAt });
  } else {
    repository.completeForget(input);
  }
}

function markOutboxRetry(
  repository: MemoryRepository,
  id: string,
  attempts: number,
  error: string,
  expectedAvailableAt: string | undefined,
): void {
  const fn = repository.markRetry as (
    outboxId: string,
    nextAttempts: number,
    message: string,
    lease?: string,
  ) => void;
  if (expectedAvailableAt !== undefined) {
    fn.call(repository, id, attempts, error, expectedAvailableAt);
  } else {
    repository.markRetry(id, attempts, error);
  }
}

function markOutboxCompleted(
  repository: MemoryRepository,
  id: string,
  expectedAvailableAt: string | undefined,
): void {
  const fn = repository.markCompleted as (outboxId: string, lease?: string) => void;
  if (expectedAvailableAt !== undefined) {
    fn.call(repository, id, expectedAvailableAt);
  } else {
    repository.markCompleted(id);
  }
}

function markOutboxSuperseded(
  repository: MemoryRepository,
  id: string,
  expectedAvailableAt: string | undefined,
): void {
  const fn = repository.markSuperseded as (outboxId: string, lease?: string) => void;
  if (expectedAvailableAt !== undefined) {
    fn.call(repository, id, expectedAvailableAt);
  } else {
    repository.markSuperseded(id);
  }
}

function deferSessionFinalizationFenced(
  repository: MemoryRepository,
  outboxId: string,
  localSessionId: string,
  expectedAvailableAt: string | undefined,
): boolean {
  if (!repository.lifecycle) return false;
  const fn = repository.lifecycle.deferSessionFinalization as (
    id: string,
    sessionId: string,
    lease?: string,
  ) => boolean;
  return expectedAvailableAt !== undefined
    ? fn.call(repository.lifecycle, outboxId, localSessionId, expectedAvailableAt)
    : repository.lifecycle.deferSessionFinalization(outboxId, localSessionId);
}

function completeSessionFinalizationFenced(
  repository: MemoryRepository,
  outboxId: string,
  expectedAvailableAt: string | undefined,
): void {
  const fn = repository.lifecycle.completeSessionFinalization as (
    id: string,
    lease?: string,
  ) => void;
  if (expectedAvailableAt !== undefined) {
    fn.call(repository.lifecycle, outboxId, expectedAvailableAt);
  } else {
    repository.lifecycle.completeSessionFinalization(outboxId);
  }
}

function failSessionFinalizationFenced(
  repository: MemoryRepository,
  outboxId: string,
  error: string,
  expectedAvailableAt: string | undefined,
): void {
  const fn = repository.lifecycle.failSessionFinalization as (
    id: string,
    message: string,
    lease?: string,
  ) => void;
  if (expectedAvailableAt !== undefined) {
    fn.call(repository.lifecycle, outboxId, error, expectedAvailableAt);
  } else {
    repository.lifecycle.failSessionFinalization(outboxId, error);
  }
}

function markOutboxFailed(
  repository: MemoryRepository,
  id: string,
  error: string,
  expectedAvailableAt: string | undefined,
): void {
  const repoWithFailed = repository as MemoryRepository & {
    markFailed?: (outboxId: string, message: string, lease?: string) => void;
  };
  if (typeof repoWithFailed.markFailed === 'function') {
    if (expectedAvailableAt !== undefined) {
      repoWithFailed.markFailed(id, error, expectedAvailableAt);
    } else {
      repoWithFailed.markFailed(id, error);
    }
    return;
  }
  if (typeof repository.lifecycle?.failSessionFinalization === 'function') {
    failSessionFinalizationFenced(repository, id, error, expectedAvailableAt);
    return;
  }
  markOutboxCompleted(repository, id, expectedAvailableAt);
}

function isSqliteError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.startsWith('SQLITE_');
}

function isPermanentValidationError(error: unknown): boolean {
  if (!(error instanceof Error) || error instanceof EngramRequestError || isSqliteError(error)) {
    return false;
  }
  return PERMANENT_VALIDATION_ERROR_RE.test(error.message);
}

function isTransientFinalizeError(error: unknown): boolean {
  if (error instanceof EngramRequestError) {
    return error.status >= 500 || error.status === 408 || error.status === 429;
  }
  if (isRecoverableTransportError(error)) return true;
  if (error instanceof Error && /unavailable/i.test(error.message)) return true;
  return false;
}
