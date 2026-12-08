import { readFile, stat } from 'node:fs/promises';
import { parentPort, workerData } from 'node:worker_threads';
import type { PiEditableUserMessage } from '../../coworkStore/messageStore';

// shortcut: reject histories above 128 MiB, stream the index if supported sessions routinely exceed it.
export const PI_ROLLBACK_MAX_BYTES = 128 * 1024 * 1024;
export const PI_ROLLBACK_MAX_USER_MESSAGES = 10_000;
export const PI_ROLLBACK_MAX_LEGACY_TEXT_BYTES = 16 * 1024 * 1024;

export interface PiRollbackInput {
  source: string;
  targetId: string;
  users: PiEditableUserMessage[];
}

export type PiRollbackOutput = { prefix: ArrayBuffer } | { error: string };

interface HistoryEntry {
  type: string;
  id: string;
  parentId: string | null;
  message?: { role?: string; content?: unknown };
}

function messageText(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return;
  const blocks = content as Array<{ type?: string; text?: string } | null>;
  if (blocks.some(block => block?.type !== 'text' || typeof block.text !== 'string')) return;
  return blocks.map(block => block!.text).join('');
}

export function truncatePiHistory(
  jsonl: string,
  targetId: string,
  users: PiEditableUserMessage[],
): string {
  const lines = jsonl.trimEnd().split('\n');
  const [header, ...records] = lines;
  if (!header || JSON.parse(header)?.type !== 'session')
    throw new Error('Invalid Pi session header.');
  const byId = new Map<string, { entry: HistoryEntry; line: string }>();
  let leaf: HistoryEntry | undefined;
  for (const line of records) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line) as HistoryEntry;
    if (
      !entry ||
      typeof entry.id !== 'string' ||
      typeof entry.type !== 'string' ||
      byId.has(entry.id) ||
      (entry.parentId !== null && !byId.has(entry.parentId))
    ) {
      throw new Error('Invalid Pi session history.');
    }
    byId.set(entry.id, { entry, line });
    leaf = entry;
  }
  const branch: Array<{ entry: HistoryEntry; line: string }> = [];
  while (leaf) {
    branch.push(byId.get(leaf.id)!);
    leaf = leaf.parentId === null ? undefined : byId.get(leaf.parentId)?.entry;
  }
  branch.reverse();
  const nativeUsers = branch.filter(
    ({ entry }) => entry.type === 'message' && entry.message?.role === 'user',
  );
  const target = users.find(user => user.id === targetId);
  if (!target) throw new Error('The selected user message no longer exists.');
  let entryId = target.piEntryId;
  if (!entryId) {
    const texts = nativeUsers.map(({ entry }) => messageText(entry.message?.content));
    if (
      !target.content.trim() ||
      texts.filter(value => value === target.content).length !== 1 ||
      users.filter(user => user.content === target.content).length !== 1 ||
      users.length !== nativeUsers.length ||
      users.some((user, index) =>
        user.piEntryId
          ? user.piEntryId !== nativeUsers[index].entry.id
          : user.content !== texts[index],
      )
    ) {
      throw new Error('Could not uniquely match the selected user message to Pi history.');
    }
    entryId = nativeUsers[users.indexOf(target)].entry.id;
  }
  const cut = branch.findIndex(
    ({ entry }) =>
      entry.id === entryId && entry.type === 'message' && entry.message?.role === 'user',
  );
  if (cut < 0) throw new Error('The selected user message is absent from the active Pi branch.');
  return [header, ...branch.slice(0, cut).map(({ line }) => line), ''].join('\n');
}

if (parentPort) {
  const port = parentPort;
  const input = workerData as PiRollbackInput;
  void (async () => {
    const source = await stat(input.source);
    if (!source.isFile() || source.size > PI_ROLLBACK_MAX_BYTES) {
      throw new Error('The Pi history exceeds the edit limit.');
    }
    const history = await readFile(input.source);
    if (history.length > PI_ROLLBACK_MAX_BYTES)
      throw new Error('The Pi history exceeds the edit limit.');
    const prefix = new TextEncoder().encode(
      truncatePiHistory(history.toString('utf8'), input.targetId, input.users),
    );
    port.postMessage({ prefix: prefix.buffer } satisfies PiRollbackOutput, [prefix.buffer]);
  })().catch(error => {
    port.postMessage({
      error: error instanceof Error ? error.message : 'Could not read the Pi session history.',
    } satisfies PiRollbackOutput);
  });
}
