/**
 * Cowork streaming — main-process IPC gateway (coalescer → sequencer → webContents).
 * See docs/architecture/streaming.md for end-to-end flow and prohibitions.
 */
import crypto from 'crypto';

import type { BrowserWindow } from 'electron';

import { setActiveRunSleepBlocker } from './runtimeServices';
import { sanitizeCoworkMessageForIpc, sanitizePermissionRequestForIpc } from './ipcPayloadSanitize';
import { CoworkStreamIpc, RuntimeNoticeIpc } from '../../shared/ipc/channels';
import { handleIpcContract } from '../ipc/handleIpcContract';
import { coworkPiStreamContract } from '../../shared/ipc/coworkContract';
import { bindCoworkRunBridge } from '../coworkRunBridge';
import { slimQueuedMessagesForIpc } from '../coworkImageAttachments';
import { CoworkRunPolicy } from '../../shared/cowork/runState';
import type { PiRuntimeAdapter } from '../libs/agentEngine/piRuntimeAdapter';
import { UiMessageChunkCoalescer } from '../streaming/uiMessageChunkCoalescer';
import { sliceUtf16Safe, snapshotToContentPatches } from '../piUiStreamGateway';
import { PiUiRuntimeSnapshots } from '../../shared/cowork/piUiRuntimeSnapshot';
import {
  type PiUiEvent,
  type PiUiEventPayload,
  type PiUiMessage,
  PiUiEventType,
  PiUiEventSequencer,
} from '../../shared/cowork/piUiEvent';
import type { UIMessageChunk } from 'ai';

const uiEventObservers = new Set<(event: PiUiEvent) => void>();

export const subscribePiUiEvents = (observer: (event: PiUiEvent) => void): (() => void) => {
  uiEventObservers.add(observer);
  return () => {
    uiEventObservers.delete(observer);
  };
};

export const forwardPiWorkbenchRuntimeToRenderer = (
  runtime: PiRuntimeAdapter,
  getMainWindow: () => BrowserWindow | null,
): void => {
  const sequencer = new PiUiEventSequencer(() => crypto.randomUUID());
  const runtimeSnapshots = new PiUiRuntimeSnapshots();

  // ContentPatch revisions only need to be monotonic per message. A single
  // global counter is monotonic for every message at once, and avoids keeping
  // per-message revision state alive beyond a message's lifecycle.
  let contentPatchRevision = 0;
  const nextRevision = (): number => {
    contentPatchRevision += 1;
    return contentPatchRevision;
  };

  // 2M guard bookkeeping (CoworkRunPolicy.MaximumContentCharacters): how many
  // characters each message has already streamed, and which messages are over
  // the cap and therefore drop every further delta.
  const sentCharsByMessage = new Map<string, number>();
  const truncatedMessages = new Set<string>();
  const sessionByMessageId = new Map<string, string>();

  // Terminal-channel dedup: the last final body already forwarded per
  // message. finalizeMessage and markFinalAnswer both publish the same final
  // text after message_end; the repeat must not re-send the whole body (and
  // its ContentPatch fan-out), so it degrades to a metadata-only
  // MessageUpdate. Entries are owned by session via sessionByMessageId and
  // cleared with the session, plus a FIFO cap as a hard bound.
  // **禁止**把同一条消息的终态正文整段下发两遍。
  const finalContentFingerprintByMessage = new Map<string, string>();
  const FINAL_CONTENT_TRACK_LIMIT = 1024;

  const fingerprintContent = (content: string): string =>
    `${content.length}:${crypto.createHash('sha256').update(content).digest('base64')}`;

  const rememberFinalContent = (messageId: string, fingerprint: string): void => {
    finalContentFingerprintByMessage.set(messageId, fingerprint);
    while (finalContentFingerprintByMessage.size > FINAL_CONTENT_TRACK_LIMIT) {
      const oldest = finalContentFingerprintByMessage.keys().next().value;
      if (oldest === undefined) break;
      finalContentFingerprintByMessage.delete(oldest);
    }
  };

  const clearTruncationForMessage = (messageId: string): void => {
    sentCharsByMessage.delete(messageId);
    truncatedMessages.delete(messageId);
  };

  // Session teardown (sessionStopped / complete / error) drops every
  // per-message bookkeeping entry owned by that session — truncation
  // accounting, stream ownership and the terminal-dedup memory — so nothing
  // leaks across sessions.
  const clearSessionStreamBookkeeping = (sessionId: string): void => {
    for (const [messageId, owner] of sessionByMessageId) {
      if (owner !== sessionId) continue;
      clearTruncationForMessage(messageId);
      finalContentFingerprintByMessage.delete(messageId);
      sessionByMessageId.delete(messageId);
    }
  };

  const canPublish = (): boolean => {
    const window = getMainWindow();
    return Boolean(window && !window.isDestroyed() && !window.webContents.isDestroyed());
  };

  const publish = (channel: string, payload: unknown): boolean => {
    const window = getMainWindow();
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return false;
    try {
      window.webContents.send(channel, payload);
      return true;
    } catch (error) {
      console.error('[PiWorkbenchForwarder] failed to deliver a renderer event:', error);
      return false;
    }
  };

  const publishUiEvent = (event: PiUiEvent): boolean => {
    runtimeSnapshots.observe(event);
    const delivered = publish(CoworkStreamIpc.UiEvent, event);
    for (const observer of uiEventObservers) observer(event);
    return delivered;
  };

  const emitUiEvent = (payload: PiUiEventPayload): boolean => {
    coalescer.flush();
    return publishUiEvent(sequencer.next(payload));
  };

  const requestStreamResync = (sessionId: string, resyncId?: string): boolean => {
    if (!canPublish()) return false;
    coalescer.flush();
    const liveTexts = runtime.getLiveStreamTexts(sessionId);
    const isKnownSession =
      liveTexts.length > 0 ||
      (runtimeSnapshots.read(sessionId)[0]?.sequence ?? 0) > 0 ||
      runtime.isSessionActive?.(sessionId) === true ||
      runtime.isSessionRunning?.(sessionId) === true;
    if (!isKnownSession) return false;
    let delivered = true;
    for (const live of liveTexts) {
      if (!emitStreamSnapshot(sessionId, live.messageId, live.content, live.metadata)) {
        delivered = false;
      }
    }
    if (
      !emitUiEvent({
        type: PiUiEventType.ResyncDone,
        sessionId,
        resyncId: resyncId ?? crypto.randomUUID(),
      })
    ) {
      delivered = false;
    }
    return delivered;
  };

  handleIpcContract(coworkPiStreamContract, {
    getRuntimeSnapshots: (_event, sessionId) => runtimeSnapshots.read(sessionId),
    requestStreamResync: (_event, sessionId, resyncId) => requestStreamResync(sessionId, resyncId),
  });

  const coalescer = new UiMessageChunkCoalescer(({ sessionId, messageId, chunk }) => {
    publishUiEvent(
      sequencer.next({
        type: PiUiEventType.StreamPart,
        sessionId,
        messageId,
        chunk,
      }),
    );
  });

  const emitStreamChunk = (sessionId: string, messageId: string, chunk: UIMessageChunk): void => {
    sessionByMessageId.set(messageId, sessionId);
    if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') {
      // 2M guard: once a message's streamed length reaches the cap, every
      // later delta is dropped; the terminal snapshot still delivers the
      // clipped full text.
      if (truncatedMessages.has(messageId)) return;
      const sent = sentCharsByMessage.get(messageId) ?? 0;
      const budget = CoworkRunPolicy.MaximumContentCharacters - sent;
      if (budget <= 0) {
        truncatedMessages.add(messageId);
        return;
      }
      if (chunk.delta.length > budget) {
        // Clip this delta to the remaining budget without splitting surrogate
        // pairs, and mark the message truncated.
        sentCharsByMessage.set(messageId, CoworkRunPolicy.MaximumContentCharacters);
        truncatedMessages.add(messageId);
        const clipped = sliceUtf16Safe(chunk.delta, budget);
        if (clipped.length > 0) {
          coalescer.push(sessionId, messageId, { ...chunk, delta: clipped });
        }
        return;
      }
      sentCharsByMessage.set(messageId, sent + chunk.delta.length);
    }
    coalescer.push(sessionId, messageId, chunk);
  };

  /**
   * Full-text snapshot on exceptional paths only (non-prefix rewrite, gap
   * resync, terminal state). The patch metadata is forced to
   * `isStreaming: true` so the renderer treats it as a streaming base and
   * appends following deltas, never as a terminal/restore snapshot.
   */
  const emitStreamSnapshot = (
    sessionId: string,
    messageId: string,
    content: string,
    metadata?: Record<string, unknown>,
  ): boolean => {
    coalescer.flush();
    sessionByMessageId.set(messageId, sessionId);
    const truncated = content.length > CoworkRunPolicy.MaximumContentCharacters;
    const visible = truncated
      ? sliceUtf16Safe(content, CoworkRunPolicy.MaximumContentCharacters)
      : content;
    // Reseed the streamed-length accounting from the snapshot so later deltas
    // keep respecting the same cap.
    sentCharsByMessage.set(messageId, visible.length);
    if (truncated) truncatedMessages.add(messageId);
    else truncatedMessages.delete(messageId);
    let delivered = true;
    for (const patch of snapshotToContentPatches(
      sessionId,
      { messageId, content: visible, truncated },
      nextRevision(),
      { ...metadata, isStreaming: true },
    )) {
      if (!emitUiEvent({ type: PiUiEventType.ContentPatch, sessionId, patch })) {
        delivered = false;
      }
    }
    return delivered;
  };

  bindCoworkRunBridge(
    runtime,
    patch => emitUiEvent({ type: PiUiEventType.ContentPatch, sessionId: patch.sessionId, patch }),
    snapshot => publish(CoworkStreamIpc.RunState, snapshot),
  );

  runtime.on('started', (sessionId: string) => {
    emitUiEvent({ type: PiUiEventType.Started, sessionId });
  });

  runtime.on('message', (sessionId: string, message: unknown) => {
    const safeMessage = sanitizeCoworkMessageForIpc(message);
    emitUiEvent({
      type: PiUiEventType.Message,
      sessionId,
      message: safeMessage as PiUiMessage,
    });
  });

  runtime.on('messageRemoved', (sessionId: string, messageId: string) => {
    coalescer.flush();
    sessionByMessageId.delete(messageId);
    finalContentFingerprintByMessage.delete(messageId);
    clearTruncationForMessage(messageId);
    emitUiEvent({
      type: PiUiEventType.MessageRemoved,
      sessionId,
      messageId,
    });
  });

  runtime.on('uiStreamChunk', (sessionId: string, messageId: string, chunk: UIMessageChunk) => {
    emitStreamChunk(sessionId, messageId, chunk);
  });

  runtime.on(
    'uiStreamSnapshot',
    (sessionId: string, messageId: string, content: string, metadata?: Record<string, unknown>) => {
      emitStreamSnapshot(sessionId, messageId, content, metadata);
    },
  );

  // Terminal channel (B2): finalizeMessage / markFinalAnswer /
  // closeIdlePlaceholders / context-usage sync publish their final content and
  // `isStreaming: false` here. Non-final messageUpdate is a throttled
  // in-process bus event for IM and the coding room; forwarding it would
  // reintroduce full-text snapshots on the UI IPC path, so it is dropped.
  runtime.on(
    'messageUpdate',
    (sessionId: string, messageId: string, content: string, metadata?: Record<string, unknown>) => {
      if (metadata?.streamReopen === true) {
        coalescer.flush();
        sessionByMessageId.set(messageId, sessionId);
        // Reopening for retry starts a fresh attempt: clear prior terminal dedup
        // and truncation state so retry attempt 2 can stream full length and
        // commit cleanly even when its final body matches attempt 1.
        finalContentFingerprintByMessage.delete(messageId);
        clearTruncationForMessage(messageId);
        const truncated = content.length > CoworkRunPolicy.MaximumContentCharacters;
        const visible = truncated
          ? sliceUtf16Safe(content, CoworkRunPolicy.MaximumContentCharacters)
          : content;
        const reopenMetadata = truncated
          ? { ...metadata, contentTruncated: true }
          : { ...metadata };
        if (visible.length <= CoworkRunPolicy.ContentChunkCharacters) {
          emitUiEvent({
            type: PiUiEventType.MessageUpdate,
            sessionId,
            messageId,
            content: visible,
            metadata: reopenMetadata,
          });
        } else {
          for (const patch of snapshotToContentPatches(
            sessionId,
            { messageId, content: visible, truncated },
            nextRevision(),
            reopenMetadata,
          )) {
            emitUiEvent({ type: PiUiEventType.ContentPatch, sessionId, patch });
          }
        }
        return;
      }
      if (metadata?.isStreaming !== false) return;
      coalescer.flush();
      sessionByMessageId.set(messageId, sessionId);
      const truncated = content.length > CoworkRunPolicy.MaximumContentCharacters;
      const visible = truncated
        ? sliceUtf16Safe(content, CoworkRunPolicy.MaximumContentCharacters)
        : content;
      const finalMetadata = truncated ? { ...metadata, contentTruncated: true } : { ...metadata };
      // Terminal dedup: when this final body is byte-identical to the
      // one already forwarded for the message (finalizeMessage →
      // markFinalAnswer), emit a metadata-only MessageUpdate instead of
      // re-sending the full body (or its ContentPatch fan-out). Compare
      // length first, then the string, to keep the check cheap.
      const visibleFingerprint = fingerprintContent(visible);
      const duplicateFinal = finalContentFingerprintByMessage.get(messageId) === visibleFingerprint;
      if (duplicateFinal) {
        emitUiEvent({
          type: PiUiEventType.MessageUpdate,
          sessionId,
          messageId,
          content: '',
          metadata: { ...finalMetadata, metadataOnly: true },
        });
        clearTruncationForMessage(messageId);
        return;
      }
      rememberFinalContent(messageId, visibleFingerprint);
      if (visible.length <= CoworkRunPolicy.ContentChunkCharacters) {
        emitUiEvent({
          type: PiUiEventType.MessageUpdate,
          sessionId,
          messageId,
          content: visible,
          metadata: finalMetadata,
        });
      } else {
        for (const patch of snapshotToContentPatches(
          sessionId,
          { messageId, content: visible, truncated },
          nextRevision(),
          finalMetadata,
        )) {
          emitUiEvent({ type: PiUiEventType.ContentPatch, sessionId, patch });
        }
      }
      clearTruncationForMessage(messageId);
    },
  );

  runtime.on('toolActivity', (sessionId, event) => {
    emitUiEvent({ type: PiUiEventType.ToolActivity, sessionId, event });
  });

  runtime.on('queueUpdated', (sessionId, items) => {
    const safeItems = slimQueuedMessagesForIpc(items);
    emitUiEvent({ type: PiUiEventType.QueueUpdated, sessionId, items: safeItems });
  });

  runtime.on('permissionRequest', (sessionId: string, request: unknown) => {
    if (runtime.getSessionConfirmationMode(sessionId) === 'text') {
      return;
    }
    const safeRequest = sanitizePermissionRequestForIpc(request);
    if (!safeRequest || typeof safeRequest !== 'object') return;
    const requestRecord = safeRequest as Record<string, unknown>;
    if (typeof requestRecord.requestId !== 'string' || typeof requestRecord.toolName !== 'string') {
      console.warn('[PiWorkbenchForwarder] ignored a malformed permission request');
      return;
    }
    const toolInput =
      requestRecord.toolInput && typeof requestRecord.toolInput === 'object'
        ? (requestRecord.toolInput as Record<string, unknown>)
        : {};
    emitUiEvent({
      type: PiUiEventType.PermissionRequest,
      sessionId,
      request: {
        requestId: requestRecord.requestId,
        toolName: requestRecord.toolName,
        toolInput,
        ...(typeof requestRecord.toolUseId === 'string'
          ? { toolUseId: requestRecord.toolUseId }
          : {}),
      },
    });
  });

  runtime.on('permissionDismiss', (requestId: string) => {
    emitUiEvent({ type: PiUiEventType.PermissionDismiss, sessionId: null, requestId });
  });

  runtime.on('retryNotice', (sessionId, notice) => {
    publish(RuntimeNoticeIpc.Notice, { sessionId, ...notice });
  });

  runtime.on('sessionInterrupted', interruption => {
    emitUiEvent({
      type: PiUiEventType.Interrupted,
      sessionId: interruption.sessionId,
      interruption,
    });
  });

  runtime.on('sessionStopped', (sessionId: string) => {
    coalescer.flush();
    clearSessionStreamBookkeeping(sessionId);
    emitUiEvent({ type: PiUiEventType.Stopped, sessionId });
  });

  runtime.on('complete', (sessionId: string) => {
    coalescer.flush();
    clearSessionStreamBookkeeping(sessionId);
    emitUiEvent({
      type: PiUiEventType.Completed,
      sessionId,
    });
  });

  runtime.on(
    'error',
    (sessionId: string, error: import('../../common/coworkError').CoworkError) => {
      coalescer.flush();
      clearSessionStreamBookkeeping(sessionId);
      emitUiEvent({ type: PiUiEventType.Error, sessionId, error });
    },
  );
};

const bindRunSleepBlocker = (runtime: PiRuntimeAdapter): void => {
  runtime.on('started', (sessionId: string) => {
    setActiveRunSleepBlocker(sessionId, true);
  });
  const release = (sessionId: string): void => {
    setActiveRunSleepBlocker(sessionId, false);
  };
  runtime.on('complete', release);
  runtime.on('sessionStopped', release);
  runtime.on('error', release);
  runtime.on('sessionInterrupted', interruption => release(interruption.sessionId));
};

export const bindPiWorkbenchRuntimeForwarder = (
  runtime: PiRuntimeAdapter,
  getMainWindow: () => BrowserWindow | null,
): void => {
  forwardPiWorkbenchRuntimeToRenderer(runtime, getMainWindow);
  bindRunSleepBlocker(runtime);
};
