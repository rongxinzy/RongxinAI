/**
 * Crash-safe pre-open repair for Pi persisted JSONL session files.
 *
 * Pi's SessionManager appends one JSON line per entry. A crash or hard kill
 * mid-turn can leave either:
 *   1. A truncated/corrupt trailing JSON line on disk, or
 *   2. An assistant `toolCall` on the active branch without a matching
 *      `toolResult`, which causes strict providers (Anthropic / OpenAI
 *      Responses) to reject resume with HTTP 400.
 *
 * When a file is already valid and balanced, this module performs zero writes.
 */

import { randomUUID } from 'node:crypto';
import fs from 'fs';

export const SYNTHETIC_INTERRUPTED_TOOL_RESULT_TEXT =
  'Tool execution was interrupted because the application exited or restarted before a result was recorded.';

export interface PiSessionJsonlRepairResult {
  repaired: boolean;
  truncatedTail: boolean;
  truncatedBytes: number;
  orphanedToolCallIds: string[];
}

type JsonRecord = Record<string, unknown>;

type ParsedEntry = {
  raw: JsonRecord;
  type: string;
  id?: string;
  parentId?: string | null;
};

type ToolCallRef = {
  id: string;
  name: string;
};

const isJsonRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const tryParseJsonRecord = (line: string): JsonRecord | null => {
  try {
    const parsed: unknown = JSON.parse(line);
    return isJsonRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const generateUniqueEntryId = (existingIds: Set<string>): string => {
  for (let i = 0; i < 100; i++) {
    const candidate = randomUUID().slice(0, 8);
    if (!existingIds.has(candidate)) {
      existingIds.add(candidate);
      return candidate;
    }
  }
  const fallback = randomUUID();
  existingIds.add(fallback);
  return fallback;
};

/**
 * Resolves the active, compaction-aware branch entries matching Pi's
 * `buildSessionPath` + `buildContextEntries` traversal.
 */
const resolveActiveContextEntries = (
  entries: ParsedEntry[],
  byId: Map<string, ParsedEntry>,
): ParsedEntry[] => {
  const nonHeader = entries.filter(entry => entry.type !== 'session');
  if (nonHeader.length === 0) return [];

  const leaf = nonHeader[nonHeader.length - 1];
  let activePath: ParsedEntry[];
  if (leaf.id) {
    activePath = [];
    const visited = new Set<string>();
    let current: ParsedEntry | undefined = leaf;
    while (current) {
      if (current.id) {
        if (visited.has(current.id)) break;
        visited.add(current.id);
      }
      activePath.push(current);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    activePath.reverse();
  } else {
    activePath = nonHeader;
  }

  let compactionIdx = -1;
  for (let i = activePath.length - 1; i >= 0; i--) {
    if (activePath[i].type === 'compaction') {
      compactionIdx = i;
      break;
    }
  }
  if (compactionIdx < 0) return activePath;

  const compaction = activePath[compactionIdx];
  const firstKeptEntryId =
    typeof compaction.raw.firstKeptEntryId === 'string' ? compaction.raw.firstKeptEntryId : null;
  const kept: ParsedEntry[] = [compaction];
  let foundFirstKept = false;
  for (let i = 0; i < compactionIdx; i++) {
    const entry = activePath[i];
    if (firstKeptEntryId && entry.id === firstKeptEntryId) {
      foundFirstKept = true;
    }
    if (foundFirstKept) {
      kept.push(entry);
    }
  }
  kept.push(...activePath.slice(compactionIdx + 1));
  return kept;
};

/**
 * Finds assistant `toolCall` blocks on the active branch that lack a matching
 * `toolResult`. Errored/aborted assistant messages are skipped because Pi's
 * message transform already drops them before sending to providers.
 */
const findOrphanedToolCalls = (activeEntries: ParsedEntry[]): ToolCallRef[] => {
  const omittedIds = new Set<string>();
  for (const entry of activeEntries) {
    if (
      entry.type === 'context_edit' &&
      typeof entry.raw.targetId === 'string' &&
      entry.raw.replacement === null
    ) {
      omittedIds.add(entry.raw.targetId);
    }
  }

  const toolCalls: ToolCallRef[] = [];
  const resolvedIds = new Set<string>();

  for (const entry of activeEntries) {
    if (entry.id && omittedIds.has(entry.id)) continue;
    if (entry.type !== 'message') continue;
    const message = entry.raw.message;
    if (!isJsonRecord(message)) continue;

    if (message.role === 'assistant') {
      if (message.stopReason === 'error' || message.stopReason === 'aborted') continue;
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (!isJsonRecord(block) || block.type !== 'toolCall') continue;
        if (typeof block.id !== 'string' || block.id.length === 0) continue;
        const name =
          typeof block.name === 'string' && block.name.length > 0 ? block.name : 'unknown';
        toolCalls.push({ id: block.id, name });
      }
    } else if (message.role === 'toolResult') {
      if (typeof message.toolCallId === 'string' && message.toolCallId.length > 0) {
        resolvedIds.add(message.toolCallId);
      }
    }
  }

  return toolCalls.filter(call => !resolvedIds.has(call.id));
};

const atomicWriteText = async (filePath: string, content: string): Promise<void> => {
  const tmpPath = `${filePath}.repair-${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
  try {
    await fs.promises.writeFile(tmpPath, content, 'utf8');
    await fs.promises.rename(tmpPath, filePath);
  } catch (error) {
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw error;
  }
};

/**
 * Inspects a persisted Pi `.jsonl` session file before `SessionManager.open`
 * and repairs truncated trailing lines and/or orphaned `toolCall` entries via
 * atomic temp-file + rename. Performs zero writes when already valid.
 */
export async function repairPiSessionJsonlIfNeeded(
  sessionFile: string,
  signal?: AbortSignal,
): Promise<PiSessionJsonlRepairResult> {
  signal?.throwIfAborted();
  let raw: string;
  try {
    raw = await fs.promises.readFile(sessionFile, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { repaired: false, truncatedTail: false, truncatedBytes: 0, orphanedToolCallIds: [] };
    }
    throw error;
  }
  signal?.throwIfAborted();

  if (raw.length === 0) {
    return { repaired: false, truncatedTail: false, truncatedBytes: 0, orphanedToolCallIds: [] };
  }

  const rawLines = raw.split('\n');
  let lastNonEmptyIdx = rawLines.length - 1;
  while (lastNonEmptyIdx >= 0 && rawLines[lastNonEmptyIdx].trim().length === 0) {
    lastNonEmptyIdx -= 1;
  }

  if (lastNonEmptyIdx < 0) {
    return { repaired: false, truncatedTail: false, truncatedBytes: 0, orphanedToolCallIds: [] };
  }

  // Strip any truncated/corrupt trailing JSON lines back to the last valid line.
  let validEndIdx = lastNonEmptyIdx;
  while (validEndIdx >= 0) {
    const candidate = rawLines[validEndIdx].trim();
    if (candidate.length === 0) {
      validEndIdx -= 1;
      continue;
    }
    if (tryParseJsonRecord(candidate) !== null) break;
    validEndIdx -= 1;
  }

  const truncatedTail = validEndIdx < lastNonEmptyIdx;
  const keptLines = validEndIdx >= 0 ? rawLines.slice(0, validEndIdx + 1) : [];

  const parsedEntries: ParsedEntry[] = [];
  const byId = new Map<string, ParsedEntry>();
  const existingIds = new Set<string>();

  for (const line of keptLines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const record = tryParseJsonRecord(trimmed);
    if (!record) continue;
    const type = typeof record.type === 'string' ? record.type : '';
    const id = typeof record.id === 'string' && record.id.length > 0 ? record.id : undefined;
    const parentId =
      typeof record.parentId === 'string'
        ? record.parentId
        : record.parentId === null
          ? null
          : undefined;
    const parsed: ParsedEntry = { raw: record, type, id, parentId };
    parsedEntries.push(parsed);
    if (type !== 'session' && id) {
      byId.set(id, parsed);
      existingIds.add(id);
    }
  }

  const activeEntries = resolveActiveContextEntries(parsedEntries, byId);
  const orphanedToolCalls = findOrphanedToolCalls(activeEntries);

  // Fast-path no-op: zero writes when the file is already valid and balanced.
  if (!truncatedTail && orphanedToolCalls.length === 0) {
    return { repaired: false, truncatedTail: false, truncatedBytes: 0, orphanedToolCallIds: [] };
  }

  const nonHeader = parsedEntries.filter(entry => entry.type !== 'session');
  let currentLeafId: string | null =
    nonHeader.length > 0 ? (nonHeader[nonHeader.length - 1].id ?? null) : null;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const syntheticLines: string[] = [];
  for (const orphan of orphanedToolCalls) {
    const entryId = generateUniqueEntryId(existingIds);
    const entry = {
      type: 'message',
      id: entryId,
      parentId: currentLeafId,
      timestamp: nowIso,
      message: {
        role: 'toolResult',
        toolCallId: orphan.id,
        toolName: orphan.name,
        content: [{ type: 'text', text: SYNTHETIC_INTERRUPTED_TOOL_RESULT_TEXT }],
        isError: true,
        timestamp: nowMs,
      },
    };
    syntheticLines.push(JSON.stringify(entry));
    currentLeafId = entryId;
  }

  const keptContent = keptLines.length > 0 ? `${keptLines.join('\n')}\n` : '';
  const truncatedBytes = truncatedTail
    ? Math.max(0, Buffer.byteLength(raw, 'utf8') - Buffer.byteLength(keptContent, 'utf8'))
    : 0;
  const outputLines = [...keptLines, ...syntheticLines];
  const nextContent = outputLines.length > 0 ? `${outputLines.join('\n')}\n` : '';

  signal?.throwIfAborted();
  await atomicWriteText(sessionFile, nextContent);

  return {
    repaired: true,
    truncatedTail,
    truncatedBytes,
    orphanedToolCallIds: orphanedToolCalls.map(call => call.id),
  };
}
