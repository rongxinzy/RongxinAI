/**
 * Main-process streaming contract tests (#103 P0-1..P2-10).
 * Real production chain via streamingPipelineHarness (zero vi.mock/vi.doMock).
 * Import order: piRuntimeAdapter.testHarness must be evaluated first.
 */
import '../src/main/libs/agentEngine/piRuntimeAdapter.testHarness';
import { setupPiRuntimeAdapterSuite } from '../src/main/libs/agentEngine/piRuntimeAdapter.testHarness';
import {
  PiTurnBuilder,
  PiUiEventType,
  createStreamingHarness,
  mulberry32,
  type PiUiEvent,
  type StreamingHarness,
} from './helpers/streamingPipelineHarness';
import { describe, expect, it, vi } from 'vitest';
import { CoworkRunPolicy } from '../src/shared/cowork/runState';
import { CoworkStreamIpc } from '../src/shared/ipc/channels';
import { subscribePiUiEvents } from '../src/main/appBootstrap/piUiForwarder';
import { CoworkContentProjection } from '../src/main/coworkContentProjection';
import { snapshotToContentPatches } from '../src/main/piUiStreamGateway';
import { UiMessageChunkCoalescer } from '../src/main/streaming/uiMessageChunkCoalescer';

type Block = { type: 'text'; text: string } | { type: 'thinking'; thinking: string };
const MAX = CoworkRunPolicy.MaximumContentCharacters;
const CHUNK = CoworkRunPolicy.ContentChunkCharacters;
const txt = (text: string): Block => ({ type: 'text', text });
const thk = (thinking: string): Block => ({ type: 'thinking', thinking });

async function runH(
  sessionId: string,
  fn: (h: StreamingHarness) => Promise<void> | void,
  useSqliteStore?: true,
): Promise<void> {
  const h = await createStreamingHarness(
    useSqliteStore ? { sessionId, useSqliteStore: true } : { sessionId },
  );
  try {
    await fn(h);
  } finally {
    h.dispose();
  }
}

const open = (h: StreamingHarness): void => {
  for (const e of [
    { type: 'agent_start' },
    { type: 'turn_start' },
    { type: 'message_start', message: { role: 'assistant', content: [] } },
  ]) {
    h.emitPi(e);
  }
};

const finish = (h: StreamingHarness, content: Block[], retryEnd = false): void => {
  h.emitPi({ type: 'message_end', message: { role: 'assistant', content, stopReason: 'stop' } });
  h.emitPi({ type: 'turn_end' });
  h.emitPi({ type: 'agent_end' });
  if (retryEnd) h.emitPi({ type: 'auto_retry_end', success: true, attempt: 1 });
  h.emitPi({ type: 'agent_settled' });
  h.settle();
};

const fail = (h: StreamingHarness, content: Block[], retry = true): void => {
  h.emitPi({
    type: 'message_end',
    message: { role: 'assistant', content, stopReason: 'error', errorMessage: '503' },
  });
  h.emitPi({ type: 'agent_end', willRetry: true });
  if (retry) h.emitPi({ type: 'auto_retry_start', attempt: 1 });
};

const emitD = (
  h: StreamingHarness,
  type: 'text_delta' | 'thinking_delta',
  contentIndex: number,
  delta: string,
  content?: Block[],
): void => {
  h.emitPi({
    type: 'message_update',
    assistantMessageEvent: { type, contentIndex, delta },
    ...(content ? { message: { role: 'assistant', content } } : {}),
  });
};

const flush = (h: StreamingHarness, ms = 32): void => {
  h.tick(ms);
  h.runFrames();
};

const isFinalBody = (e: PiUiEvent, id: string): boolean =>
  (e.type === PiUiEventType.MessageUpdate &&
    e.messageId === id &&
    e.metadata?.isStreaming === false &&
    e.metadata?.metadataOnly !== true) ||
  (e.type === PiUiEventType.ContentPatch &&
    e.patch.messageId === id &&
    e.patch.complete &&
    e.patch.metadata?.isStreaming === false);

const deltaOf = (e: PiUiEvent): string | undefined =>
  e.type === PiUiEventType.StreamPart ? (e.chunk as { delta?: string }).delta : undefined;

const assertCommitted = (h: StreamingHarness, id: string, contentOrLen: string | number): void => {
  const m = h.message(id);
  expect(m?.metadata?.isStreaming).toBe(false);
  if (typeof contentOrLen === 'number') expect(m?.content.length).toBe(contentOrLen);
  else expect(m?.content).toBe(contentOrLen);
  expect(h.live.getSnapshot(id)).toBeUndefined();
};

describe('main-process streaming contracts (#103 P0-1..P2-10)', () => {
  setupPiRuntimeAdapterSuite();

  it('P0-1: CoworkContentProjection skips assistant/streaming seeds', async () => {
    await runH('p0-1a', h => {
      const a = 'A'.repeat(65_000);
      const full = `${a}${'B'.repeat(1_000)}`;
      open(h);
      emitD(h, 'text_delta', 0, a, [txt(a)]);
      emitD(h, 'text_delta', 0, 'B'.repeat(1_000), [txt(full)]);
      flush(h);
      const id = h.answerMessageIds()[0]!;
      expect(h.live.getSnapshot(id)?.length).toBe(66_000);
      finish(h, [txt(full)]);
      assertCommitted(h, id, 66_000);
    });

    await runH('p0-1b', h => {
      h.runtime.emit('message', h.sessionId, {
        id: 'u-large',
        type: 'user',
        content: 'U'.repeat(65_000),
        timestamp: Date.now(),
      });
      h.tick(16);
      h.emitPi({ type: 'agent_start' });
      h.emitPi({ type: 'turn_start' });
      finish(h, [txt('R'.repeat(65_000))]);
      assertCommitted(h, h.answerMessageIds()[0]!, 65_000);
    });
  });

  it('P0-2: interleaved thinking -> text -> thinking commits once and keeps 2M cap', async () => {
    await runH('p0-2a', async h => {
      const blocks = [thk('Thought 1'), txt('Answer 1'), thk(' Thought 2')];
      open(h);
      emitD(h, 'thinking_delta', 0, 'Thought 1', blocks.slice(0, 1));
      emitD(h, 'text_delta', 1, 'Answer 1', blocks.slice(0, 2));
      emitD(h, 'thinking_delta', 2, ' Thought 2', blocks);
      flush(h);

      const tId = h.thinkingMessageIds()[0]!;
      expect(h.displayed(tId)).toBe('Thought 1 Thought 2');
      expect(h.message(tId)?.metadata?.isStreaming).toBe(true);
      expect(await h.handlers.get(CoworkStreamIpc.StreamResync)?.({}, h.sessionId, 'r-2a')).toBe(
        true,
      );
      flush(h, 16);
      expect(h.displayed(tId)).toBe('Thought 1 Thought 2');

      finish(h, blocks);
      const evs = h.sessionIpcEvents();
      const finals = evs.map((e, i) => (isFinalBody(e, tId) ? i : -1)).filter(i => i >= 0);
      expect(finals).toHaveLength(1);
      expect(
        evs
          .slice(finals[0]! + 1)
          .filter(e => e.type === PiUiEventType.StreamPart && e.messageId === tId),
      ).toHaveLength(0);
      assertCommitted(h, tId, 'Thought 1 Thought 2');
    });

    await runH('p0-2b', h => {
      const part = 't'.repeat(200_000);
      open(h);
      for (let i = 0; i < 10; i += 1) {
        emitD(h, 'thinking_delta', 0, part);
        h.tick(16);
      }
      emitD(h, 'text_delta', 1, 'hi');
      emitD(h, 'thinking_delta', 2, 'z'.repeat(10_000));
      flush(h);
      const tId = h.thinkingMessageIds()[0]!;
      const chars = h
        .sessionIpcEvents()
        .filter(e => e.type === PiUiEventType.StreamPart && e.messageId === tId)
        .reduce((s, e) => s + (deltaOf(e)?.length ?? 0), 0);
      expect(chars).toBeLessThanOrEqual(MAX);
    });
  }, 30_000);

  it('P0-3: getLiveStreamTexts and StreamResync skip finalized errored messages', async () => {
    await runH('p0-3', async h => {
      const body = 'Partial answer before error';
      open(h);
      emitD(h, 'text_delta', 0, body, [txt(body)]);
      flush(h);
      const id = h.answerMessageIds()[0]!;
      fail(h, [txt(body)], false);
      h.settle();

      assertCommitted(h, id, body);
      expect(h.runtime.getLiveStreamTexts(h.sessionId)).toEqual([]);

      const before = h.sessionIpcEvents().length;
      expect(await h.handlers.get(CoworkStreamIpc.StreamResync)?.({}, h.sessionId, 'r-err')).toBe(
        true,
      );
      h.settle();
      expect(
        h
          .sessionIpcEvents()
          .slice(before)
          .filter(
            e => e.type === PiUiEventType.ContentPatch && e.patch.metadata?.isStreaming === true,
          ),
      ).toHaveLength(0);
      expect(h.live.getSnapshot(id)).toBeUndefined();
    });
  });

  it('P1-4: streamReopen chunks at 60k, caps at 2M, clears dedup, keeps reseeded text', async () => {
    await runH('p1-4a', h => {
      const big = 'x'.repeat(MAX + 500);
      open(h);
      emitD(h, 'text_delta', 0, big);
      const errSpy = vi.spyOn(console, 'error');
      try {
        fail(h, [txt(big)]);
      } finally {
        const errCall = errSpy.mock.calls.find(args => args[0] === '[PiRuntime] Assistant error:');
        errSpy.mockRestore();
        expect(typeof errCall?.[3]).toBe('string');
        expect((errCall?.[3] as string).length).toBeLessThanOrEqual(1024);
      }
      const before = h.sessionIpcEvents().length;
      h.emitPi({ type: 'turn_start' });
      h.tick(32);

      const reopen = h.sessionIpcEvents().slice(before);
      expect(
        reopen.filter(
          e => e.type === PiUiEventType.MessageUpdate && e.metadata?.streamReopen === true,
        ),
      ).toHaveLength(0);
      const patches = reopen.filter(
        (e): e is Extract<PiUiEvent, { type: typeof PiUiEventType.ContentPatch }> =>
          e.type === PiUiEventType.ContentPatch && e.patch.metadata?.streamReopen === true,
      );
      expect(patches.length).toBeGreaterThan(1);
      expect(
        patches.every(e => e.patch.content.length <= CHUNK && e.patch.totalLength === MAX),
      ).toBe(true);
      expect(patches[0]?.patch.offset).toBe(0);
      expect(patches.at(-1)?.patch.complete).toBe(true);
      expect(patches.at(-1)?.patch.metadata?.contentTruncated).toBe(true);
    });

    await runH('p1-4b', h => {
      const body = 'Deterministic partial reply';
      open(h);
      emitD(h, 'text_delta', 0, body, [txt(body)]);
      fail(h, [txt(body)]);
      h.emitPi({ type: 'turn_start' });
      flush(h, 16);
      expect(
        h.runtime.activeSessions.get(h.sessionId)?.piTranslatorState.streamedAssistantText,
      ).toBe(body);
      const id = h.answerMessageIds()[0]!;
      const before = h.sessionIpcEvents().length;
      h.emitPi({ type: 'message_start', message: { role: 'assistant', content: [] } });
      emitD(h, 'text_delta', 0, body, [txt(body)]);
      finish(h, [txt(body)], true);
      expect(
        h
          .sessionIpcEvents()
          .slice(before)
          .filter(e => isFinalBody(e, id)),
      ).toHaveLength(1);
      assertCommitted(h, id, body);
    });
  }, 30_000);

  it('P1-5: stopSession finalizes once BEFORE Stopped without rollback', async () => {
    await runH(
      'p1-5',
      h => {
        const body = `H${'e'.repeat(500)}`;
        open(h);
        emitD(h, 'text_delta', 0, 'H', [txt('H')]);
        emitD(h, 'text_delta', 0, 'e'.repeat(500), [txt(body)]);
        flush(h);
        const id = h.answerMessageIds()[0]!;

        let atStop: string | undefined;
        const off = subscribePiUiEvents(e => {
          if (e.sessionId === h.sessionId && e.type === PiUiEventType.Stopped) {
            h.flushDeliveries();
            h.runFrames();
            atStop = h.displayed(id);
          }
        });
        try {
          h.runtime.stopSession(h.sessionId);
          h.settle();
        } finally {
          off();
        }

        const evs = h.sessionIpcEvents();
        const stopIdx = evs.findIndex(e => e.type === PiUiEventType.Stopped);
        expect(stopIdx).toBeGreaterThan(0);
        expect(
          evs
            .slice(stopIdx + 1)
            .filter(
              e => e.type === PiUiEventType.MessageUpdate || e.type === PiUiEventType.ContentPatch,
            ),
        ).toHaveLength(0);
        expect(
          evs.filter(e => e.type === PiUiEventType.MessageUpdate && e.messageId === id),
        ).toHaveLength(1);
        expect(atStop).toBe(body);
        assertCommitted(h, id, body);
      },
      true,
    );
  });

  it('P1-6: 2M truncation and 60k ContentPatch chunking preserve surrogate pairs', async () => {
    const chunkText = `${'a'.repeat(CHUNK - 1)}🚀b`;
    const patches = snapshotToContentPatches(
      'p1-6p',
      { messageId: 'm1', content: chunkText, truncated: false },
      1,
    );
    expect(patches).toHaveLength(2);
    expect(patches.every(p => p.content.isWellFormed())).toBe(true);
    expect(patches.map(p => p.content).join('')).toBe(chunkText);

    const proj = await new CoworkContentProjection().project(
      'p1-6proj',
      'm2',
      `${'a'.repeat(MAX - 1)}🚀tail`,
    );
    expect(proj.every(p => p.content.isWellFormed())).toBe(true);
    expect(proj.map(p => p.content).join('').length).toBe(MAX - 1);

    await runH('p1-6', h => {
      const prefix = 'a'.repeat(MAX - 1);
      open(h);
      emitD(h, 'text_delta', 0, prefix);
      h.tick(32);
      emitD(h, 'text_delta', 0, '🚀tail');
      flush(h);
      const id = h.answerMessageIds()[0]!;
      expect((h.live.getSnapshot(id) ?? '').isWellFormed()).toBe(true);
      expect(h.live.getSnapshot(id)?.length).toBe(MAX - 1);
      finish(h, [txt(`${prefix}🚀tail`)]);
      expect((h.message(id)?.content ?? '').isWellFormed()).toBe(true);
      expect(h.message(id)?.content.length).toBe(MAX - 1);
      expect(h.message(id)?.metadata?.contentTruncated).toBe(true);
    });
  }, 30_000);

  it('P1-7: coalescer clears pending before emit and IPC precedes observers', async () => {
    const emitted: string[] = [];
    let failOnce = true;
    const coalescer = new UiMessageChunkCoalescer(
      p => {
        emitted.push((p.chunk as { delta?: string }).delta ?? '');
        if (failOnce) {
          failOnce = false;
          throw new Error('boom');
        }
      },
      () => 0,
    );
    coalescer.push('s', 'm', { type: 'text-delta', id: 'p1', delta: 'STUCK' });
    expect(() => coalescer.flush()).toThrow('boom');
    expect(() => coalescer.flush()).not.toThrow();
    expect(emitted).toEqual(['STUCK']);

    await runH('p1-7', h => {
      let fired = false;
      const off = subscribePiUiEvents(e => {
        if (!fired && e.sessionId === h.sessionId && deltaOf(e) === 'ONCE') {
          fired = true;
          void h.handlers.get(CoworkStreamIpc.StreamResync)?.({}, h.sessionId, 'r-re');
        }
      });
      try {
        open(h);
        emitD(h, 'text_delta', 0, 'ONCE', [txt('ONCE')]);
        flush(h);
      } finally {
        off();
      }
      const evs = h.sessionIpcEvents();
      expect(evs.filter(e => deltaOf(e) === 'ONCE')).toHaveLength(1);
      for (let i = 1; i < evs.length; i += 1) {
        expect(evs[i]!.sequence).toBeGreaterThan(evs[i - 1]!.sequence);
      }
    });
  });

  it('P1-8: delta-less thinking+text emits all reasoning chunks before thinking finalize', async () => {
    await runH('p1-8', h => {
      const blocks = [thk('Thinking text'), txt('Answer text')];
      open(h);
      h.emitPi({ type: 'message_update', message: { role: 'assistant', content: blocks } });
      h.tick(32);
      finish(h, blocks);
      const tId = h.thinkingMessageIds()[0]!;
      const evs = h.sessionIpcEvents();
      const finalIdx = evs.findIndex(e => isFinalBody(e, tId));
      const partIdx = evs
        .map((e, i) => (e.type === PiUiEventType.StreamPart && e.messageId === tId ? i : -1))
        .filter(i => i >= 0);
      expect(finalIdx).toBeGreaterThan(0);
      expect(partIdx.length).toBeGreaterThan(0);
      expect(Math.max(...partIdx)).toBeLessThan(finalIdx);
    });
  });

  it('P2-9: empty deltas leak no rows and rewrites (equal-length and to "") persist', async () => {
    await runH(
      'p2-9a',
      h => {
        open(h);
        emitD(h, 'thinking_delta', 0, '', [thk('')]);
        emitD(h, 'text_delta', 1, '', [thk(''), txt('')]);
        h.emitPi({
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [{ type: 'toolCall', id: 'tc-1', name: 'read', arguments: {} }],
            stopReason: 'toolUse',
          },
        });
        h.settle();
        expect(h.dbMessages().filter(m => m.type === 'assistant')).toHaveLength(0);
        expect(h.ipcEventsOfType(PiUiEventType.MessageUpdate)).toHaveLength(0);
      },
      true,
    );

    await runH(
      'p2-9bc',
      h => {
        const b = new PiTurnBuilder(mulberry32(0x29bc));
        for (const e of [b.agentStart(), b.turnStart(), b.messageStart(), b.beginTextPart(0)]) {
          h.emitPi(e);
        }
        h.emitPi(b.rewriteText('hello'));
        flush(h, 5_000);
        const id = h.answerMessageIds()[0]!;
        for (const next of ['world', '']) {
          h.emitPi(b.rewriteText(next));
          flush(h);
          expect(h.live.getSnapshot(id)).toBe(next);
          expect(h.dbMessages().find(m => m.id === id)?.content).toBe(next);
        }
      },
      true,
    );
  });

  it('P2-10: StreamResync ignores unknown sessions and returns false on delivery failure', async () => {
    await runH('p2-10', async h => {
      const resync = h.handlers.get(CoworkStreamIpc.StreamResync);
      const snaps = h.handlers.get(CoworkStreamIpc.RuntimeSnapshots);
      const ghost = 'ghost-session-xyz';
      expect(await resync?.({}, ghost, 'r-ghost')).toBe(false);
      expect(
        ((await snaps?.({})) as Array<{ sessionId: string }>).some(s => s.sessionId === ghost),
      ).toBe(false);
      h.runtime.emit('started', ghost);
      expect(h.ipcEvents.find(e => e.sessionId === ghost)?.sequence).toBe(1);

      const wc = h.fakeWindow.webContents;
      const origDestroyed = wc.isDestroyed;
      const origSend = wc.send;
      try {
        wc.isDestroyed = () => true;
        expect(await resync?.({}, ghost, 'r-dead')).toBe(false);
        wc.isDestroyed = origDestroyed;
        wc.send = () => {
          throw new Error('gone');
        };
        expect(await resync?.({}, ghost, 'r-throw')).toBe(false);
      } finally {
        wc.isDestroyed = origDestroyed;
        wc.send = origSend;
      }
    });
  });
});
