import type Database from 'better-sqlite3';

/** Use the committed admission, never a renderer-supplied pet ID or the current selection. */
export function resolveCompanionTaskOwner(db: Database.Database, sessionId: string): string | null {
  const row = db
    .prepare('SELECT pet_id FROM companion_task_admissions WHERE session_id = ?')
    .get(sessionId) as { pet_id: string } | undefined;
  return row?.pet_id ?? null;
}

export function companionSessionScopeFilter(
  sessionIdColumn: string,
  owner: string | null,
): { sql: string; params: string[] } {
  return owner
    ? {
        sql: `EXISTS (SELECT 1 FROM companion_task_admissions a
          WHERE a.session_id = ${sessionIdColumn} AND a.pet_id = ?)`,
        params: [owner],
      }
    : {
        sql: `NOT EXISTS (SELECT 1 FROM companion_task_admissions a WHERE a.session_id = ${sessionIdColumn})`,
        params: [],
      };
}
