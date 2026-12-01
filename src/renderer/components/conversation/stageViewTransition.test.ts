// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest';

import { runStageViewTransition } from './stageViewTransition';

type MutableViewTransitionDoc = Omit<Document, 'startViewTransition'> & {
  startViewTransition?: unknown;
};

describe('runStageViewTransition', () => {
  const doc = document as unknown as MutableViewTransitionDoc;
  const originalStartViewTransition = doc.startViewTransition;
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    doc.startViewTransition = originalStartViewTransition;
    window.matchMedia = originalMatchMedia;
    vi.restoreAllMocks();
  });

  test('falls back to synchronous DOM update and focus when startViewTransition is unavailable', () => {
    doc.startViewTransition = undefined;
    const updateDom = vi.fn();
    const focus = vi.fn();

    runStageViewTransition(updateDom, {
      focusTarget: () => ({ focus }) as unknown as HTMLElement,
    });

    expect(updateDom).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  test('skips view transition when prefers-reduced-motion is enabled', () => {
    const startViewTransition = vi.fn();
    doc.startViewTransition = startViewTransition;
    window.matchMedia = vi
      .fn()
      .mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;

    const updateDom = vi.fn();
    runStageViewTransition(updateDom);

    expect(startViewTransition).not.toHaveBeenCalled();
    expect(updateDom).toHaveBeenCalledTimes(1);
  });

  test('uses document.startViewTransition and routes focus when finished', async () => {
    let resolveFinished!: () => void;
    const finished = new Promise<void>(resolve => {
      resolveFinished = resolve;
    });
    const startViewTransition = vi.fn((callback: () => void) => {
      callback();
      return {
        ready: Promise.resolve(),
        finished,
      };
    });
    doc.startViewTransition = startViewTransition;
    window.matchMedia = vi
      .fn()
      .mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;

    const updateDom = vi.fn();
    const focus = vi.fn();

    runStageViewTransition(updateDom, {
      focusTarget: () => ({ focus }) as unknown as HTMLElement,
    });

    expect(startViewTransition).toHaveBeenCalledTimes(1);
    expect(updateDom).toHaveBeenCalledTimes(1);
    expect(focus).not.toHaveBeenCalled();

    resolveFinished();
    await finished;
    await Promise.resolve();

    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  test('resolves returned promise only after an async startViewTransition update callback runs', async () => {
    let runCallback!: () => void;
    const startViewTransition = vi.fn((callback: () => void) => {
      runCallback = callback;
      return {
        ready: Promise.resolve(),
        finished: new Promise<void>(() => {}),
      };
    });
    doc.startViewTransition = startViewTransition;
    window.matchMedia = vi
      .fn()
      .mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;

    const events: string[] = [];
    const done = runStageViewTransition(() => {
      events.push('dom-updated');
    }).then(() => {
      events.push('resolved');
    });

    await Promise.resolve();
    expect(events).toEqual([]);

    runCallback();
    await done;
    expect(events).toEqual(['dom-updated', 'resolved']);
  });
});
