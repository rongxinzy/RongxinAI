import { MemoryLifecycleStatus } from '../../shared/memory';

export const ALLOWED_MEMORY_STATUS_TRANSITIONS: Readonly<
  Record<MemoryLifecycleStatus, ReadonlySet<MemoryLifecycleStatus>>
> = {
  [MemoryLifecycleStatus.Active]: new Set<MemoryLifecycleStatus>([
    MemoryLifecycleStatus.Archived,
    MemoryLifecycleStatus.Superseded,
    MemoryLifecycleStatus.Expired,
    MemoryLifecycleStatus.Deleted,
  ]),
  [MemoryLifecycleStatus.Archived]: new Set<MemoryLifecycleStatus>([
    MemoryLifecycleStatus.Active,
    MemoryLifecycleStatus.Deleted,
  ]),
  [MemoryLifecycleStatus.Expired]: new Set<MemoryLifecycleStatus>([
    MemoryLifecycleStatus.Active,
    MemoryLifecycleStatus.Deleted,
  ]),
  [MemoryLifecycleStatus.Superseded]: new Set<MemoryLifecycleStatus>([
    MemoryLifecycleStatus.Deleted,
  ]),
  [MemoryLifecycleStatus.Deleted]: new Set<MemoryLifecycleStatus>(),
  [MemoryLifecycleStatus.NeedsReview]: new Set<MemoryLifecycleStatus>(),
};

export function canTransitionMemoryStatus(
  from: MemoryLifecycleStatus,
  to: MemoryLifecycleStatus,
): boolean {
  return ALLOWED_MEMORY_STATUS_TRANSITIONS[from]?.has(to) ?? false;
}

export function assertMemoryStatusTransition(
  from: MemoryLifecycleStatus,
  to: MemoryLifecycleStatus,
): void {
  if (!canTransitionMemoryStatus(from, to)) {
    throw new Error(`Invalid memory lifecycle transition: ${from} -> ${to}.`);
  }
}

export function isTerminalMemoryStatus(status: MemoryLifecycleStatus): boolean {
  return status === MemoryLifecycleStatus.Deleted;
}

export function canSupersedeMemoryId(replacementId: string | undefined, targetId: string): boolean {
  return replacementId === undefined || replacementId !== targetId;
}
