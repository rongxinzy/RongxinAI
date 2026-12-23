import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';

import type { ManagedMemoryListInput, ManagedMemoryRecord } from '../../shared/memory';
import {
  MemoryLifecycleStatus,
  MemoryScope,
  MemorySensitivity,
  PERSONAL_MEMORY_PROJECT_ID,
  type MemoryKind,
} from '../../shared/memory';
import {
  MemoryOutboxOperation,
  MemoryOutboxStatus,
  MemoryRecordStorageKind,
  SessionCheckpointSyncState,
  type MemoryOutboxOperation as MemoryOutboxOperationValue,
  type MemoryRecordStorageKind as MemoryRecordStorageKindValue,
  type MemorySourceKind,
} from './constants';
import {
  assertMemoryStatusTransition,
  canSupersedeMemoryId,
  canTransitionMemoryStatus,
  isTerminalMemoryStatus,
} from './memoryLifecycleFsm';
import {
  claimMemoryOutboxItem,
  getActiveOutboxLeases,
  releaseOutboxLease,
} from './memoryOutboxClaim';
import {
  commitMemoryForgetCompletion,
  commitMemoryOutboxConfirmation,
  type MemoryForgetCompletionInput,
  type MemoryOutboxConfirmationInput,
} from './memoryOutboxConfirmation';
import {
  clampScore,
  escapeLikePattern,
  isCurrentAtomicMetadata,
  isCurrentSemanticSessionMetadata,
  mapCandidate,
  mapLink,
  mapOutbox,
  nullableString,
  parseMetadata,
  type MemoryOutboxItem,
  type MemoryOutboxRow,
  type SqlRow,
} from './repositoryMappers';
import { ensureMemorySchema } from './repositorySchema';
import {
  checkpointReceipt,
  commitSessionCheckpoint,
  getLatestSessionCheckpoint,
  getSessionCheckpoint,
  maxConfirmedSessionCheckpointSequence as readConfirmedSessionCheckpointSequence,
  maxSessionCheckpointSequence as readMaxSessionCheckpointSequence,
  migrateSessionCheckpointStorage,
  updateSessionCheckpointDelivery,
  type SessionCheckpointCommitInput,
  type SessionCheckpointReceipt,
  type SessionCheckpointRecord,
} from './sessionCheckpointRepository';
import { SessionLifecycleStore } from './sessionLifecycleRepository';

export type { MemoryOutboxItem };

export interface MemoryProjectionInput {
  title: string;
  content: string;
  kind: MemoryKind;
  topicKey?: string;
  importance?: number;
  confidence?: number;
  sensitivity?: (typeof MemorySensitivity)[keyof typeof MemorySensitivity];
  expiresAt?: string;
}

export interface MemoryLinkInput extends MemoryProjectionInput {
  id?: string;
  memoryId: number;
  projectId: string;
  scope: MemoryScope;
  sessionId: string;
  sourceKind: MemorySourceKind;
  taskId?: string;
  runId?: string;
  artifactId?: string;
  approvalId?: string;
  promotedFromLinkId?: string;
  promotionSourceProjectId?: string;
  promotionSourceSessionId?: string;
  metadata?: Record<string, unknown>;
}

export interface PersonalMemoryCandidateInput extends MemoryProjectionInput {
  id?: string;
  projectId?: string;
  projectRoot?: string;
  scope?: MemoryScope;
  sessionId: string;
  sourceKind: MemorySourceKind;
  taskId?: string;
  runId?: string;
  artifactId?: string;
  approvalId?: string;
  supersedesLinkId?: string;
  promotedFromLinkId?: string;
  promotionSourceProjectId?: string;
  promotionSourceSessionId?: string;
  metadata?: Record<string, unknown>;
}

export interface ManagedMemoryQuery extends ManagedMemoryListInput {
  projectIds?: string[];
}

export interface MemoryRecallMetadata {
  importance: number;
  updatedAt: string;
}

export interface MemoryMigrationRecord {
  memory: ManagedMemoryRecord;
  storageKind: MemoryRecordStorageKindValue;
  metadata: Record<string, unknown>;
  supersedesLinkId: string | null;
  promotedFromLinkId: string | null;
}

export interface RecallableMemoryFilter {
  projectId: string;
  memoryIds: number[];
  scope: MemoryScope;
  sessionId?: string;
}

export class MemoryRepository {
  readonly lifecycle: SessionLifecycleStore;

  constructor(private readonly db: Database.Database) {
    ensureMemorySchema(this.db);
    if (typeof this.db.prepare === 'function') migrateSessionCheckpointStorage(this.db);
    this.lifecycle = new SessionLifecycleStore(this.db);
  }

  saveSessionCheckpoint(input: SessionCheckpointCommitInput): SessionCheckpointReceipt {
    return checkpointReceipt(commitSessionCheckpoint(this.db, input));
  }

  getSessionCheckpoint(id: string): SessionCheckpointRecord | null {
    return getSessionCheckpoint(this.db, id);
  }

  getLatestSessionCheckpoint(sessionId: string, projectId: string): SessionCheckpointRecord | null {
    return getLatestSessionCheckpoint(this.db, sessionId, projectId);
  }

  createLink(input: MemoryLinkInput): string {
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO memory_links (
          id, memory_id, project_id, scope, session_id, source_kind,
          task_id, run_id, artifact_id, approval_id, status, title, content,
          kind, topic_key, importance, confidence, sensitivity, expires_at,
          promoted_from_link_id, promotion_source_project_id,
          promotion_source_session_id, metadata_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          memory_id = excluded.memory_id,
          status = excluded.status,
          title = excluded.title,
          content = excluded.content,
          kind = excluded.kind,
          topic_key = excluded.topic_key,
          importance = excluded.importance,
          confidence = excluded.confidence,
          sensitivity = excluded.sensitivity,
          expires_at = excluded.expires_at,
          promoted_from_link_id = excluded.promoted_from_link_id,
          promotion_source_project_id = excluded.promotion_source_project_id,
          promotion_source_session_id = excluded.promotion_source_session_id,
          metadata_json = excluded.metadata_json,
          updated_at = excluded.updated_at
          WHERE memory_links.status = ?`,
      )
      .run(
        id,
        input.memoryId,
        input.projectId,
        input.scope,
        input.sessionId,
        input.sourceKind,
        input.taskId ?? null,
        input.runId ?? null,
        input.artifactId ?? null,
        input.approvalId ?? null,
        MemoryLifecycleStatus.Active,
        input.title,
        input.content,
        input.kind,
        input.topicKey ?? null,
        clampScore(input.importance),
        clampScore(input.confidence),
        input.sensitivity ?? MemorySensitivity.Normal,
        input.expiresAt ?? null,
        input.promotedFromLinkId ?? null,
        input.promotionSourceProjectId ?? null,
        input.promotionSourceSessionId ?? null,
        JSON.stringify(input.metadata ?? {}),
        now,
        now,
        MemoryLifecycleStatus.Active,
      );
    return id;
  }

  confirmOutboxDelivery(input: MemoryOutboxConfirmationInput): void {
    commitMemoryOutboxConfirmation(this.db, this, input);
  }

  completeForget(input: MemoryForgetCompletionInput): void {
    commitMemoryForgetCompletion(this.db, this, input);
  }

  createPersonalCandidate(input: PersonalMemoryCandidateInput): string {
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO memory_candidates (
          id, project_id, project_root, scope, session_id, source_kind,
          task_id, run_id, artifact_id, approval_id,
          status, title, content, kind, topic_key, importance, confidence,
          sensitivity, expires_at, supersedes_link_id, promoted_from_link_id,
          promotion_source_project_id, promotion_source_session_id, metadata_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.projectId ?? PERSONAL_MEMORY_PROJECT_ID,
        input.projectRoot ?? '',
        input.scope ?? MemoryScope.Personal,
        input.sessionId,
        input.sourceKind,
        input.taskId ?? null,
        input.runId ?? null,
        input.artifactId ?? null,
        input.approvalId ?? null,
        MemoryLifecycleStatus.NeedsReview,
        input.title,
        input.content,
        input.kind,
        input.topicKey ?? null,
        clampScore(input.importance),
        clampScore(input.confidence),
        input.sensitivity ?? MemorySensitivity.Normal,
        input.expiresAt ?? null,
        input.supersedesLinkId ?? null,
        input.promotedFromLinkId ?? null,
        input.promotionSourceProjectId ?? null,
        input.promotionSourceSessionId ?? null,
        JSON.stringify(input.metadata ?? {}),
        now,
        now,
      );
    return id;
  }

  getCandidate(id: string): ManagedMemoryRecord | null {
    const row = this.db.prepare('SELECT * FROM memory_candidates WHERE id = ?').get(id) as
      | SqlRow
      | undefined;
    return row ? mapCandidate(row, this.getDelivery(id)) : null;
  }

  updateCandidate(
    id: string,
    input: Pick<MemoryProjectionInput, 'title' | 'content' | 'kind' | 'sensitivity'>,
  ): ManagedMemoryRecord | null {
    return this.db.transaction(() => {
      const sensitivity = input.sensitivity ?? MemorySensitivity.Normal;
      const result = this.db
        .prepare(
          `UPDATE memory_candidates
           SET title = ?, content = ?, kind = ?, sensitivity = ?, updated_at = ?
           WHERE id = ? AND status = ?`,
        )
        .run(
          input.title,
          input.content,
          input.kind,
          sensitivity,
          new Date().toISOString(),
          id,
          MemoryLifecycleStatus.NeedsReview,
        );
      if (result.changes === 0) return null;
      const pendingRows = this.db
        .prepare(
          `SELECT id, payload_json FROM memory_outbox
           WHERE link_id = ? AND status = ? AND operation IN (?, ?)`,
        )
        .all(
          id,
          MemoryOutboxStatus.Pending,
          MemoryOutboxOperation.Confirm,
          MemoryOutboxOperation.Supersede,
        ) as Array<{ id: string; payload_json: string }>;
      for (const row of pendingRows) {
        try {
          const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
          payload.title = input.title;
          payload.content = input.content;
          payload.type = input.kind;
          payload.sensitivity = sensitivity;
          this.db
            .prepare('UPDATE memory_outbox SET payload_json = ? WHERE id = ? AND status = ?')
            .run(JSON.stringify(payload), row.id, MemoryOutboxStatus.Pending);
        } catch {
          this.db
            .prepare('DELETE FROM memory_outbox WHERE id = ? AND status = ?')
            .run(row.id, MemoryOutboxStatus.Pending);
          releaseOutboxLease(this.db, row.id);
        }
      }
      return this.getCandidate(id);
    })();
  }

  getCandidateDetails(id: string): {
    supersedesLinkId: string | null;
    promotedFromLinkId: string | null;
    promotionSourceProjectId: string | null;
    promotionSourceSessionId: string | null;
    projectRoot: string;
    metadata: Record<string, unknown>;
  } | null {
    const row = this.db
      .prepare(
        `SELECT supersedes_link_id, promoted_from_link_id, promotion_source_project_id,
                promotion_source_session_id, project_root, metadata_json
         FROM memory_candidates WHERE id = ?`,
      )
      .get(id) as
      | {
          supersedes_link_id: string | null;
          promoted_from_link_id: string | null;
          promotion_source_project_id: string | null;
          promotion_source_session_id: string | null;
          project_root: string;
          metadata_json: string;
        }
      | undefined;
    return row
      ? {
          supersedesLinkId: row.supersedes_link_id,
          promotedFromLinkId: row.promoted_from_link_id,
          promotionSourceProjectId: row.promotion_source_project_id,
          promotionSourceSessionId: row.promotion_source_session_id,
          projectRoot: row.project_root,
          metadata: JSON.parse(row.metadata_json) as Record<string, unknown>,
        }
      : null;
  }

  getLink(id: string): ManagedMemoryRecord | null {
    this.expireDue();
    const row = this.db.prepare('SELECT * FROM memory_links WHERE id = ?').get(id) as
      | SqlRow
      | undefined;
    return row ? mapLink(row, this.getDelivery(id)) : null;
  }

  getLinkMetadata(id: string): Record<string, unknown> {
    const row = this.db.prepare('SELECT metadata_json FROM memory_links WHERE id = ?').get(id) as
      | { metadata_json: string }
      | undefined;
    return row ? (JSON.parse(row.metadata_json) as Record<string, unknown>) : {};
  }

  findActiveTopic(
    projectId: string,
    scope: MemoryScope,
    topicKey: string,
  ): ManagedMemoryRecord | null {
    this.expireDue();
    const row = this.db
      .prepare(
        `SELECT * FROM memory_links
         WHERE project_id = ? AND scope = ? AND topic_key = ? AND status = ?
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(projectId, scope, topicKey, MemoryLifecycleStatus.Active) as SqlRow | undefined;
    return row ? mapLink(row, this.getDelivery(String(row.id))) : null;
  }

  findLinkByMemoryId(memoryId: number): ManagedMemoryRecord | null {
    this.expireDue();
    const row = this.db
      .prepare(
        `SELECT * FROM memory_links
         WHERE memory_id = ?
         ORDER BY CASE status WHEN ? THEN 0 ELSE 1 END, updated_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(memoryId, MemoryLifecycleStatus.Active) as SqlRow | undefined;
    return row ? mapLink(row, this.getDelivery(String(row.id))) : null;
  }

  maxSessionCheckpointSequence(sessionId: string): number {
    return readMaxSessionCheckpointSequence(this.db, sessionId);
  }

  maxConfirmedSessionCheckpointSequence(sessionId: string): number {
    return readConfirmedSessionCheckpointSequence(this.db, sessionId);
  }

  cancelPendingWriteOutboxForLink(linkId: string, options?: { excludeOutboxId?: string }): number {
    return this.db.transaction(() => {
      const rows = options?.excludeOutboxId
        ? (this.db
            .prepare(
              `SELECT id FROM memory_outbox
               WHERE link_id = ? AND status = ? AND operation IN (?, ?, ?) AND id <> ?`,
            )
            .all(
              linkId,
              MemoryOutboxStatus.Pending,
              MemoryOutboxOperation.Confirm,
              MemoryOutboxOperation.Supersede,
              MemoryOutboxOperation.SessionSummary,
              options.excludeOutboxId,
            ) as Array<{ id: string }>)
        : (this.db
            .prepare(
              `SELECT id FROM memory_outbox
               WHERE link_id = ? AND status = ? AND operation IN (?, ?, ?)`,
            )
            .all(
              linkId,
              MemoryOutboxStatus.Pending,
              MemoryOutboxOperation.Confirm,
              MemoryOutboxOperation.Supersede,
              MemoryOutboxOperation.SessionSummary,
            ) as Array<{ id: string }>);
      if (rows.length === 0) return 0;
      const placeholders = rows.map(() => '?').join(', ');
      const result = this.db
        .prepare(`DELETE FROM memory_outbox WHERE id IN (${placeholders})`)
        .run(...rows.map(row => row.id));
      for (const row of rows) {
        releaseOutboxLease(this.db, row.id);
      }
      return result.changes;
    })();
  }

  deleteCandidate(id: string, options?: { excludeOutboxId?: string }): void {
    this.db.transaction(() => {
      const rows = options?.excludeOutboxId
        ? (this.db
            .prepare('SELECT id FROM memory_outbox WHERE link_id = ? AND status = ? AND id <> ?')
            .all(id, MemoryOutboxStatus.Pending, options.excludeOutboxId) as Array<{ id: string }>)
        : (this.db
            .prepare('SELECT id FROM memory_outbox WHERE link_id = ? AND status = ?')
            .all(id, MemoryOutboxStatus.Pending) as Array<{ id: string }>);
      if (rows.length > 0) {
        const placeholders = rows.map(() => '?').join(', ');
        this.db
          .prepare(`DELETE FROM memory_outbox WHERE id IN (${placeholders})`)
          .run(...rows.map(row => row.id));
        for (const row of rows) {
          releaseOutboxLease(this.db, row.id);
        }
      }
      this.db.prepare('DELETE FROM memory_candidates WHERE id = ?').run(id);
    })();
  }

  rejectCandidate(id: string): void {
    this.db.transaction(() => {
      this.deleteCandidate(id);
      this.recordImportRejection(id);
    })();
  }

  recordImportRejection(id: string): void {
    this.db
      .prepare(
        `INSERT INTO memory_import_rejections (id, rejected_at)
         VALUES (?, ?)
         ON CONFLICT(id) DO UPDATE SET rejected_at = excluded.rejected_at`,
      )
      .run(id, new Date().toISOString());
  }

  hasImportRejection(id: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM memory_import_rejections WHERE id = ?').get(id));
  }

  claimOutbox(id: string) {
    return claimMemoryOutboxItem(this.db, id);
  }

  enqueue(
    operation: MemoryOutboxOperationValue,
    payload: Record<string, unknown>,
    linkId?: string,
  ): string {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO memory_outbox (id, link_id, operation, payload_json, status, available_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        linkId ?? null,
        operation,
        JSON.stringify(payload),
        MemoryOutboxStatus.Pending,
        new Date().toISOString(),
        new Date().toISOString(),
      );
    return id;
  }

  listPending(limit = 20): MemoryOutboxItem[] {
    const rows = this.db
      .prepare(
        `SELECT id, link_id, operation, payload_json, status, attempts, available_at, last_error
         FROM memory_outbox
         WHERE status = ? AND available_at <= ?
         ORDER BY CASE operation WHEN ? THEN 1 ELSE 0 END, created_at ASC, rowid ASC
         LIMIT ?`,
      )
      .all(
        MemoryOutboxStatus.Pending,
        new Date().toISOString(),
        MemoryOutboxOperation.FinalizeSession,
        limit,
      ) as MemoryOutboxRow[];
    return rows.map(mapOutbox);
  }

  nextPendingAvailableAt(): string | null {
    const row = this.db
      .prepare('SELECT MIN(available_at) AS available_at FROM memory_outbox WHERE status = ?')
      .get(MemoryOutboxStatus.Pending) as { available_at: string | null };
    return row.available_at;
  }

  findPendingByLinkId(
    linkId: string,
    operation: MemoryOutboxOperationValue,
  ): MemoryOutboxItem | null {
    const row = this.db
      .prepare(
        `SELECT id, link_id, operation, payload_json, status, attempts, available_at, last_error
         FROM memory_outbox
         WHERE link_id = ? AND operation = ? AND status = ?
         ORDER BY created_at ASC, rowid ASC
         LIMIT 1`,
      )
      .get(linkId, operation, MemoryOutboxStatus.Pending) as MemoryOutboxRow | undefined;
    return row ? mapOutbox(row) : null;
  }

  markCompleted(id: string, expectedAvailableAt?: string): boolean {
    return this.updateOutboxFenced(
      id,
      expectedAvailableAt,
      'status = ?, completed_at = ?, last_error = NULL',
      [MemoryOutboxStatus.Completed, new Date().toISOString()],
      MemoryOutboxStatus.Completed,
      null,
    );
  }

  markSuperseded(id: string, expectedAvailableAt?: string): boolean {
    return this.updateOutboxFenced(
      id,
      expectedAvailableAt,
      'status = ?, last_error = NULL',
      [MemoryOutboxStatus.Completed],
      SessionCheckpointSyncState.Superseded,
      null,
    );
  }

  markRetry(id: string, attempts: number, error: string, expectedAvailableAt?: string): boolean {
    const nextAttemptAt = new Date(Date.now() + Math.min(60_000, 1_000 * 2 ** attempts));
    return this.updateOutboxFenced(
      id,
      expectedAvailableAt,
      'attempts = ?, available_at = ?, last_error = ?',
      [attempts, nextAttemptAt.toISOString(), error],
      MemoryOutboxStatus.Pending,
      error,
    );
  }

  markFailed(id: string, error: string, expectedAvailableAt?: string): boolean {
    return this.updateOutboxFenced(
      id,
      expectedAvailableAt,
      'status = ?, last_error = ?',
      [MemoryOutboxStatus.Failed, error],
      MemoryOutboxStatus.Failed,
      error,
    );
  }

  private updateOutboxFenced(
    id: string,
    expectedAvailableAt: string | undefined,
    setClause: string,
    setParams: unknown[],
    checkpointStatus: string,
    checkpointError: string | null,
  ): boolean {
    return this.db.transaction(() => {
      const sql = expectedAvailableAt
        ? `UPDATE memory_outbox SET ${setClause} WHERE id = ? AND status = ? AND available_at = ?`
        : `UPDATE memory_outbox SET ${setClause} WHERE id = ? AND status = ?`;
      const params = expectedAvailableAt
        ? [...setParams, id, MemoryOutboxStatus.Pending, expectedAvailableAt]
        : [...setParams, id, MemoryOutboxStatus.Pending];
      const result = this.db.prepare(sql).run(...params);
      if (result.changes !== 1) return false;
      releaseOutboxLease(this.db, id, expectedAvailableAt);
      updateSessionCheckpointDelivery(this.db, id, checkpointStatus, checkpointError);
      return true;
    })();
  }

  makePendingAvailable(): void {
    const now = new Date().toISOString();
    const activeLeases = getActiveOutboxLeases(this.db, now);
    if (activeLeases.length === 0) {
      this.db
        .prepare('UPDATE memory_outbox SET available_at = ? WHERE status = ?')
        .run(now, MemoryOutboxStatus.Pending);
      return;
    }
    const guards = activeLeases.map(() => 'NOT (id = ? AND available_at = ?)').join(' AND ');
    this.db
      .prepare(`UPDATE memory_outbox SET available_at = ? WHERE status = ? AND ${guards}`)
      .run(now, MemoryOutboxStatus.Pending, ...activeLeases.flat());
  }

  listManaged(input: ManagedMemoryQuery = {}): ManagedMemoryRecord[] {
    this.expireDue();
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (input.scope) {
      conditions.push('scope = ?');
      params.push(input.scope);
    }
    if (input.status) {
      conditions.push('status = ?');
      params.push(input.status);
    }
    if (input.projectIds && input.projectIds.length > 0) {
      conditions.push(`project_id IN (${input.projectIds.map(() => '?').join(', ')})`);
      params.push(...input.projectIds);
    }
    const query = input.query?.trim().toLocaleLowerCase();
    if (query) {
      conditions.push("(LOWER(title) LIKE ? ESCAPE '\\' OR LOWER(content) LIKE ? ESCAPE '\\')");
      const pattern = `%${escapeLikePattern(query)}%`;
      params.push(pattern, pattern);
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
    const links = this.db
      .prepare(`SELECT * FROM memory_links${where} ORDER BY updated_at DESC`)
      .all(...params) as SqlRow[];
    const candidates = this.db
      .prepare(`SELECT * FROM memory_candidates${where} ORDER BY updated_at DESC`)
      .all(...params) as SqlRow[];
    const records = [
      ...links.map(row => mapLink(row, this.getDelivery(String(row.id)))),
      ...candidates.map(row => mapCandidate(row, this.getDelivery(String(row.id)))),
    ];
    return records.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  listSessionSummaryBackfillRecords(): MemoryMigrationRecord[] {
    this.expireDue();
    const rows = this.db
      .prepare(
        `SELECT * FROM memory_links
         WHERE status = ? AND scope = ?
         ORDER BY created_at`,
      )
      .all(MemoryLifecycleStatus.Active, MemoryScope.Session) as SqlRow[];
    return rows
      .filter(row => !isCurrentSemanticSessionMetadata(parseMetadata(row.metadata_json)))
      .map<MemoryMigrationRecord>(row => ({
        memory: mapLink(row, this.getDelivery(String(row.id))),
        storageKind: MemoryRecordStorageKind.Link,
        metadata: parseMetadata(row.metadata_json),
        supersedesLinkId: null,
        promotedFromLinkId: nullableString(row.promoted_from_link_id),
      }));
  }

  updateMigrationRecordMetadata(
    id: string,
    storageKind: MemoryRecordStorageKindValue,
    metadata: Record<string, unknown>,
  ): void {
    const table =
      storageKind === MemoryRecordStorageKind.Link ? 'memory_links' : 'memory_candidates';
    this.db
      .prepare(`UPDATE ${table} SET metadata_json = ?, updated_at = ? WHERE id = ?`)
      .run(JSON.stringify(metadata), new Date().toISOString(), id);
  }

  isCurrentSemanticMemoryLink(id: string, scope: MemoryScope): boolean {
    const metadata = this.getLinkMetadata(id);
    return scope === MemoryScope.Session
      ? isCurrentSemanticSessionMetadata(metadata)
      : isCurrentAtomicMetadata(metadata);
  }

  filterRecallableMemoryIds(input: RecallableMemoryFilter): Set<number> {
    if (input.memoryIds.length === 0) return new Set();
    this.expireDue();
    const placeholders = input.memoryIds.map(() => '?').join(', ');
    const sessionClause = input.scope === MemoryScope.Session ? ' AND session_id = ?' : '';
    if (input.scope === MemoryScope.Session && !input.sessionId) return new Set();
    const parameters = [
      input.projectId,
      MemoryLifecycleStatus.Active,
      input.scope,
      ...input.memoryIds,
      ...(input.scope === MemoryScope.Session ? [input.sessionId] : []),
    ];
    const rows = this.db
      .prepare(
        `SELECT memory_id, metadata_json FROM memory_links
         WHERE project_id = ? AND status = ? AND scope = ?
           AND memory_id IN (${placeholders})${sessionClause}`,
      )
      .all(...parameters) as Array<{ memory_id: number; metadata_json: string }>;
    return new Set(
      rows
        .filter(row =>
          input.scope === MemoryScope.Session
            ? isCurrentSemanticSessionMetadata(parseMetadata(row.metadata_json))
            : isCurrentAtomicMetadata(parseMetadata(row.metadata_json)),
        )
        .map(row => row.memory_id),
    );
  }

  getRecallMetadata(projectId: string, memoryIds: number[]): Map<number, MemoryRecallMetadata> {
    if (memoryIds.length === 0) return new Map();
    this.expireDue();
    const placeholders = memoryIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT memory_id, importance, updated_at FROM memory_links
         WHERE project_id = ? AND status = ? AND memory_id IN (${placeholders})`,
      )
      .all(projectId, MemoryLifecycleStatus.Active, ...memoryIds) as Array<{
      memory_id: number;
      importance: number;
      updated_at: string;
    }>;
    return new Map(
      rows.map(row => [row.memory_id, { importance: row.importance, updatedAt: row.updated_at }]),
    );
  }

  setLinkStatus(id: string, status: MemoryLifecycleStatus, supersededBy?: string): void {
    this.db.transaction(() => {
      this.expireDue();
      const current = this.db
        .prepare('SELECT status, superseded_by FROM memory_links WHERE id = ?')
        .get(id) as { status: MemoryLifecycleStatus; superseded_by: string | null } | undefined;
      if (!current) return;
      if (isTerminalMemoryStatus(current.status) && status === MemoryLifecycleStatus.Deleted) {
        this.cancelPendingWriteOutboxForLink(id);
        this.db.prepare('DELETE FROM memory_checkpoints WHERE id = ?').run(id);
        return;
      }
      assertMemoryStatusTransition(current.status, status);
      if (status === MemoryLifecycleStatus.Superseded && !canSupersedeMemoryId(supersededBy, id)) {
        throw new Error('A memory cannot supersede itself.');
      }
      const nextSupersededBy =
        status === MemoryLifecycleStatus.Superseded
          ? (supersededBy ?? null)
          : status === MemoryLifecycleStatus.Deleted
            ? current.superseded_by
            : null;
      this.db
        .prepare(
          `UPDATE memory_links
           SET status = ?, superseded_by = ?, updated_at = ?
           WHERE id = ? AND status = ?`,
        )
        .run(status, nextSupersededBy, new Date().toISOString(), id, current.status);
      if (status === MemoryLifecycleStatus.Deleted) {
        this.cancelPendingWriteOutboxForLink(id);
        this.db.prepare('DELETE FROM memory_checkpoints WHERE id = ?').run(id);
      }
    })();
  }

  supersedeActiveTopic(
    projectId: string,
    scope: MemoryScope,
    topicKey: string,
    replacementId: string,
  ): void {
    this.db
      .prepare(
        `UPDATE memory_links
         SET status = ?, superseded_by = ?, updated_at = ?
         WHERE project_id = ? AND scope = ? AND topic_key = ? AND id <> ? AND status = ?`,
      )
      .run(
        MemoryLifecycleStatus.Superseded,
        replacementId,
        new Date().toISOString(),
        projectId,
        scope,
        topicKey,
        replacementId,
        MemoryLifecycleStatus.Active,
      );
  }

  restoreLink(id: string): void {
    this.expireDue();
    const current = this.db.prepare('SELECT status FROM memory_links WHERE id = ?').get(id) as
      | { status: MemoryLifecycleStatus }
      | undefined;
    if (!current || !canTransitionMemoryStatus(current.status, MemoryLifecycleStatus.Active)) {
      return;
    }
    this.db
      .prepare(
        `UPDATE memory_links
         SET status = ?, expires_at = NULL, superseded_by = NULL, updated_at = ?
         WHERE id = ? AND status IN (?, ?)`,
      )
      .run(
        MemoryLifecycleStatus.Active,
        new Date().toISOString(),
        id,
        MemoryLifecycleStatus.Archived,
        MemoryLifecycleStatus.Expired,
      );
  }

  deleteLink(id: string): void {
    this.db.transaction(() => {
      this.cancelPendingWriteOutboxForLink(id);
      this.db.prepare('DELETE FROM memory_checkpoints WHERE id = ?').run(id);
      this.db.prepare('DELETE FROM memory_links WHERE id = ?').run(id);
    })();
  }

  deleteSessionMemoryData(sessionIds: readonly string[]): void {
    if (sessionIds.length === 0) return;
    const placeholders = sessionIds.map(() => '?').join(', ');
    this.db.transaction(() => {
      const pendingRows = this.db
        .prepare(
          `SELECT id FROM memory_outbox
           WHERE status = ? AND operation = ?
             AND json_extract(payload_json, '$.sessionId') IN (${placeholders})`,
        )
        .all(
          MemoryOutboxStatus.Pending,
          MemoryOutboxOperation.SessionSummary,
          ...sessionIds,
        ) as Array<{ id: string }>;
      if (pendingRows.length > 0) {
        const outboxPlaceholders = pendingRows.map(() => '?').join(', ');
        this.db
          .prepare(`DELETE FROM memory_outbox WHERE id IN (${outboxPlaceholders})`)
          .run(...pendingRows.map(row => row.id));
        for (const row of pendingRows) {
          releaseOutboxLease(this.db, row.id);
        }
      }
      this.db
        .prepare(`DELETE FROM memory_checkpoints WHERE session_id IN (${placeholders})`)
        .run(...sessionIds);
      this.db
        .prepare(`DELETE FROM memory_links WHERE session_id IN (${placeholders}) AND scope = ?`)
        .run(...sessionIds, MemoryScope.Session);
    })();
  }

  countLinks(projectId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS count FROM memory_links WHERE project_id = ? AND status = ?')
      .get(projectId, MemoryLifecycleStatus.Active) as { count: number };
    return row.count;
  }

  private expireDue(): void {
    this.db
      .prepare(
        `UPDATE memory_links SET status = ?, updated_at = ?
         WHERE status = ? AND expires_at IS NOT NULL AND expires_at <= ?`,
      )
      .run(
        MemoryLifecycleStatus.Expired,
        new Date().toISOString(),
        MemoryLifecycleStatus.Active,
        new Date().toISOString(),
      );
  }

  private getDelivery(linkId: string): { status: string; error: string | null } | null {
    const row = this.db
      .prepare(
        `SELECT status, last_error AS error FROM memory_outbox
         WHERE link_id = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(linkId) as { status: string; error: string | null } | undefined;
    return row ?? null;
  }
}
