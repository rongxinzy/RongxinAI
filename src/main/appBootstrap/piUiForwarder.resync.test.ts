import { EventEmitter } from 'node:events';

import { afterEach, describe, expect, it, vi } from 'vitest';

const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>();

vi.mock('electron', () => ({
  app: { isPackaged: false },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      ipcHandlers.set(channel, handler);
    }),
  },
}));

vi.mock('./runtimeServices', () => ({
  setActiveRunSleepBlocker: vi.fn(),
}));

vi.mock('../coworkRunBridge', () => ({
  bindCoworkRunBridge: vi.fn(),
}));

import type { BrowserWindow } from 'electron';
import type { PiRuntimeAdapter } from '../libs/agentEngine/piRuntimeAdapter';
import { CoworkStreamIpc } from '../../shared/ipc/channels';
import { PiUiEventType, type PiUiEvent } from '../../shared/cowork/piUiEvent';
import { forwardPiWorkbenchRuntimeToRenderer } from './piUiForwarder';

class FakeRuntime extends EventEmitter {
  liveTexts: Array<{
    messageId: string;
    content: string;
    metadata?: Record<string, unknown>;
  }> = [];

  getLiveStreamTexts(_sessionId: string) {
    return this.liveTexts;
  }

  getSessionConfirmationMode(_sessionId: string) {
    return 'ui';
  }
}

afterEach(() => {
  ipcHandlers.clear();
  vi.restoreAllMocks();
});

describe('forwardPiWorkbenchRuntimeToRenderer ResyncDone barrier', () => {
  it('flushes coalesced deltas, sends base snapshots, then emits sequenced ResyncDone with matching resyncId', async () => {
    const runtime = new FakeRuntime();
    runtime.liveTexts = [{ messageId: 'msg-1', content: 'Hello world', metadata: {} }];
    const sent: PiUiEvent[] = [];
    const fakeWindow = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (channel: string, payload: unknown) => {
          if (channel === CoworkStreamIpc.UiEvent) sent.push(payload as PiUiEvent);
        },
      },
    } as unknown as BrowserWindow;

    forwardPiWorkbenchRuntimeToRenderer(runtime as unknown as PiRuntimeAdapter, () => fakeWindow);

    // Queue a delta inside the coalescer window before resync runs.
    runtime.emit('uiStreamChunk', 'sess-1', 'msg-1', {
      type: 'text-delta',
      id: 'p1',
      delta: '!',
    });

    const handler = ipcHandlers.get(CoworkStreamIpc.StreamResync);
    expect(handler).toBeDefined();
    const ok = await handler?.({}, 'sess-1', 'resync-42');
    expect(ok).toBe(true);

    expect(sent.map(e => e.type)).toEqual([
      PiUiEventType.StreamPart,
      PiUiEventType.ContentPatch,
      PiUiEventType.ResyncDone,
    ]);
    // Strictly monotonic sequence ordering guarantees snapshots land before ResyncDone.
    expect(sent.map(e => e.sequence)).toEqual([1, 2, 3]);
    expect(sent[2]).toMatchObject({
      type: PiUiEventType.ResyncDone,
      sessionId: 'sess-1',
      resyncId: 'resync-42',
    });
  });

  it('emits ResyncDone with a generated resyncId for a known session with no live stream texts', async () => {
    const runtime = new FakeRuntime();
    const sent: PiUiEvent[] = [];
    const fakeWindow = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (channel: string, payload: unknown) => {
          if (channel === CoworkStreamIpc.UiEvent) sent.push(payload as PiUiEvent);
        },
      },
    } as unknown as BrowserWindow;

    forwardPiWorkbenchRuntimeToRenderer(runtime as unknown as PiRuntimeAdapter, () => fakeWindow);
    runtime.emit('started', 'sess-empty');
    sent.length = 0;

    const handler = ipcHandlers.get(CoworkStreamIpc.StreamResync);
    expect(await handler?.({}, 'sess-empty')).toBe(true);

    expect(sent).toHaveLength(1);
    expect(sent[0]?.type).toBe(PiUiEventType.ResyncDone);
    if (sent[0]?.type === PiUiEventType.ResyncDone) {
      expect(sent[0].sessionId).toBe('sess-empty');
      expect(sent[0].resyncId.length).toBeGreaterThan(0);
    }
  });

  it('returns false without polluting snapshots or sequence for unknown sessions or destroyed windows', async () => {
    const runtime = new FakeRuntime();
    const sent: PiUiEvent[] = [];
    let destroyed = false;
    const fakeWindow = {
      isDestroyed: () => destroyed,
      webContents: {
        isDestroyed: () => destroyed,
        send: (channel: string, payload: unknown) => {
          if (channel === CoworkStreamIpc.UiEvent) sent.push(payload as PiUiEvent);
        },
      },
    } as unknown as BrowserWindow;

    forwardPiWorkbenchRuntimeToRenderer(runtime as unknown as PiRuntimeAdapter, () => fakeWindow);

    const resyncHandler = ipcHandlers.get(CoworkStreamIpc.StreamResync);
    const snapshotsHandler = ipcHandlers.get(CoworkStreamIpc.RuntimeSnapshots);

    // Unknown session returns false and leaves runtimeSnapshots / sequencer clean.
    expect(await resyncHandler?.({}, 'ghost-session', 'resync-ghost')).toBe(false);
    expect(sent).toHaveLength(0);
    expect(await snapshotsHandler?.({})).toEqual([]);

    // First real event on that session still starts at sequence 1.
    runtime.emit('started', 'ghost-session');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.sequence).toBe(1);

    // Destroyed window returns false without sending ResyncDone.
    destroyed = true;
    expect(await resyncHandler?.({}, 'ghost-session', 'resync-destroyed')).toBe(false);
    expect(sent).toHaveLength(1);
  });
});
