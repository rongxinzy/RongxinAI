import type { ManagedMemoryRecord } from '../../shared/memory';
import { MemoryScope, MemorySummaryFormat } from '../../shared/memory';
import {
  ATOMIC_MEMORY_EXTRACTOR_VERSION,
  MemoryExtractorKind,
  SESSION_MEMORY_EXTRACTOR_VERSION,
  type MemoryOutboxOperation,
} from './constants';
import { EXPLICIT_MEMORY_SOURCE } from './explicitUserRequestedMemory';

export interface MemoryOutboxItem {
  id: string;
  linkId: string | null;
  operation: MemoryOutboxOperation;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  availableAt: string;
  lastError: string | null;
}

export interface MemoryOutboxRow {
  id: string;
  link_id: string | null;
  operation: MemoryOutboxOperation;
  payload_json: string;
  status: string;
  attempts: number;
  available_at: string;
  last_error: string | null;
}

export type SqlRow = Record<string, unknown>;

export function mapOutbox(row: MemoryOutboxRow): MemoryOutboxItem {
  return {
    id: row.id,
    linkId: row.link_id,
    operation: row.operation,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    status: row.status,
    attempts: row.attempts,
    availableAt: row.available_at,
    lastError: row.last_error,
  };
}

export function mapLink(
  row: SqlRow,
  delivery: { status: string; error: string | null } | null,
): ManagedMemoryRecord {
  return mapRecord(row, delivery, Number(row.memory_id), String(row.project_id), String(row.scope));
}

export function mapCandidate(
  row: SqlRow,
  delivery: { status: string; error: string | null } | null,
): ManagedMemoryRecord {
  return mapRecord(row, delivery, null, String(row.project_id), String(row.scope));
}

function mapRecord(
  row: SqlRow,
  delivery: { status: string; error: string | null } | null,
  memoryId: number | null,
  projectId: string,
  scope: string,
): ManagedMemoryRecord {
  const metadata = parseMetadata(row.metadata_json);
  return {
    id: String(row.id),
    memoryId,
    projectId,
    scope: scope as ManagedMemoryRecord['scope'],
    sessionId: String(row.session_id),
    sourceKind: String(row.source_kind) as ManagedMemoryRecord['sourceKind'],
    taskId: nullableString(row.task_id),
    runId: nullableString(row.run_id),
    artifactId: nullableString(row.artifact_id),
    approvalId: nullableString(row.approval_id),
    status: String(row.status) as ManagedMemoryRecord['status'],
    title: String(row.title),
    content: String(row.content),
    kind: String(row.kind) as ManagedMemoryRecord['kind'],
    topicKey: nullableString(row.topic_key),
    importance: Number(row.importance),
    confidence: Number(row.confidence),
    sensitivity: String(row.sensitivity) as ManagedMemoryRecord['sensitivity'],
    expiresAt: nullableString(row.expires_at),
    supersededBy: nullableString(row.superseded_by),
    promotedFromLinkId: nullableString(row.promoted_from_link_id),
    promotionSourceProjectId: nullableString(row.promotion_source_project_id),
    promotionSourceSessionId: nullableString(row.promotion_source_session_id),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    deliveryStatus: delivery ? (delivery.status as ManagedMemoryRecord['deliveryStatus']) : null,
    deliveryError: delivery?.error ?? null,
    summaryFormat:
      scope === MemoryScope.Session
        ? isCurrentSemanticSessionMetadata(metadata)
          ? MemorySummaryFormat.Semantic
          : MemorySummaryFormat.Legacy
        : null,
  };
}

export function parseMetadata(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function isCurrentSemanticSessionMetadata(metadata: Record<string, unknown>): boolean {
  const digest = metadata.digest as Record<string, unknown> | null;
  const isAgentCheckpoint =
    metadata.format === 'agent-checkpoint' || metadata.format === 'fallback-run-record';
  return (
    isAgentCheckpoint ||
    (metadata.extractorVersion === SESSION_MEMORY_EXTRACTOR_VERSION &&
      Array.isArray(metadata.sourceMessageIds) &&
      digest !== null &&
      typeof digest === 'object' &&
      !Array.isArray(digest) &&
      digest.shouldSave === true &&
      digest.goal !== null &&
      typeof digest.goal === 'object' &&
      digest.currentState !== null &&
      typeof digest.currentState === 'object')
  );
}

export function isCurrentAtomicMetadata(metadata: Record<string, unknown>): boolean {
  if (metadata.manual === true) return true;
  // Explicit "remember this" saves (pi memory tool) are user-confirmed, not extractor output.
  if (metadata.source === EXPLICIT_MEMORY_SOURCE) return true;
  const candidate =
    metadata.extractorKind === MemoryExtractorKind.Atomic ? metadata : metadata.extraction;
  return Boolean(
    candidate &&
    typeof candidate === 'object' &&
    !Array.isArray(candidate) &&
    (candidate as Record<string, unknown>).extractorKind === MemoryExtractorKind.Atomic &&
    (candidate as Record<string, unknown>).extractorVersion === ATOMIC_MEMORY_EXTRACTOR_VERSION,
  );
}

export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, match => `\\${match}`);
}

export function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

export function clampScore(value: number | undefined): number {
  return Math.max(0, Math.min(1, value ?? 0.5));
}
