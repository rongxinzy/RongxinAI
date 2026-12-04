import {
  MemoryDeliveryStatus,
  MemoryLifecycleStatus,
  MemoryScope,
  type ManagedMemoryRecord,
  parseMemoryTimestamp,
} from '../../../../shared/memory';
import type { ManagedMemoryTab } from './constants';

const AUTO_TITLE_MAX_LENGTH = 48;

export function collectMemorySourceSessionIds(records: ManagedMemoryRecord[]): string[] {
  const sessionIds = new Set<string>();
  for (const record of records) {
    if (record.sessionId.trim()) sessionIds.add(record.sessionId.trim());
    if (record.promotionSourceSessionId?.trim()) {
      sessionIds.add(record.promotionSourceSessionId.trim());
    }
  }
  return Array.from(sessionIds);
}

export function countFailedSyncMemories(records: ManagedMemoryRecord[]): number {
  return records.filter(record => record.deliveryStatus === MemoryDeliveryStatus.Failed).length;
}

export function getPendingCandidateMemories(records: ManagedMemoryRecord[]): ManagedMemoryRecord[] {
  return records
    .filter(
      record =>
        record.scope !== MemoryScope.Session && record.status === MemoryLifecycleStatus.NeedsReview,
    )
    .sort(compareByUpdatedDesc);
}

export function getScopedActiveMemories(
  records: ManagedMemoryRecord[],
  scope: ManagedMemoryTab,
  query: string,
): ManagedMemoryRecord[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  return records
    .filter(
      record =>
        record.scope === scope &&
        record.status === MemoryLifecycleStatus.Active &&
        matchesQuery(record, normalizedQuery),
    )
    .sort(compareByUpdatedDesc);
}

export function deriveMemoryTitle(title: string, content: string): string {
  const trimmedTitle = title.trim();
  if (trimmedTitle) return trimmedTitle;
  const firstLine =
    content
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(Boolean) ?? content.trim();
  const collapsed = firstLine.replace(/\s+/g, ' ');
  if (collapsed.length <= AUTO_TITLE_MAX_LENGTH) return collapsed;
  return `${collapsed.slice(0, AUTO_TITLE_MAX_LENGTH - 1).trimEnd()}…`;
}

export function hasDistinctMemoryTitle(record: ManagedMemoryRecord): boolean {
  const title = record.title.trim();
  const content = record.content.trim();
  if (!title || !content) return false;
  if (title === content) return false;
  if (title.endsWith('…')) {
    const prefix = title.slice(0, -1).trim();
    if (prefix && content.replace(/\s+/g, ' ').startsWith(prefix)) return false;
  }
  return true;
}

function matchesQuery(record: ManagedMemoryRecord, query: string): boolean {
  if (!query) return true;
  return (
    record.title.toLocaleLowerCase().includes(query) ||
    record.content.toLocaleLowerCase().includes(query)
  );
}

function compareByUpdatedDesc(left: ManagedMemoryRecord, right: ManagedMemoryRecord): number {
  return parseMemoryTimestamp(right.updatedAt) - parseMemoryTimestamp(left.updatedAt);
}
