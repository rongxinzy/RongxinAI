import { afterEach, expect, test, vi } from 'vitest';

import { LlamaCppModelResidencyMode } from '../../shared/llamacpp';
import {
  LlamaCppModelResidencyManager,
  LlamaCppModelResidencyState,
} from './llamacppModelResidencyManager';

afterEach(() => {
  vi.useRealTimers();
});

test('unloads a ready model after its configured idle duration', async () => {
  vi.useFakeTimers();
  const unload = vi.fn(async () => undefined);
  const manager = new LlamaCppModelResidencyManager({
    unload,
    getPolicy: () => ({ mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 5 }),
  });

  manager.markReady('qwen-local');
  await vi.advanceTimersByTimeAsync(5 * 60_000);

  expect(unload).toHaveBeenCalledWith('qwen-local');
  expect(manager.getSnapshot('qwen-local')?.state).toBe(LlamaCppModelResidencyState.Unloaded);
  manager.dispose();
});

test('does not unload while a model request lease is active', async () => {
  vi.useFakeTimers();
  const unload = vi.fn(async () => undefined);
  const manager = new LlamaCppModelResidencyManager({
    unload,
    getPolicy: () => ({ mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 5 }),
  });

  const release = await manager.acquire('qwen-local', async () => undefined);
  await vi.advanceTimersByTimeAsync(10 * 60_000);

  expect(unload).not.toHaveBeenCalled();
  release();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(unload).toHaveBeenCalledWith('qwen-local');
  manager.dispose();
});

test('shares one loading operation between concurrent requests', async () => {
  let resolveLoad: (() => void) | undefined;
  const loading = new Promise<void>(resolve => {
    resolveLoad = resolve;
  });
  const load = vi.fn(async () => await loading);
  const manager = new LlamaCppModelResidencyManager({
    unload: async () => undefined,
    getPolicy: () => ({ mode: LlamaCppModelResidencyMode.Forever }),
  });

  const first = manager.acquire('qwen-local', load);
  const second = manager.acquire('qwen-local', load);
  resolveLoad?.();
  const [releaseFirst, releaseSecond] = await Promise.all([first, second]);

  expect(load).toHaveBeenCalledTimes(1);
  expect(manager.getSnapshot('qwen-local')?.activeRequests).toBe(2);
  releaseFirst();
  releaseSecond();
  manager.dispose();
});

test('blocks new requests for a model while its file is being deleted', async () => {
  const deleting = Promise.withResolvers<void>();
  const load = vi.fn(async () => undefined);
  const manager = new LlamaCppModelResidencyManager({
    unload: async () => undefined,
    getPolicy: () => undefined,
  });

  const deletion = manager.withModelUnavailable('target', () => deleting.promise);
  try {
    await expect(manager.acquire('target', load)).rejects.toThrow('being deleted');
    expect(load).not.toHaveBeenCalled();
    const release = await manager.acquire('other', load);
    release();
  } finally {
    deleting.resolve();
    await deletion;
    manager.dispose();
  }
});

test('reset broadcasts unloaded and fences pending work from the previous service', async () => {
  vi.useFakeTimers();
  const oldLoad = Promise.withResolvers<void>();
  const oldUnload = Promise.withResolvers<void>();
  const unload = vi.fn(() => oldUnload.promise);
  const onStateChanged = vi.fn();
  const manager = new LlamaCppModelResidencyManager({
    unload,
    onStateChanged,
    getPolicy: () => ({ mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 1 }),
  });

  const oldRelease = await manager.acquire('leased', async () => undefined);
  const loading = manager.ensureReady('loading', () => oldLoad.promise);
  const waitingForLease = manager.acquire('loading', async () => undefined);
  manager.markReady('expiring');
  manager.markReady('also-expiring');
  manager.markUnloaded('already-unloaded');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(unload).toHaveBeenCalledExactlyOnceWith('expiring');

  onStateChanged.mockClear();
  manager.reset();

  expect(onStateChanged.mock.calls.map(([snapshot]) => snapshot.modelName)).toEqual([
    'leased',
    'loading',
    'expiring',
    'also-expiring',
  ]);
  for (const [snapshot] of onStateChanged.mock.calls) {
    expect(snapshot).toMatchObject({
      state: LlamaCppModelResidencyState.Unloaded,
      activeRequests: 0,
    });
    expect(snapshot.expiresAt).toBeUndefined();
    expect(manager.getSnapshot(snapshot.modelName)).toBeUndefined();
  }
  expect(vi.getTimerCount()).toBe(0);

  const release = await manager.acquire('leased', async () => undefined);
  manager.markReady('expiring');
  onStateChanged.mockClear();
  oldRelease();
  const staleLoad = expect(loading).rejects.toMatchObject({ name: 'AbortError' });
  const staleAcquire = expect(waitingForLease).rejects.toMatchObject({ name: 'AbortError' });
  oldLoad.resolve();
  oldUnload.resolve();
  await Promise.all([staleLoad, staleAcquire]);

  expect(manager.getSnapshot('loading')).toBeUndefined();
  expect(manager.getSnapshot('leased')?.activeRequests).toBe(1);
  expect(manager.getSnapshot('expiring')?.state).toBe(LlamaCppModelResidencyState.Ready);
  expect(onStateChanged).not.toHaveBeenCalled();
  expect(unload).toHaveBeenCalledExactlyOnceWith('expiring');
  release();
  manager.dispose();
});

test('retainModel prevents idle expiry during long tool execution and resumes countdown after release', async () => {
  vi.useFakeTimers();
  const unload = vi.fn(async () => undefined);
  const manager = new LlamaCppModelResidencyManager({
    unload,
    getPolicy: () => ({ mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 5 }),
  });

  manager.markReady('qwen-local');
  // Simulate an active Agent run retaining the model across a 10-minute tool call.
  const releaseRun = manager.retainModel('qwen-local');
  expect(manager.getSnapshot('qwen-local')).toMatchObject({
    state: LlamaCppModelResidencyState.InUse,
    activeRequests: 1,
  });
  expect(manager.getSnapshot('qwen-local')?.expiresAt).toBeUndefined();

  // Gateway HTTP call acquires and releases mid-run; run lease still holds InUse.
  const releaseHttp = await manager.acquire('qwen-local', async () => undefined);
  expect(manager.getSnapshot('qwen-local')?.activeRequests).toBe(2);
  releaseHttp();
  expect(manager.getSnapshot('qwen-local')).toMatchObject({
    state: LlamaCppModelResidencyState.InUse,
    activeRequests: 1,
  });
  expect(manager.getSnapshot('qwen-local')?.expiresAt).toBeUndefined();

  // Advance well past the 5m idle TTL while tool execution is running.
  await vi.advanceTimersByTimeAsync(12 * 60_000);
  expect(unload).not.toHaveBeenCalled();

  // Release is idempotent and resumes a fresh 5-minute countdown.
  releaseRun();
  releaseRun();
  expect(manager.getSnapshot('qwen-local')).toMatchObject({
    state: LlamaCppModelResidencyState.Ready,
    activeRequests: 0,
  });

  await vi.advanceTimersByTimeAsync(4 * 60_000);
  expect(unload).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(unload).toHaveBeenCalledExactlyOnceWith('qwen-local');
  manager.dispose();
});

test('retainModel cleanly returns a no-op for untracked or already unloaded models', () => {
  const manager = new LlamaCppModelResidencyManager({
    unload: async () => undefined,
    getPolicy: () => ({ mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 5 }),
  });

  const releaseUntracked = manager.retainModel('not-loaded');
  expect(() => releaseUntracked()).not.toThrow();
  expect(manager.getSnapshot('not-loaded')).toBeUndefined();

  manager.markUnloaded('unloaded-model');
  const releaseUnloaded = manager.retainModel('unloaded-model');
  expect(() => releaseUnloaded()).not.toThrow();
  expect(manager.getSnapshot('unloaded-model')?.state).toBe(LlamaCppModelResidencyState.Unloaded);

  // Manual unload while retained must not be reverted to Ready by a late release.
  manager.markReady('manual-unload');
  const releaseManual = manager.retainModel('manual-unload');
  manager.markUnloaded('manual-unload');
  expect(() => releaseManual()).not.toThrow();
  expect(manager.getSnapshot('manual-unload')?.state).toBe(LlamaCppModelResidencyState.Unloaded);
  manager.dispose();
});

test('refreshPolicy immediately cancels a 5m timer when switched to Forever and reschedules when switched back', async () => {
  vi.useFakeTimers();
  let policy: {
    mode: typeof LlamaCppModelResidencyMode.Timed | typeof LlamaCppModelResidencyMode.Forever;
    idleMinutes?: number;
  } = { mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 5 };
  const unload = vi.fn(async () => undefined);
  const manager = new LlamaCppModelResidencyManager({
    unload,
    getPolicy: () => policy,
  });

  manager.markReady('qwen-local');
  expect(manager.getSnapshot('qwen-local')?.expiresAt).toBeDefined();
  expect(vi.getTimerCount()).toBe(1);

  policy = { mode: LlamaCppModelResidencyMode.Forever };
  manager.refreshPolicy('qwen-local');
  expect(manager.getSnapshot('qwen-local')?.expiresAt).toBeUndefined();
  expect(manager.getSnapshot('qwen-local')?.policy.mode).toBe(LlamaCppModelResidencyMode.Forever);
  expect(vi.getTimerCount()).toBe(0);

  await vi.advanceTimersByTimeAsync(30 * 60_000);
  expect(unload).not.toHaveBeenCalled();

  // Switching back from Forever to 2m schedules a fresh timer.
  policy = { mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 2 };
  manager.refreshPolicy('qwen-local');
  expect(vi.getTimerCount()).toBe(1);

  await vi.advanceTimersByTimeAsync(2 * 60_000);
  expect(unload).toHaveBeenCalledExactlyOnceWith('qwen-local');
  manager.dispose();
});

test('handleExpiry re-checks getPolicy so a stale timer never evicts a model switched to Forever or a longer TTL', async () => {
  vi.useFakeTimers();
  let foreverPolicy: {
    mode: typeof LlamaCppModelResidencyMode.Timed | typeof LlamaCppModelResidencyMode.Forever;
    idleMinutes?: number;
  } = { mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 5 };
  const unload = vi.fn(async () => undefined);
  const manager = new LlamaCppModelResidencyManager({
    unload,
    getPolicy: modelName => (modelName === 'switched-forever' ? foreverPolicy : extendedPolicy),
  });
  let extendedPolicy = { mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 5 };

  manager.markReady('switched-forever');
  manager.markReady('extended-ttl');

  // Change policies WITHOUT calling refreshPolicy to test stale-timer safety net.
  foreverPolicy = { mode: LlamaCppModelResidencyMode.Forever };
  extendedPolicy = { mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 15 };

  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(unload).not.toHaveBeenCalled();
  expect(manager.getSnapshot('switched-forever')?.state).toBe(LlamaCppModelResidencyState.Ready);
  expect(manager.getSnapshot('switched-forever')?.expiresAt).toBeUndefined();
  expect(manager.getSnapshot('extended-ttl')?.state).toBe(LlamaCppModelResidencyState.Ready);

  // Extended model still unloads after the remaining 10 minutes (15m total).
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(unload).toHaveBeenCalledExactlyOnceWith('extended-ttl');
  expect(manager.getSnapshot('switched-forever')?.state).toBe(LlamaCppModelResidencyState.Ready);
  manager.dispose();
});

test('ensureReady verifies live running state and reloads when a Ready worker crashed', async () => {
  let liveLoaded = true;
  const load = vi.fn(async () => {
    liveLoaded = true;
  });
  const manager = new LlamaCppModelResidencyManager({
    unload: async () => undefined,
    getPolicy: () => ({ mode: LlamaCppModelResidencyMode.Forever }),
    isModelActuallyLoaded: async () => liveLoaded,
  });

  await manager.ensureReady('qwen-local', load);
  expect(load).toHaveBeenCalledTimes(1);

  // Still live -> no reload.
  await manager.ensureReady('qwen-local', load);
  expect(load).toHaveBeenCalledTimes(1);

  // Worker crashed silently while residency still says Ready -> must genuinely reload.
  liveLoaded = false;
  await manager.ensureReady('qwen-local', load);
  expect(load).toHaveBeenCalledTimes(2);
  expect(manager.getSnapshot('qwen-local')?.state).toBe(LlamaCppModelResidencyState.Ready);
  manager.dispose();
});

test('acquire reloads when a retained InUse worker crashed between turns', async () => {
  let liveLoaded = true;
  const load = vi.fn(async () => {
    liveLoaded = true;
  });
  const manager = new LlamaCppModelResidencyManager({
    unload: async () => undefined,
    getPolicy: () => ({ mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 5 }),
    isModelActuallyLoaded: async () => liveLoaded,
  });

  manager.markReady('qwen-local');
  const releaseAgent = manager.retainModel('qwen-local');
  expect(manager.getSnapshot('qwen-local')?.state).toBe(LlamaCppModelResidencyState.InUse);

  // Worker died during tool execution; next gateway turn must reload and keep InUse.
  liveLoaded = false;
  const releaseRequest = await manager.acquire('qwen-local', load);
  expect(load).toHaveBeenCalledTimes(1);
  expect(manager.getSnapshot('qwen-local')).toMatchObject({
    state: LlamaCppModelResidencyState.InUse,
    activeRequests: 2,
  });
  releaseRequest();
  releaseAgent();
  manager.dispose();
});

test('acquire aborts shared load only when all waiters disconnect', async () => {
  const gate = Promise.withResolvers<void>();
  let loadSignal: AbortSignal | undefined;
  const load = vi.fn(async (signal: AbortSignal) => {
    loadSignal = signal;
    await gate.promise;
  });
  const manager = new LlamaCppModelResidencyManager({
    unload: async () => undefined,
    getPolicy: () => ({ mode: LlamaCppModelResidencyMode.Forever }),
  });

  const firstAbort = new AbortController();
  const secondAbort = new AbortController();
  const first = manager.acquire('shared-model', load, { signal: firstAbort.signal });
  const second = manager.acquire('shared-model', load, { signal: secondAbort.signal });

  firstAbort.abort();
  await expect(first).rejects.toThrow();
  expect(loadSignal?.aborted).toBe(false);

  gate.resolve();
  const releaseSecond = await second;
  expect(manager.getSnapshot('shared-model')).toMatchObject({
    state: LlamaCppModelResidencyState.InUse,
    activeRequests: 1,
  });
  releaseSecond();
  manager.dispose();
});
