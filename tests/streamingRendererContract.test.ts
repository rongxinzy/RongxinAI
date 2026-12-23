/**
 * Renderer streaming & recovery formal conformance contract tests (#101 P0-1..P2-14).
 * Drives real production modules with zero module mocks.
 */
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CoworkErrorKind } from '../src/common/coworkError';
import { snapshotToContentPatches } from '../src/main/piUiStreamGateway';
import {
  CoworkExecutionMode,
  CoworkSessionMode,
  CoworkSessionSource,
  CoworkSessionStatus,
} from '../src/shared/cowork/constants';
import { PiUiEventSequencer, PiUiEventType, type PiUiEvent } from '../src/shared/cowork/piUiEvent';
import type { PiUiRuntimeSnapshot } from '../src/shared/cowork/piUiRuntimeSnapshot';
import { CoworkRunPolicy } from '../src/shared/cowork/runState';
import { CoworkContentBuffer } from '../src/renderer/services/coworkContentBuffer';
import { CoworkRunSync } from '../src/renderer/services/coworkRunSync';
import {
  createCoworkStreamPipeline,
  type CoworkStreamPipelineDeps,
} from '../src/renderer/services/coworkStreamPipeline';
import { LiveTextStore } from '../src/renderer/services/liveTextStore';
import { PiUiRecovery } from '../src/renderer/services/piUiRecovery';
import {
  RafMessageUpdateBatcher,
  type StreamMessageUpdate,
} from '../src/renderer/services/rafMessageUpdateBatcher';
import { store as appStore } from '../src/renderer/store';
import { expectRunStart } from '../src/renderer/store/slices/coworkRunSlice';
import coworkReducer, {
  addSession,
  deleteSession,
  recoverSession,
  setCurrentSession,
  updateSessionStatus,
} from '../src/renderer/store/slices/coworkSlice';
import { mergeMessageHistory } from '../src/renderer/store/slices/mergeMessageHistory';
import type { CoworkMessage, CoworkSession } from '../src/renderer/types/cowork';

const { Running, Completed, Error: ErrStatus } = CoworkSessionStatus;
const Ev = PiUiEventType;
const LIVE = { isStreaming: true };
const DONE = { isStreaming: false };
const FINAL = { isStreaming: false, isFinal: true };
const REOPEN = { isStreaming: true, isFinal: false, streamReopen: true };
const noop = () => {};
const flushMicro = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
const cleanups: Array<() => void> = [];

const makeScheduler = () => {
  let id = 1;
  const cbs = new Map<number, FrameRequestCallback>();
  return {
    request: (cb: FrameRequestCallback) => {
      cbs.set(id, cb);
      return id++;
    },
    cancel: (k: number) => {
      cbs.delete(k);
    },
    drain: () => {
      while (cbs.size > 0) {
        const batch = [...cbs.values()];
        cbs.clear();
        batch.forEach(cb => cb(0));
      }
    },
  };
};

const msg = (id: string, content: string, metadata?: Record<string, unknown>): CoworkMessage => ({
  id,
  type: 'assistant',
  content,
  timestamp: 1,
  ...(metadata ? { metadata } : {}),
});

const makeSession = (
  id: string,
  status: CoworkSession['status'] = Running,
  messages: CoworkMessage[] = [],
): CoworkSession => ({
  id,
  title: id,
  status,
  mode: CoworkSessionMode.Work,
  pinned: false,
  cwd: '/tmp',
  systemPrompt: '',
  modelOverride: '',
  executionMode: CoworkExecutionMode.Local,
  activeSkillIds: [],
  workspaceId: 'w1',
  agentId: 'main',
  source: CoworkSessionSource.Manual,
  messages,
  messagesOffset: 0,
  totalMessages: messages.length,
  createdAt: 1,
  updatedAt: 1,
});

const mkPatches = (
  sid: string,
  messageId: string,
  content: string,
  rev = 1,
  meta?: Record<string, unknown>,
  truncated = false,
) => snapshotToContentPatches(sid, { messageId, content, truncated }, rev, meta);

function createFx(
  sid: string,
  messages: CoworkMessage[] = [],
  overrides: Partial<CoworkStreamPipelineDeps> = {},
) {
  const store = configureStore({ reducer: { cowork: coworkReducer } });
  store.dispatch(addSession(makeSession(sid, Running, messages)));
  const scheduler = makeScheduler();
  const live = new LiveTextStore({ schedule: cb => cb() });
  const seq = new PiUiEventSequencer(() => crypto.randomUUID());
  let gaps = 0;
  const pipeline = createCoworkStreamPipeline({
    dispatch: a => store.dispatch(a),
    getCoworkState: () => store.getState().cowork,
    liveText: live,
    scheduler,
    shouldApply: () => true,
    onSequenceGap: () => {
      gaps += 1;
    },
    onContentGap: noop,
    onUnknownSession: noop,
    ...overrides,
  });
  cleanups.push(() => pipeline.dispose());
  const send = (p: Parameters<PiUiEventSequencer['next']>[0]): PiUiEvent => {
    const e = seq.next(p);
    pipeline.handleUiEvent(e);
    return e;
  };
  const d = (mid: string, text: string) => ({
    type: Ev.StreamPart,
    sessionId: sid,
    messageId: mid,
    chunk: { type: 'text-delta' as const, id: 'p1', delta: text },
  });
  const u = (mid: string, content: string, metadata?: Record<string, unknown>) => ({
    type: Ev.MessageUpdate,
    sessionId: sid,
    messageId: mid,
    content,
    metadata,
  });
  return {
    store,
    drain: scheduler.drain,
    live,
    seq,
    pipeline,
    send,
    delta: (mid: string, text: string, drop = false) =>
      drop ? seq.next(d(mid, text)) : send(d(mid, text)),
    upd: (mid: string, c: string, m?: Record<string, unknown>, drop = false) =>
      drop ? seq.next(u(mid, c, m)) : send(u(mid, c, m)),
    patch: (mid: string, c: string, rev = 1, m?: Record<string, unknown>, trunc = false) => {
      for (const patch of mkPatches(sid, mid, c, rev, m, trunc)) {
        send({ type: Ev.ContentPatch, sessionId: sid, patch });
      }
    },
    addMsg: (m: CoworkMessage) => send({ type: Ev.Message, sessionId: sid, message: m }),
    find: (id: string) => store.getState().cowork.currentSession?.messages.find(m => m.id === id),
    gaps: () => gaps,
  };
}

function makeRecovery(
  readRuntime: () => Promise<PiUiRuntimeSnapshot[]>,
  readSession: () => Promise<CoworkSession | null>,
  fx?: ReturnType<typeof createFx>,
  onApply?: (s: CoworkSession) => void,
) {
  const r = new PiUiRecovery({
    readRuntime,
    readSession,
    prepare: async () => {},
    applyStatus: s => fx?.store.dispatch(updateSessionStatus({ ...s, recovered: true })),
    applySession: (session, preserveLiveContent) => {
      onApply?.(session);
      fx?.store.dispatch(recoverSession({ session, preserveLiveContent }));
    },
    flush: () => fx?.pipeline.flush(),
  });
  cleanups.push(() => r.dispose());
  return r;
}

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('renderer streaming & recovery contract (P0-1..P2-14)', () => {
  it('P0-1: ResyncDone during recover keeps SQLite final body', async () => {
    const sid = 's-p0-1';
    const dbRead = Promise.withResolvers<CoworkSession | null>();
    const resyncIds: string[] = [];
    let pending: Promise<void> | undefined;
    let recovery!: PiUiRecovery;
    const fx = createFx(sid, [msg('m1', '', LIVE)], {
      shouldApply: e => recovery.observe(e),
      onSequenceGap: id => {
        pending = recovery.recover(id);
      },
      requestStreamResync: (_id, rid) => {
        if (rid) resyncIds.push(rid);
        return Promise.resolve(true);
      },
    });
    fx.store.dispatch(updateSessionStatus({ sessionId: sid, status: Running }));
    recovery = makeRecovery(
      async () => [{ sessionId: sid, sequence: 5, status: Completed }],
      () => dbRead.promise,
      fx,
    );

    fx.send({ type: Ev.Started, sessionId: sid });
    fx.delta('m1', 'Partial');
    fx.upd('m1', 'Canonical final', FINAL, true);
    fx.send({ type: Ev.QueueUpdated, sessionId: sid, items: [] });
    fx.send({ type: Ev.ResyncDone, sessionId: sid, resyncId: resyncIds[0]! });
    dbRead.resolve(makeSession(sid, Completed, [msg('m1', 'Canonical final', DONE)]));
    await pending;

    expect(fx.find('m1')).toMatchObject({ content: 'Canonical final', metadata: DONE });
    expect(fx.live.getSnapshot('m1')).toBeUndefined();
    expect(
      mergeMessageHistory([msg('m1', 'DB final', DONE)], [msg('m1', '', LIVE)])[0],
    ).toMatchObject({ content: 'DB final', metadata: DONE });
  });

  it('P0-2: readRuntime precedes readSession and watermark keeps terminal cleanup', async () => {
    const order: string[] = [];
    let finalized = false;
    const toctou = makeRecovery(
      async () => {
        order.push('runtime');
        finalized = true;
        return [{ sessionId: 'st', sequence: 3, status: Running }];
      },
      async () => {
        order.push('session');
        return makeSession('st', Running, [
          msg('m1', finalized ? 'Final DB' : '', { isStreaming: !finalized }),
        ]);
      },
      undefined,
      s => {
        expect(s.status).toBe(Running);
        expect(s.messages[0]?.content).toBe('Final DB');
      },
    );
    await toctou.recover('st');
    expect(order).toEqual(['runtime', 'session']);

    const sid = 's-p0-2';
    let recovery!: PiUiRecovery;
    const fx = createFx(sid, [msg('m1', 'Final DB text', DONE)], {
      shouldApply: e => recovery.observe(e),
    });
    fx.live.setSnapshot('m-live', 'Orphaned live', sid);
    recovery = makeRecovery(
      async () => [{ sessionId: sid, sequence: 5, status: ErrStatus }],
      async () => null,
      fx,
    );
    await recovery.bootstrap();

    fx.seq.next({ type: Ev.Started, sessionId: sid });
    fx.delta('m2', 'STALE');
    expect(fx.gaps()).toBe(0);
    expect(fx.live.getSnapshot('m2')).toBeUndefined();
    expect(fx.live.getSnapshot('m-live')).toBe('Orphaned live');

    fx.upd('m1', 'STALE OVERWRITE', DONE);
    fx.drain();
    expect(fx.find('m1')?.content).toBe('Final DB text');

    fx.seq.next({ type: Ev.QueueUpdated, sessionId: sid, items: [] });
    const errEvt = fx.send({
      type: Ev.Error,
      sessionId: sid,
      error: { kind: CoworkErrorKind.Unknown, message: 'Backend failed' },
    });
    fx.drain();
    expect(fx.live.getSnapshot('m-live')).toBeUndefined();
    expect(
      fx.store
        .getState()
        .cowork.currentSession?.messages.some(m => m.metadata?.error === 'Backend failed'),
    ).toBe(true);
    expect(recovery.observe(errEvt)).toBe(false);
  });

  it('P0-3: late streaming ContentPatch cannot resurrect live text', () => {
    const fx = createFx('s-p0-3', [msg('m1', '', LIVE)]);
    fx.upd('m1', 'Final', FINAL);
    fx.drain();
    fx.patch('m1', 'STALE', 1, LIVE);
    expect(fx.live.getSnapshot('m1')).toBeUndefined();
  });

  it('P0-4: same-frame streamReopen preserves retry deltas', () => {
    const sid = 's-p0-4';
    const fx = createFx(sid, [msg('m1', 'A1', FINAL), msg('m2', 'A1 big', FINAL)]);
    fx.upd('m1', 'A1', FINAL);
    fx.drain();
    fx.upd('m1', 'A1', REOPEN);
    fx.delta('m1', 'Recovered ');
    fx.drain();
    fx.delta('m1', 'suffix');
    expect(fx.live.getSnapshot('m1')).toBe('Recovered suffix');
    expect(fx.find('m1')?.metadata?.isStreaming).toBe(true);
    expect(fx.find('m1')?.metadata?.streamReopen).toBeUndefined();

    fx.patch('m2', 'R'.repeat(65_000), 1, REOPEN);
    fx.delta('m2', 'RetryDelta');
    fx.drain();
    expect(fx.live.getSnapshot('m2')).toBe('RetryDelta');
    expect(fx.find('m2')?.metadata).toMatchObject({ isStreaming: true });
    expect(fx.find('m2')?.metadata?.streamReopen).toBeUndefined();
  });

  it('P0-5 & P1-10: resync timeout unblocks new messages and guards pre-gap entries', async () => {
    vi.useFakeTimers();
    const fxA = createFx('s-p0-5', [], { requestStreamResync: () => Promise.resolve(true) });
    fxA.seq.next({ type: Ev.Started, sessionId: 's-p0-5' });
    fxA.patch('m1', 'ABC', 1, LIVE);
    expect(fxA.live.getSnapshot('m1')).toBe('ABC');
    expect(fxA.gaps()).toBe(1);
    vi.advanceTimersByTime(5_000);
    expect(fxA.gaps()).toBe(2);
    fxA.delta('m2', 'Brand new');
    expect(fxA.live.getSnapshot('m2')).toBe('Brand new');

    vi.spyOn(console, 'error').mockImplementation(noop);
    const fxB = createFx('s-p1-10', [], {
      requestStreamResync: () => Promise.reject(new Error('resync failed')),
    });
    fxB.delta('m1', 'Hello ');
    fxB.delta('m1', 'middle ', true);
    fxB.delta('m1', 'still ');
    await flushMicro();
    expect(fxB.gaps()).toBe(2);
    fxB.delta('m1', 'world!');
    expect(fxB.live.getSnapshot('m1')).toBeUndefined();
    fxB.delta('m2', 'Fresh');
    expect(fxB.live.getSnapshot('m2')).toBe('Fresh');
  });

  it('P0-6: CoworkContentBuffer LRU never self-evicts >60k patch', () => {
    let gaps = 0;
    const buf = new CoworkContentBuffer(() => {
      gaps += 1;
    });
    buf.apply(mkPatches('s1', 'm1', 'seed', 1)[0]!);
    const filler = 'x'.repeat(1_995_000);
    for (let i = 0; i < 8; i += 1) {
      for (const p of mkPatches('s1', `o-${i}`, filler, 1)) buf.apply(p);
    }
    const big = 'Z'.repeat(100_000);
    const patches = mkPatches('s1', 'm1', big, 2);
    expect(buf.apply(patches[0]!)).toBeNull();
    expect(buf.apply(patches[1]!)?.content).toBe(big);
    expect(gaps).toBe(0);
    expect(buf.latest('m1')).toBe(big);
  });

  it('P0-7: Message hydration enforces Invariant 4 and terminal metadata', () => {
    const fx = createFx('s-p0-7');
    fx.patch('m1', 'Base', 1, LIVE);
    fx.delta('m1', ' + live');
    fx.addMsg(msg('m1', '', LIVE));
    fx.drain();
    expect(fx.find('m1')?.content).toBe('');
    expect(fx.live.getSnapshot('m1')).toBe('Base + live');

    fx.patch('m2', 'Final', 2, FINAL, true);
    fx.drain();
    fx.addMsg(msg('m2', '', LIVE));
    fx.drain();
    expect(fx.find('m2')).toMatchObject({
      content: 'Final',
      metadata: { ...FINAL, contentTruncated: true },
    });
  });

  it('P1-8: metadataOnly final clears liveText and merges prior metadata', () => {
    const fx = createFx('s-p1-8', [msg('m1', '', LIVE)]);
    fx.delta('m1', 'Hello');
    fx.upd('m1', '', { ...DONE, metadataOnly: true });
    fx.drain();
    expect(fx.live.getSnapshot('m1')).toBeUndefined();
    expect(fx.find('m1')?.metadata?.isStreaming).toBe(false);

    const flushed: StreamMessageUpdate[][] = [];
    const bs = makeScheduler();
    const batcher = new RafMessageUpdateBatcher(u => flushed.push(u), bs);
    batcher.enqueue({
      sessionId: 's',
      messageId: 'm2',
      metadata: { isFinal: true, usage: { total: 42 } },
      metadataOnly: true,
    });
    batcher.enqueue({ sessionId: 's', messageId: 'm2', content: 'Final', metadata: DONE });
    bs.drain();
    expect(flushed[0]?.[0]).toEqual({
      sessionId: 's',
      messageId: 'm2',
      content: 'Final',
      metadata: { isFinal: true, usage: { total: 42 }, ...DONE },
    });
  });

  it('P1-9: TerminalBodyAtMostOnce downgrades duplicate finals', () => {
    const fx = createFx('s-p1-9', [msg('m1', '', LIVE), msg('m2', '', LIVE)]);
    fx.upd('m1', 'Body A', DONE);
    fx.drain();
    fx.upd('m1', 'Body B', FINAL);
    fx.drain();
    expect(fx.find('m1')).toMatchObject({ content: 'Body A', metadata: { isFinal: true } });

    fx.patch('m2', 'Patch A', 1, DONE);
    fx.drain();
    fx.patch('m2', 'Patch B', 2, FINAL);
    fx.drain();
    expect(fx.find('m2')).toMatchObject({ content: 'Patch A', metadata: { isFinal: true } });
  });

  it('P1-11: LiveTextStore 256-entry LRU keeps active stream', () => {
    const live = new LiveTextStore({ schedule: cb => cb() });
    const d = (text: string) => ({ type: 'text-delta' as const, id: 'p1', delta: text });
    live.applyChunk('m-active', d('Prefix '), 's1');
    for (let i = 0; i < 256; i += 1) {
      live.applyChunk('m-active', d('.'), 's1');
      live.applyChunk(`o-${i}`, d('x'), 's1');
    }
    live.applyChunk('m-active', d('END'), 's1');
    expect(live.getSnapshot('m-active')).toBe(`Prefix ${'.'.repeat(256)}END`);
  });

  it('P1-12: CoworkRunSync recovers on running=false with snapshot=null', async () => {
    vi.useFakeTimers();
    const sid = 's-p1-12';
    appStore.dispatch(addSession(makeSession(sid, Running)));
    appStore.dispatch(updateSessionStatus({ sessionId: sid, status: Running }));
    const ev = { addEventListener: noop, removeEventListener: noop };
    vi.stubGlobal('document', { visibilityState: 'visible', ...ev });
    vi.stubGlobal('window', {
      ...ev,
      electron: {
        cowork: {
          getRunSnapshot: vi
            .fn()
            .mockResolvedValue({ success: true, snapshot: null, running: false }),
          onStreamRunState: () => noop,
        },
      },
    });
    const canonical = vi.fn(async () => {});
    const sync = new CoworkRunSync(noop, canonical);
    const stop = sync.start();
    await flushMicro();
    vi.advanceTimersByTime(CoworkRunPolicy.EmitMs);
    await flushMicro();
    expect(canonical).toHaveBeenCalledWith(sid);

    canonical.mockClear();
    appStore.dispatch(expectRunStart({ sessionId: sid, startedAt: Date.now() + 1_000 }));
    await sync.recover(sid);
    expect(canonical).toHaveBeenCalledWith(sid);
    stop();
    appStore.dispatch(deleteSession(sid));
  });

  it('P1-13: setCurrentSession applies updated content and metadata', () => {
    const s1 = coworkReducer(
      undefined,
      setCurrentSession(makeSession('s13', Completed, [msg('m1', '', LIVE)])),
    );
    const s2 = coworkReducer(
      s1,
      setCurrentSession(makeSession('s13', Completed, [msg('m1', 'Persisted', DONE)])),
    );
    expect(s2.currentSession?.messages[0]).toMatchObject({ content: 'Persisted', metadata: DONE });
  });

  it('P2-14: MessageRemoved clears contentBuffer and pending batcher', () => {
    const fx = createFx('s-p2-14', [msg('m-del', '', LIVE)]);
    fx.patch('m-del', 'Secret', 1, DONE);
    fx.send({ type: Ev.MessageRemoved, sessionId: 's-p2-14', messageId: 'm-del' });
    fx.drain();
    expect(fx.store.getState().cowork.currentSession?.messages).toHaveLength(0);
    fx.addMsg(msg('m-del', ''));
    fx.drain();
    expect(fx.find('m-del')?.content).toBe('');
  });
});
