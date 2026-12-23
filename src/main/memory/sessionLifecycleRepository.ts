import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';

import { MemoryLifecycleStatus } from '../../shared/memory';
import { runMigrations } from '../sqliteMigrations';
import { isOutboxLeaseActive, releaseOutboxLease } from './memoryOutboxClaim';
import type { FinalizeSessionPayload } from './memoryOutboxPayloads';
import { MemoryOutboxOperation, MemoryOutboxStatus } from './constants';

export interface RuntimeSessionIdentityInput {
  localSessionId: string;
  runtimeSessionId: string;
  projectId: string;
  projectRoot: string;
  makeCurrent?: boolean;
}

export interface SessionFinalizationInput {
  sessionId: string;
  projectId: string;
  summary: string;
}

function migrateSessionLifecycleStorage(db: Database.Database): void {
  runMigrations(db, 'memory', [
    {
      version: 3,
      name: 'session-lifecycle-and-finalization-outbox',
      up: database => {
        database.exec(`
          CREATE TABLE IF NOT EXISTS memory_runtime_sessions (
            local_session_id TEXT PRIMARY KEY,
            runtime_session_id TEXT NOT NULL UNIQUE,
            project_id TEXT NOT NULL,
            project_root TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS memory_session_finalizations (
            runtime_session_id TEXT PRIMARY KEY,
            local_session_id TEXT NOT NULL,
            project_id TEXT NOT NULL,
            summary TEXT NOT NULL,
            status TEXT NOT NULL,
            error TEXT,
            created_at TEXT NOT NULL
          );
        `);
      },
    },
    {
      version: 4,
      name: 'runtime-session-history-and-current-pointer',
      up: database => {
        database.exec(`
          CREATE TABLE memory_runtime_sessions_v4 (
            local_session_id TEXT NOT NULL,
            runtime_session_id TEXT NOT NULL UNIQUE,
            project_id TEXT NOT NULL,
            project_root TEXT NOT NULL,
            is_current INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            PRIMARY KEY(local_session_id, runtime_session_id)
          );
          INSERT INTO memory_runtime_sessions_v4 (
            local_session_id, runtime_session_id, project_id, project_root, is_current, updated_at
          )
          SELECT local_session_id, runtime_session_id, project_id, project_root, 1, updated_at
          FROM memory_runtime_sessions;
          DROP TABLE memory_runtime_sessions;
          ALTER TABLE memory_runtime_sessions_v4 RENAME TO memory_runtime_sessions;
          CREATE UNIQUE INDEX idx_memory_runtime_sessions_current
            ON memory_runtime_sessions(local_session_id) WHERE is_current = 1;
        `);
      },
    },
  ]);
}

function saveRuntimeSessionIdentity(
  db: Database.Database,
  input: RuntimeSessionIdentityInput,
): void {
  db.transaction(() => {
    const makeCurrent = input.makeCurrent !== false;
    if (makeCurrent) {
      db.prepare(`UPDATE memory_runtime_sessions SET is_current = 0
        WHERE local_session_id = ? AND is_current = 1 AND runtime_session_id <> ?`).run(
        input.localSessionId,
        input.runtimeSessionId,
      );
    }
    db.prepare(
      `INSERT INTO memory_runtime_sessions (
        local_session_id, runtime_session_id, project_id, project_root, is_current, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(local_session_id, runtime_session_id) DO UPDATE SET
        project_id = excluded.project_id,
        project_root = excluded.project_root,
        is_current = MAX(memory_runtime_sessions.is_current, excluded.is_current),
        updated_at = excluded.updated_at
      WHERE memory_runtime_sessions.project_id <> excluded.project_id
        OR memory_runtime_sessions.project_root <> excluded.project_root
        OR memory_runtime_sessions.is_current < excluded.is_current`,
    ).run(
      input.localSessionId,
      input.runtimeSessionId,
      input.projectId,
      input.projectRoot,
      makeCurrent ? 1 : 0,
      new Date().toISOString(),
    );
  })();
}

function getRuntimeSessionId(db: Database.Database, localSessionId: string): string | null {
  const row = db
    .prepare(
      `SELECT runtime_session_id FROM memory_runtime_sessions
       WHERE local_session_id = ? AND is_current = 1 LIMIT 1`,
    )
    .get(localSessionId) as { runtime_session_id: string } | undefined;
  return row?.runtime_session_id ?? null;
}

function getLocalSessionIdByRuntimeId(
  db: Database.Database,
  runtimeSessionId: string,
): string | null {
  const row = db
    .prepare('SELECT local_session_id FROM memory_runtime_sessions WHERE runtime_session_id = ?')
    .get(runtimeSessionId) as { local_session_id: string } | undefined;
  return row?.local_session_id ?? null;
}

function queueSessionFinalizations(
  db: Database.Database,
  deleteSessions: () => SessionFinalizationInput[] | null,
): string[] | null {
  return db.transaction(() => {
    const inputs = deleteSessions();
    if (!inputs) return null;
    const readPrevious = db.prepare<[string], { localSessionId: string; status: string }>(`
      SELECT local_session_id AS localSessionId, status FROM memory_session_finalizations
      WHERE runtime_session_id = ?`);
    const now = new Date().toISOString();
    for (const input of inputs) {
      const runtimeSessionId = getRuntimeSessionId(db, input.sessionId) ?? input.sessionId;
      const previous = readPrevious.get(runtimeSessionId);
      if (previous && previous.localSessionId !== input.sessionId) {
        throw new Error('Session close intent belongs to a different local session.');
      }
      if (
        previous?.status === MemoryOutboxStatus.Completed &&
        !pendingSessionWriteAvailableAt(db, input.sessionId)
      )
        continue;
      const existingPendingIntent =
        previous?.status === MemoryOutboxStatus.Completed
          ? (db
              .prepare(
                `SELECT runtime_session_id FROM memory_session_finalizations
                 WHERE local_session_id = ? AND status = ? AND runtime_session_id LIKE 'pending:%'
                 ORDER BY created_at ASC, rowid ASC
                 LIMIT 1`,
              )
              .get(input.sessionId, MemoryOutboxStatus.Pending) as
              | { runtime_session_id: string }
              | undefined)
          : undefined;
      const intentKey =
        previous?.status === MemoryOutboxStatus.Completed
          ? (existingPendingIntent?.runtime_session_id ?? `pending:${randomUUID()}`)
          : runtimeSessionId;
      const linkId = `finalize:${intentKey}`;
      const inserted = db
        .prepare(
          `INSERT INTO memory_session_finalizations (
            runtime_session_id, local_session_id, project_id, summary, status, error, created_at
          ) VALUES (?, ?, ?, ?, ?, NULL, ?)
          ON CONFLICT(runtime_session_id) DO UPDATE SET
            project_id = excluded.project_id,
            summary = excluded.summary,
            status = excluded.status,
            error = NULL
          WHERE memory_session_finalizations.status <> ?`,
        )
        .run(
          intentKey,
          input.sessionId,
          input.projectId,
          input.summary,
          MemoryOutboxStatus.Pending,
          now,
          MemoryOutboxStatus.Completed,
        );
      if (
        (!previous ||
          (previous.status === MemoryOutboxStatus.Completed && !existingPendingIntent)) &&
        inserted.changes !== 1
      ) {
        throw new Error('Session close intent was not persisted.');
      }
      const existing = db
        .prepare(
          `SELECT id, status FROM memory_outbox
           WHERE link_id = ? AND operation = ? AND status <> ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT 1`,
        )
        .get(linkId, MemoryOutboxOperation.FinalizeSession, MemoryOutboxStatus.Completed) as
        | { id: string; status: string }
        | undefined;
      const payload = JSON.stringify({
        sessionId: input.sessionId,
        runtimeSessionId,
      });
      if (existing) {
        if (
          existing.status === MemoryOutboxStatus.Pending &&
          isOutboxLeaseActive(db, existing.id, now)
        ) {
          db.prepare('UPDATE memory_outbox SET payload_json = ? WHERE id = ? AND status = ?').run(
            payload,
            existing.id,
            MemoryOutboxStatus.Pending,
          );
        } else {
          db.prepare(
            `UPDATE memory_outbox
             SET status = ?, payload_json = ?, available_at = ?, last_error = NULL
             WHERE id = ? AND status <> ?`,
          ).run(
            MemoryOutboxStatus.Pending,
            payload,
            now,
            existing.id,
            MemoryOutboxStatus.Completed,
          );
        }
      } else {
        db.prepare(
          `INSERT INTO memory_outbox (
            id, link_id, operation, payload_json, status, available_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          randomUUID(),
          linkId,
          MemoryOutboxOperation.FinalizeSession,
          payload,
          MemoryOutboxStatus.Pending,
          now,
          now,
        );
      }
    }
    return inputs.map(input => input.sessionId);
  })();
}

function pendingSessionWriteAvailableAt(
  db: Database.Database,
  localSessionId: string,
): string | null {
  const row = db
    .prepare(
      `SELECT MIN(available_at) AS available_at FROM memory_outbox
       WHERE status = ? AND operation IN (?, ?, ?)
         AND json_extract(payload_json, '$.sessionId') = ?`,
    )
    .get(
      MemoryOutboxStatus.Pending,
      MemoryOutboxOperation.Confirm,
      MemoryOutboxOperation.SessionSummary,
      MemoryOutboxOperation.Supersede,
      localSessionId,
    ) as { available_at: string | null };
  return row.available_at;
}

function resolveSessionFinalization(
  db: Database.Database,
  outboxId: string,
  linkId: string | null,
  payload: FinalizeSessionPayload,
): { runtimeSessionId: string; projectId: string; summary: string } | null {
  const localSessionId = payload.sessionId;
  const intentKey = linkId?.startsWith('finalize:')
    ? linkId.slice('finalize:'.length)
    : payload.runtimeSessionId;
  const intent = getSessionFinalization(db, intentKey);
  if (!intent || intent.localSessionId !== localSessionId || !intent.projectId || !intent.summary)
    return null;
  const isPendingIntent = intentKey.startsWith('pending:');
  const isUnboundFallback = payload.runtimeSessionId === localSessionId;
  const runtimeSessionId =
    isPendingIntent || isUnboundFallback
      ? (getRuntimeSessionId(db, localSessionId) ?? payload.runtimeSessionId)
      : payload.runtimeSessionId;
  const delivery = { runtimeSessionId, projectId: intent.projectId, summary: intent.summary };
  if (runtimeSessionId === intentKey && runtimeSessionId === payload.runtimeSessionId) {
    return delivery;
  }
  const resolved = db.transaction(() => {
    const target = db
      .prepare(
        'SELECT local_session_id, status FROM memory_session_finalizations WHERE runtime_session_id = ?',
      )
      .get(runtimeSessionId) as { local_session_id: string; status: string } | undefined;
    const targetLinkId = `finalize:${runtimeSessionId}`;
    const existingTargetOutbox = db
      .prepare(
        `SELECT id, status FROM memory_outbox
         WHERE link_id = ? AND operation = ? AND id <> ?
         ORDER BY CASE status WHEN ? THEN 0 ELSE 1 END, created_at ASC, rowid ASC
         LIMIT 1`,
      )
      .get(
        targetLinkId,
        MemoryOutboxOperation.FinalizeSession,
        outboxId,
        MemoryOutboxStatus.Completed,
      ) as { id: string; status: string } | undefined;
    if (
      target?.status === MemoryOutboxStatus.Completed ||
      existingTargetOutbox?.status === MemoryOutboxStatus.Completed ||
      existingTargetOutbox?.status === MemoryOutboxStatus.Pending
    ) {
      if (intentKey !== runtimeSessionId) {
        db.prepare('DELETE FROM memory_session_finalizations WHERE runtime_session_id = ?').run(
          intentKey,
        );
      }
      db.prepare(
        `UPDATE memory_outbox
         SET status = ?, completed_at = ?, last_error = NULL
         WHERE id = ? AND status = ?`,
      ).run(
        MemoryOutboxStatus.Completed,
        new Date().toISOString(),
        outboxId,
        MemoryOutboxStatus.Pending,
      );
      releaseOutboxLease(db, outboxId);
      return false;
    }
    if (target) {
      if (target.local_session_id !== localSessionId) {
        throw new Error('Finalization continuation belongs to a different local session.');
      }
      if (intentKey !== runtimeSessionId) {
        db.prepare('DELETE FROM memory_session_finalizations WHERE runtime_session_id = ?').run(
          intentKey,
        );
      }
      db.prepare(
        `UPDATE memory_session_finalizations
         SET project_id = ?, summary = ?, status = ?, error = NULL
         WHERE runtime_session_id = ? AND status <> ?`,
      ).run(
        intent.projectId,
        intent.summary,
        MemoryOutboxStatus.Pending,
        runtimeSessionId,
        MemoryOutboxStatus.Completed,
      );
    } else {
      db.prepare(
        'UPDATE memory_session_finalizations SET runtime_session_id = ? WHERE runtime_session_id = ?',
      ).run(runtimeSessionId, intentKey);
    }
    db.prepare(
      'UPDATE memory_outbox SET link_id = ?, payload_json = ? WHERE id = ? AND status = ?',
    ).run(
      targetLinkId,
      JSON.stringify({ ...payload, runtimeSessionId }),
      outboxId,
      MemoryOutboxStatus.Pending,
    );
    return true;
  })();
  return resolved ? delivery : null;
}

function deferSessionFinalization(
  db: Database.Database,
  outboxId: string,
  localSessionId: string,
  expectedAvailableAt?: string,
): boolean {
  const nextAvailableAt = pendingSessionWriteAvailableAt(db, localSessionId);
  if (!nextAvailableAt) return false;
  const nowMs = Date.now();
  const pendingMs = Date.parse(nextAvailableAt);
  const deferredAt = new Date(
    Math.max(Number.isFinite(pendingMs) ? pendingMs + 1_000 : nowMs + 1_000, nowMs + 1_000),
  ).toISOString();
  return db.transaction(() => {
    const message = 'Waiting for earlier session writes.';
    const result = expectedAvailableAt
      ? db
          .prepare(
            `UPDATE memory_outbox SET available_at = ?, last_error = ?
             WHERE id = ? AND status = ? AND available_at = ?`,
          )
          .run(deferredAt, message, outboxId, MemoryOutboxStatus.Pending, expectedAvailableAt)
      : db
          .prepare(
            `UPDATE memory_outbox SET available_at = ?, last_error = ?
             WHERE id = ? AND status = ?`,
          )
          .run(deferredAt, message, outboxId, MemoryOutboxStatus.Pending);
    if (result.changes !== 1) return false;
    releaseOutboxLease(db, outboxId, expectedAvailableAt);
    db.prepare(
      `UPDATE memory_session_finalizations SET status = ?, error = ?
       WHERE runtime_session_id = (
         SELECT substr(link_id, 10) FROM memory_outbox WHERE id = ?
       )`,
    ).run(MemoryOutboxStatus.Pending, message, outboxId);
    return true;
  })();
}

function getSessionFinalization(
  db: Database.Database,
  runtimeSessionId: string,
): {
  localSessionId: string;
  summary: string;
  projectId: string;
  status: string;
  error: string | null;
} | null {
  const row = db
    .prepare(
      `SELECT local_session_id, summary, project_id, status, error FROM memory_session_finalizations
       WHERE runtime_session_id = ?`,
    )
    .get(runtimeSessionId) as
    | {
        local_session_id: string;
        summary: string;
        project_id: string;
        status: string;
        error: string | null;
      }
    | undefined;
  return row
    ? {
        localSessionId: row.local_session_id,
        summary: row.summary,
        projectId: row.project_id,
        status: row.status,
        error: row.error,
      }
    : null;
}

export { getSessionFinalization };

function updateSessionFinalization(
  db: Database.Database,
  outboxId: string,
  status: string,
  error: string | null,
  expectedAvailableAt?: string,
): boolean {
  return db.transaction(() => {
    const now = new Date().toISOString();
    const result =
      status === MemoryOutboxStatus.Completed
        ? expectedAvailableAt
          ? db
              .prepare(
                `UPDATE memory_outbox
                 SET status = ?, completed_at = ?, last_error = NULL
                 WHERE id = ? AND status = ? AND available_at = ?`,
              )
              .run(status, now, outboxId, MemoryOutboxStatus.Pending, expectedAvailableAt)
          : db
              .prepare(
                `UPDATE memory_outbox
                 SET status = ?, completed_at = ?, last_error = NULL
                 WHERE id = ? AND status = ?`,
              )
              .run(status, now, outboxId, MemoryOutboxStatus.Pending)
        : expectedAvailableAt
          ? db
              .prepare(
                `UPDATE memory_outbox
                 SET status = ?, last_error = ?
                 WHERE id = ? AND status = ? AND available_at = ?`,
              )
              .run(status, error, outboxId, MemoryOutboxStatus.Pending, expectedAvailableAt)
          : db
              .prepare(
                `UPDATE memory_outbox
                 SET status = ?, last_error = ?
                 WHERE id = ? AND status = ?`,
              )
              .run(status, error, outboxId, MemoryOutboxStatus.Pending);
    if (result.changes !== 1) return false;
    releaseOutboxLease(db, outboxId, expectedAvailableAt);
    db.prepare(
      `UPDATE memory_session_finalizations SET status = ?, error = ?
       WHERE runtime_session_id = (
         SELECT substr(link_id, 10) FROM memory_outbox WHERE id = ?
       )`,
    ).run(status, error, outboxId);
    return true;
  })();
}

export class SessionLifecycleStore {
  constructor(private readonly db: Database.Database) {
    if (typeof db.prepare === 'function') migrateSessionLifecycleStorage(db);
  }

  getRuntimeSessionId(localSessionId: string): string | null {
    return getRuntimeSessionId(this.db, localSessionId);
  }

  getLocalSessionIdByRuntimeId(runtimeSessionId: string): string | null {
    return getLocalSessionIdByRuntimeId(this.db, runtimeSessionId);
  }

  hasCompletedSessionFinalization(localSessionId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 FROM memory_session_finalizations
         WHERE local_session_id = ? AND status = ?
         LIMIT 1`,
      )
      .get(localSessionId, MemoryOutboxStatus.Completed);
    return Boolean(row);
  }

  saveRuntimeSessionId(input: RuntimeSessionIdentityInput): void {
    saveRuntimeSessionIdentity(this.db, input);
  }

  queueSessionFinalizations(
    deleteSessions: () => SessionFinalizationInput[] | null,
  ): string[] | null {
    return queueSessionFinalizations(this.db, deleteSessions);
  }

  resolveSessionFinalization(
    outboxId: string,
    linkId: string | null,
    payload: FinalizeSessionPayload,
  ) {
    return resolveSessionFinalization(this.db, outboxId, linkId, payload);
  }

  deferSessionFinalization(
    outboxId: string,
    localSessionId: string,
    expectedAvailableAt?: string,
  ): boolean {
    return deferSessionFinalization(this.db, outboxId, localSessionId, expectedAvailableAt);
  }

  completeSessionFinalization(outboxId: string, expectedAvailableAt?: string): boolean {
    return updateSessionFinalization(
      this.db,
      outboxId,
      MemoryOutboxStatus.Completed,
      null,
      expectedAvailableAt,
    );
  }

  failSessionFinalization(outboxId: string, error: string, expectedAvailableAt?: string): boolean {
    return updateSessionFinalization(
      this.db,
      outboxId,
      MemoryOutboxStatus.Failed,
      error,
      expectedAvailableAt,
    );
  }

  hasOtherObservationReferences(memoryId: number, excludedLinkId: string): boolean {
    const now = new Date().toISOString();
    const row = this.db
      .prepare(
        `SELECT 1 FROM memory_links
         WHERE memory_id = ? AND id <> ?
           AND (
             (status = ? AND (expires_at IS NULL OR expires_at > ?))
             OR status = ?
           )
         LIMIT 1`,
      )
      .get(
        memoryId,
        excludedLinkId,
        MemoryLifecycleStatus.Active,
        now,
        MemoryLifecycleStatus.Archived,
      );
    return Boolean(row);
  }
}
