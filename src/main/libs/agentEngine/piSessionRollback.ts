import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, openSync } from 'node:fs';
import { lstat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CoworkMessage } from '../../coworkStore';
import { CoworkMessageType } from '../../../shared/cowork/constants';
import type { CoworkSessionExpertInput } from '../../../shared/cowork/sessionExperts';
import {
  PI_MESSAGE_ENTRY_ID,
  type CoworkMessageReplacement,
  type PiEditableUserMessage,
} from '../../coworkStore/messageStore';
import { BoundedWorkerPool } from '../workerPool';
import type { PiRuntimeAdapterHost } from './piRuntimeAdapterHost';
import { piSessionDirFor, resolvePiSessionStoreFile } from './piSessionStore';
import {
  PI_ROLLBACK_MAX_BYTES,
  PI_ROLLBACK_MAX_LEGACY_TEXT_BYTES,
  PI_ROLLBACK_MAX_USER_MESSAGES,
  type PiRollbackInput,
  type PiRollbackOutput,
} from './piSessionRollbackWorker';

const workers = new BoundedWorkerPool({ maxConcurrency: 2, maxQueueSize: 4 });

export interface PiMessageEditOptions {
  isLocal(): boolean;
  expert?: CoworkSessionExpertInput;
  applySessionOptions?(): void;
}

export interface PiPreparedMessageEdit {
  historyKey: string;
  signal: AbortSignal;
  expert?: CoworkSessionExpertInput;
  commit(
    message: Omit<CoworkMessage, 'id' | 'timestamp'>,
    piEntryId: string,
  ): CoworkMessageReplacement;
}

export async function preparePiMessageEdit(
  host: PiRuntimeAdapterHost,
  sessionId: string,
  messageId: string,
  signal: AbortSignal,
  options: PiMessageEditOptions,
): Promise<PiPreparedMessageEdit> {
  const { isLocal } = options;
  const store = host.getStore(sessionId);
  const root = host.getPiSessionStoreRoot();
  const oldHistoryKey = store?.getPiHistoryKey(sessionId);
  const message = store?.messages.getMessage(sessionId, messageId);
  if (
    !store ||
    !root ||
    oldHistoryKey === undefined ||
    message?.type !== CoworkMessageType.User ||
    !isLocal()
  ) {
    throw new Error('The selected message cannot be edited in this session.');
  }
  const assertCanEdit = () => {
    signal.throwIfAborted();
    const active = host.activeSessions.get(sessionId);
    if (
      !isLocal() ||
      host.isSessionRunning(sessionId) ||
      (active &&
        !active.aborted &&
        (active.piSession.isCompacting ||
          active.revalidatingModelScope ||
          active.controlActionInFlight)) ||
      host.queue.hasPendingFollowUp(sessionId) ||
      host.queue.hasQueuedControlActions(sessionId)
    ) {
      throw new Error('The session must be idle to edit a message.');
    }
  };
  assertCanEdit();
  await host.waitForPriorArtifactCapture(sessionId);
  assertCanEdit();
  const active = host.activeSessions.get(sessionId);
  if (active) host.disposeSessionForRecreation(sessionId, active);
  await host.waitForNativeSessionStop(sessionId);
  assertCanEdit();

  const binding = message.metadata?.[PI_MESSAGE_ENTRY_ID];
  const target: PiEditableUserMessage = {
    id: message.id,
    content: message.content,
    piEntryId: typeof binding === 'string' ? binding : null,
  };
  const users = target.piEntryId
    ? [{ ...target, content: '' }]
    : store.messages.listPiEditableUserMessages(
        sessionId,
        PI_ROLLBACK_MAX_USER_MESSAGES,
        PI_ROLLBACK_MAX_LEGACY_TEXT_BYTES,
      );
  if (!users) throw new Error('Too much legacy message history to verify.');
  const { sessionFile } = await resolvePiSessionStoreFile(root, sessionId, signal, oldHistoryKey);
  if (!sessionFile || !(await lstat(sessionFile)).isFile())
    throw new Error('The Pi history is unavailable.');
  const startedAt = Date.now();
  const result = await workers.run<PiRollbackOutput>({
    workerPath: path.join(__dirname, 'piSessionRollbackWorker.js'),
    workerData: { source: sessionFile, targetId: messageId, users } satisfies PiRollbackInput,
    signal,
    timeoutMs: 30_000,
  });
  if ('error' in result) throw new Error(result.error);
  const { prefix } = result;
  if (!(prefix instanceof ArrayBuffer) || prefix.byteLength > PI_ROLLBACK_MAX_BYTES) {
    throw new Error('The worker returned an invalid Pi history.');
  }
  assertCanEdit();
  const historyKey = randomUUID();
  const directory = piSessionDirFor(root, sessionId, historyKey);
  const file = path.join(directory, path.basename(sessionFile));
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(file, new Uint8Array(prefix), { flag: 'wx', flush: true });
    signal.throwIfAborted();
  } catch (error) {
    await host.invalidatePiSessionDir(sessionId, historyKey);
    throw error;
  }
  console.debug(
    `[PiSessionRollback] Prepared history for ${sessionId} in ${Date.now() - startedAt} ms`,
  );
  return {
    historyKey,
    signal,
    expert: options.expert,
    commit(replacement, piEntryId) {
      signal.throwIfAborted();
      if (!isLocal()) throw new Error('The session is now managed remotely.');
      const descriptor = openSync(file, 'r+');
      try {
        fsyncSync(descriptor);
      } finally {
        closeSync(descriptor);
      }
      const result = store.messages.replaceFromPiUserMessage({
        sessionId,
        target,
        oldHistoryKey,
        historyKey,
        message: replacement,
        piEntryId,
        applySessionOptions: options.applySessionOptions,
      });
      void host.invalidatePiSessionDir(sessionId, oldHistoryKey);
      return result;
    },
  };
}

/** Observe the ID returned by Pi's own append without adding anything to its context. */
export function observePiUserAppend(
  manager: unknown,
  observe: (message: object, entryId: string) => void,
): boolean {
  const target = manager as { appendMessage?: (message: { role?: string }) => string } | null;
  if (typeof target?.appendMessage !== 'function') return false;
  const append = target.appendMessage;
  target.appendMessage = function (message) {
    const entryId = append.call(this, message);
    if (message.role === 'user') observe(message, entryId);
    return entryId;
  };
  return true;
}
