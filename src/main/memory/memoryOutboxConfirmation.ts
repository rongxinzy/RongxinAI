import type Database from 'better-sqlite3';

import { MemoryLifecycleStatus, type ManagedMemoryRecord } from '../../shared/memory';
import { MemoryOutboxStatus } from './constants';
import { canSupersedeMemoryId } from './memoryLifecycleFsm';
import type { MemoryLinkInput, MemoryRepository } from './repository';

export interface MemoryOutboxConfirmationInput {
  outboxId: string;
  link: MemoryLinkInput;
  topicKey?: string;
  candidateBacked?: boolean;
  superseded: ManagedMemoryRecord | null;
  expectedAvailableAt?: string;
}

export interface MemoryForgetCompletionInput {
  outboxId: string;
  linkId: string;
  hardDelete: boolean;
  expectedAvailableAt?: string;
}

export function commitMemoryOutboxConfirmation(
  db: Database.Database,
  repository: MemoryRepository,
  input: MemoryOutboxConfirmationInput,
): void {
  db.transaction(() => {
    const outbox = db
      .prepare('SELECT status, available_at FROM memory_outbox WHERE id = ?')
      .get(input.outboxId) as { status: string; available_at: string } | undefined;
    if (
      !outbox ||
      outbox.status !== MemoryOutboxStatus.Pending ||
      (input.expectedAvailableAt !== undefined && outbox.available_at !== input.expectedAvailableAt)
    ) {
      return;
    }

    const linkId = input.link.id ?? '';
    if (linkId && repository.hasImportRejection(linkId)) {
      repository.markCompleted(input.outboxId, input.expectedAvailableAt);
      return;
    }
    if (input.candidateBacked && linkId && !repository.getCandidate(linkId)) {
      repository.markCompleted(input.outboxId, input.expectedAvailableAt);
      return;
    }

    const existing = linkId ? repository.getLink(linkId) : null;
    if (existing && existing.status !== MemoryLifecycleStatus.Active) {
      repository.markCompleted(input.outboxId, input.expectedAvailableAt);
      return;
    }

    let superseded: ManagedMemoryRecord | null = null;
    if (input.superseded) {
      if (!canSupersedeMemoryId(input.link.id, input.superseded.id)) {
        throw new Error('A memory cannot supersede itself.');
      }
      superseded = repository.getLink(input.superseded.id);
      if (!superseded || superseded.status !== MemoryLifecycleStatus.Active) {
        throw new Error('Superseded memory must be active.');
      }
    }

    if (input.link.promotedFromLinkId) {
      const promotedFrom = repository.getLink(input.link.promotedFromLinkId);
      if (!promotedFrom || promotedFrom.status !== MemoryLifecycleStatus.Active) {
        throw new Error('Promotion source must be active.');
      }
    }

    repository.createLink(input.link);
    if (superseded && input.link.id) {
      repository.setLinkStatus(superseded.id, MemoryLifecycleStatus.Superseded, input.link.id);
    }
    if (input.topicKey && input.link.id) {
      repository.supersedeActiveTopic(
        input.link.projectId,
        input.link.scope,
        input.topicKey,
        input.link.id,
      );
    }
    const completed = repository.markCompleted(input.outboxId, input.expectedAvailableAt);
    if (!completed) {
      throw new Error('Outbox confirmation lease was lost before commit.');
    }
    if (input.candidateBacked && input.link.id) {
      repository.deleteCandidate(input.link.id, { excludeOutboxId: input.outboxId });
    }
  })();
}

export function commitMemoryForgetCompletion(
  db: Database.Database,
  repository: MemoryRepository,
  input: MemoryForgetCompletionInput,
): void {
  db.transaction(() => {
    const completed = repository.markCompleted(input.outboxId, input.expectedAvailableAt);
    if (!completed) return;
    if (input.hardDelete) {
      repository.deleteLink(input.linkId);
      db.prepare('DELETE FROM memory_checkpoints WHERE id = ?').run(input.linkId);
    }
  })();
}
