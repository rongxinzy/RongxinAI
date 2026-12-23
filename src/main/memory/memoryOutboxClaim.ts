import type Database from 'better-sqlite3';

import { MemoryOutboxOperation, MemoryOutboxStatus } from './constants';
import type { MemoryOutboxItem } from './repository';

const CLAIM_LEASE_MS = 60_000;

// Active in-flight claim leases keyed per SQLite handle; naturally cleared on process restart.
const activeOutboxLeases = new WeakMap<Database.Database, Map<string, string>>();

export interface MemoryOutboxClaim {
  item: MemoryOutboxItem | null;
  completedMemoryId: number | null;
}

interface OutboxRow {
  id: string;
  link_id: string | null;
  operation: MemoryOutboxOperation;
  payload_json: string;
  status: string;
  attempts: number;
  available_at: string;
  last_error: string | null;
}

function recordOutboxLease(db: Database.Database, id: string, leaseUntil: string): void {
  let leases = activeOutboxLeases.get(db);
  if (!leases) {
    leases = new Map();
    activeOutboxLeases.set(db, leases);
  }
  leases.set(id, leaseUntil);
}

export function releaseOutboxLease(
  db: Database.Database,
  id: string,
  expectedAvailableAt?: string,
): void {
  const leases = activeOutboxLeases.get(db);
  if (!leases) return;
  if (expectedAvailableAt !== undefined && leases.get(id) !== expectedAvailableAt) return;
  leases.delete(id);
}

export function isOutboxLeaseActive(
  db: Database.Database,
  id: string,
  nowIso = new Date().toISOString(),
): boolean {
  const leases = activeOutboxLeases.get(db);
  if (!leases) return false;
  const leaseUntil = leases.get(id);
  if (!leaseUntil) return false;
  if (leaseUntil <= nowIso) {
    leases.delete(id);
    return false;
  }
  return true;
}

export function getActiveOutboxLeases(
  db: Database.Database,
  nowIso = new Date().toISOString(),
): Array<[string, string]> {
  const leases = activeOutboxLeases.get(db);
  if (!leases || leases.size === 0) return [];
  const active: Array<[string, string]> = [];
  for (const [id, leaseUntil] of leases) {
    if (leaseUntil <= nowIso) {
      leases.delete(id);
    } else {
      active.push([id, leaseUntil]);
    }
  }
  return active;
}

export function claimMemoryOutboxItem(db: Database.Database, id: string): MemoryOutboxClaim {
  return db.transaction(() => {
    const current = db
      .prepare('SELECT status, payload_json, available_at FROM memory_outbox WHERE id = ?')
      .get(id) as { status: string; payload_json: string; available_at: string } | undefined;
    if (!current) return { item: null, completedMemoryId: null };
    if (current.status === MemoryOutboxStatus.Completed) {
      const payload = JSON.parse(current.payload_json) as { linkId?: string };
      if (!payload.linkId) return { item: null, completedMemoryId: null };
      const link = db
        .prepare('SELECT memory_id FROM memory_links WHERE id = ?')
        .get(payload.linkId) as { memory_id: number } | undefined;
      return { item: null, completedMemoryId: link?.memory_id ?? null };
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const prevMs = Date.parse(current.available_at);
    const leaseUntil = new Date(
      Math.max(
        nowMs + CLAIM_LEASE_MS,
        Number.isFinite(prevMs) ? prevMs + 1 : nowMs + CLAIM_LEASE_MS,
      ),
    ).toISOString();
    const claimed = db
      .prepare(
        `UPDATE memory_outbox SET available_at = ?
         WHERE id = ? AND status = ? AND available_at <= ?`,
      )
      .run(leaseUntil, id, MemoryOutboxStatus.Pending, nowIso);
    if (claimed.changes !== 1) return { item: null, completedMemoryId: null };
    recordOutboxLease(db, id, leaseUntil);
    const row = db
      .prepare(
        `SELECT id, link_id, operation, payload_json, status, attempts, available_at, last_error
         FROM memory_outbox WHERE id = ?`,
      )
      .get(id) as OutboxRow;
    return {
      item: {
        id: row.id,
        linkId: row.link_id,
        operation: row.operation,
        payload: JSON.parse(row.payload_json) as Record<string, unknown>,
        status: row.status,
        attempts: row.attempts,
        availableAt: row.available_at,
        lastError: row.last_error,
      },
      completedMemoryId: null,
    };
  })();
}
