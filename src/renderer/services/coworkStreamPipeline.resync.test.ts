import { configureStore } from '@reduxjs/toolkit';
import { describe, expect, it, vi } from 'vitest';

import { PiUiEventSequencer, PiUiEventType } from '../../shared/cowork/piUiEvent';
import coworkReducer from '../store/slices/coworkSlice';
import { createCoworkStreamPipeline } from './coworkStreamPipeline';
import { LiveTextStore } from './liveTextStore';

const createManualScheduler = () => {
  const callbacks: Array<() => void> = [];
  return {
    request: (cb: FrameRequestCallback) => {
      callbacks.push(() => cb(0));
      return callbacks.length;
    },
    cancel: () => {},
    flush: () => {
      while (callbacks.length > 0) callbacks.shift()?.();
    },
  };
};

describe('createCoworkStreamPipeline ResyncDone barrier', () => {
  it('waits for matching ResyncDone even when requestStreamResync resolves before snapshots arrive', async () => {
    const store = configureStore({ reducer: { cowork: coworkReducer } });
    const scheduler = createManualScheduler();
    const liveText = new LiveTextStore({ schedule: cb => cb() });
    const sequencer = new PiUiEventSequencer(() => crypto.randomUUID());
    const capturedResyncIds: string[] = [];

    const pipeline = createCoworkStreamPipeline({
      dispatch: action => store.dispatch(action),
      getCoworkState: () => store.getState().cowork,
      liveText,
      scheduler,
      shouldApply: () => true,
      onSequenceGap: () => {},
      onContentGap: () => {},
      onUnknownSession: () => {},
      // Simulate invoke reply settling BEFORE webContents.send delivers snapshots + ResyncDone.
      requestStreamResync: (_sessionId, resyncId) => {
        if (resyncId) capturedResyncIds.push(resyncId);
        return Promise.resolve(true);
      },
    });

    // Seed an active live entry, then drop sequence 2 to force a gap on sequence 3.
    pipeline.handleUiEvent(
      sequencer.next({
        type: PiUiEventType.StreamPart,
        sessionId: 'sess-1',
        messageId: 'msg-1',
        chunk: { type: 'text-delta', id: 'p1', delta: 'Hel' },
      }),
    );
    expect(liveText.getSnapshot('msg-1')).toBe('Hel');

    sequencer.next({
      type: PiUiEventType.StreamPart,
      sessionId: 'sess-1',
      messageId: 'msg-1',
      chunk: { type: 'text-delta', id: 'p1', delta: 'lo ' },
    }); // dropped

    pipeline.handleUiEvent(
      sequencer.next({
        type: PiUiEventType.StreamPart,
        sessionId: 'sess-1',
        messageId: 'msg-1',
        chunk: { type: 'text-delta', id: 'p1', delta: 'wor' },
      }),
    );

    // Let the requestStreamResync promise settle BEFORE any snapshot or ResyncDone arrives.
    await Promise.resolve();
    expect(capturedResyncIds).toHaveLength(1);
    const resyncId = capturedResyncIds[0]!;

    // Still awaitingBase because ResyncDone has not arrived yet; stray deltas must be dropped.
    pipeline.handleUiEvent(
      sequencer.next({
        type: PiUiEventType.StreamPart,
        sessionId: 'sess-1',
        messageId: 'msg-1',
        chunk: { type: 'text-delta', id: 'p1', delta: 'STRAY' },
      }),
    );
    expect(liveText.getSnapshot('msg-1')).toBeUndefined();

    // A stale ResyncDone with a different resyncId must be ignored.
    pipeline.handleUiEvent(
      sequencer.next({
        type: PiUiEventType.ResyncDone,
        sessionId: 'sess-1',
        resyncId: 'stale-resync',
      }),
    );
    expect(liveText.getSnapshot('msg-1')).toBeUndefined();

    // Now the base snapshot lands, followed by the matching ResyncDone barrier.
    pipeline.handleUiEvent(
      sequencer.next({
        type: PiUiEventType.ContentPatch,
        sessionId: 'sess-1',
        patch: {
          sessionId: 'sess-1',
          messageId: 'msg-1',
          revision: 1,
          baseRevision: 0,
          offset: 0,
          content: 'Hello wor',
          totalLength: 9,
          complete: true,
          truncated: false,
          metadata: { isStreaming: true },
        },
      }),
    );
    pipeline.handleUiEvent(
      sequencer.next({
        type: PiUiEventType.ResyncDone,
        sessionId: 'sess-1',
        resyncId,
      }),
    );

    expect(liveText.getSnapshot('msg-1')).toBe('Hello wor');

    // Subsequent deltas append cleanly onto the resynced base.
    pipeline.handleUiEvent(
      sequencer.next({
        type: PiUiEventType.StreamPart,
        sessionId: 'sess-1',
        messageId: 'msg-1',
        chunk: { type: 'text-delta', id: 'p1', delta: 'ld!' },
      }),
    );
    expect(liveText.getSnapshot('msg-1')).toBe('Hello world!');
    pipeline.dispose();
  });

  it('falls back to endSessionResync when requestStreamResync rejects or returns false', async () => {
    const store = configureStore({ reducer: { cowork: coworkReducer } });
    const scheduler = createManualScheduler();
    const liveText = new LiveTextStore({ schedule: cb => cb() });
    const endSpy = vi.spyOn(liveText, 'endSessionResync');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sequencer = new PiUiEventSequencer(() => crypto.randomUUID());

    const pipeline = createCoworkStreamPipeline({
      dispatch: action => store.dispatch(action),
      getCoworkState: () => store.getState().cowork,
      liveText,
      scheduler,
      shouldApply: () => true,
      onSequenceGap: () => {},
      onContentGap: () => {},
      onUnknownSession: () => {},
      requestStreamResync: () => Promise.reject(new Error('ipc closed')),
    });

    sequencer.next({ type: PiUiEventType.Started, sessionId: 'sess-err' }); // dropped
    pipeline.handleUiEvent(sequencer.next({ type: PiUiEventType.Started, sessionId: 'sess-err' }));

    await Promise.resolve();
    await Promise.resolve();
    expect(endSpy).toHaveBeenCalledWith('sess-err');
    expect(errorSpy).toHaveBeenCalled();

    errorSpy.mockRestore();
    pipeline.dispose();
  });
});
