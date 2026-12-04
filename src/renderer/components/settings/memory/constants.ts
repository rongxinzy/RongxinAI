import { MemoryScope } from '../../../../shared/memory';

export const ManagedMemoryTab = {
  Personal: MemoryScope.Personal,
  Project: MemoryScope.Project,
} as const;

export type ManagedMemoryTab = (typeof ManagedMemoryTab)[keyof typeof ManagedMemoryTab];
