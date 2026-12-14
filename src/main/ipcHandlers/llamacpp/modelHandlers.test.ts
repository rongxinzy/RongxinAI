import { describe, expect, test, vi } from 'vitest';

import {
  LlamaCppModelResidencyMode,
  type LlamaCppInstallModelInput,
  type LlamaCppInstallProgress,
  type LlamaCppModelInstallSnapshot,
} from '../../../shared/llamacpp';
import { registerLlamaCppModelHandlers, type LlamaCppModelHandlerContext } from './modelHandlers';

type HandlerFn = (...args: unknown[]) => unknown;

function createHarness(overrides?: {
  installModel?: (
    input: LlamaCppInstallModelInput,
    onProgress?: (progress: LlamaCppInstallProgress) => void,
    options?: { signal?: AbortSignal },
  ) => Promise<unknown>;
  refreshPolicy?: (modelName: string) => void;
}) {
  const handlers = new Map<string, HandlerFn>();
  const storeData = new Map<string, unknown>();
  const sendProgress = vi.fn();
  const refreshRunningModelBindings = vi
    .fn()
    .mockResolvedValue({ changed: false, hasRunningModels: false });
  const refreshPolicy = overrides?.refreshPolicy ?? vi.fn();

  const ctx = {
    manager: {
      listLocalModels: vi.fn().mockResolvedValue([]),
      installModel: overrides?.installModel ?? vi.fn().mockResolvedValue({ name: 'demo' }),
    },
    daemon: {
      listRunningModels: vi.fn().mockResolvedValue([]),
      stopModel: vi.fn().mockResolvedValue(undefined),
    },
    routerOrchestrator: null,
    residency: {
      refreshPolicy,
      withModelUnavailable: vi.fn(async (_name: string, fn: () => Promise<unknown>) => fn()),
      markUnloaded: vi.fn(),
      ensureReady: vi.fn(async (_name: string, fn: () => Promise<unknown>) => fn()),
      getSnapshot: vi.fn(),
    },
    serviceTransitionLock: { isActive: () => false },
    localModelMetaByName: new Map(),
    lastUsedAtByModel: new Map(),
    getStore: () => ({
      get: (key: string) => storeData.get(key),
      set: (key: string, value: unknown) => {
        storeData.set(key, value);
      },
    }),
    runServiceTransition: async <T>(action: () => Promise<T>) => action(),
    readRunningModels: vi.fn().mockResolvedValue([]),
    updateRunningModelBindings: vi.fn().mockResolvedValue(true),
    refreshRunningModelBindings,
    sendProgress,
    sendModelLaunchLog: vi.fn(),
    registerImpl: (method: string, fn: (...args: never[]) => unknown) => {
      handlers.set(method, fn as HandlerFn);
    },
  } as unknown as LlamaCppModelHandlerContext;

  registerLlamaCppModelHandlers(ctx);

  const invoke = <T>(method: string, ...args: unknown[]): Promise<T> =>
    Promise.resolve(handlers.get(method)!(undefined, ...args) as T);

  return { invoke, sendProgress, refreshPolicy, refreshRunningModelBindings, storeData };
}

describe('registerLlamaCppModelHandlers', () => {
  test('tracks model install snapshot from idle -> active -> progress -> done', async () => {
    let emitProgress: ((progress: LlamaCppInstallProgress) => void) | undefined;
    let finishInstall: (() => void) | undefined;

    const { invoke, sendProgress } = createHarness({
      installModel: (_input, onProgress) => {
        emitProgress = onProgress;
        return new Promise(resolve => {
          finishInstall = () => resolve({ name: 'Qwen/Qwen3-8B-GGUF' });
        });
      },
    });

    await expect(invoke<LlamaCppModelInstallSnapshot>('getModelInstallSnapshot')).resolves.toEqual({
      active: false,
    });

    const installPromise = invoke<{ success: boolean }>('installModel', {
      modelId: 'Qwen/Qwen3-8B-GGUF',
      displayName: 'Qwen/Qwen3-8B-GGUF',
      filePath: 'qwen3-8b-Q4_K_M.gguf',
      fileSizeBytes: 5_000_000_000,
    });

    const initial = await invoke<LlamaCppModelInstallSnapshot>('getModelInstallSnapshot');
    expect(initial).toMatchObject({
      active: true,
      repoId: 'Qwen/Qwen3-8B-GGUF',
      modelName: 'Qwen/Qwen3-8B-GGUF',
      displayName: 'Qwen/Qwen3-8B-GGUF',
      filePath: 'qwen3-8b-Q4_K_M.gguf',
      quantization: 'Q4_K_M',
      sizeBytes: 5_000_000_000,
      phase: 'starting',
    });

    emitProgress?.({
      phase: 'downloading-progress',
      modelId: 'Qwen/Qwen3-8B-GGUF',
      modelName: 'Qwen/Qwen3-8B-GGUF',
      percent: 42,
      completed: 2_100_000_000,
      total: 5_000_000_000,
      speed: 80_000_000,
    });

    const mid = await invoke<LlamaCppModelInstallSnapshot>('getModelInstallSnapshot');
    expect(mid).toMatchObject({
      active: true,
      phase: 'downloading-progress',
      progress: expect.objectContaining({ percent: 42, completed: 2_100_000_000 }),
    });
    expect(sendProgress).toHaveBeenCalledWith(expect.objectContaining({ percent: 42 }));

    emitProgress?.({
      phase: 'done',
      modelId: 'Qwen/Qwen3-8B-GGUF',
      modelName: 'Qwen/Qwen3-8B-GGUF',
      percent: 100,
      targetPath: '/models/Qwen/qwen3-8b-Q4_K_M.gguf',
    });
    finishInstall?.();
    await expect(installPromise).resolves.toEqual({ success: true });

    const done = await invoke<LlamaCppModelInstallSnapshot>('getModelInstallSnapshot');
    expect(done).toMatchObject({
      active: false,
      phase: 'done',
      repoId: 'Qwen/Qwen3-8B-GGUF',
      progress: expect.objectContaining({ phase: 'done', percent: 100 }),
    });
  });

  test('records cancelled snapshot when cancelInstall aborts an active download', async () => {
    const { invoke, sendProgress } = createHarness({
      installModel: (_input, _onProgress, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true },
          );
        }),
    });

    const installPromise = invoke<{ success: boolean; cancelled?: boolean }>('installModel', {
      modelId: 'org/cancel-model',
      filePath: 'cancel-Q5_K_M.gguf',
    });

    const cancelResult = await invoke<{ success: true; cancelled: boolean }>(
      'cancelInstall',
      'org/cancel-model',
    );
    expect(cancelResult).toEqual({ success: true, cancelled: true });
    await expect(installPromise).resolves.toEqual({ success: false, cancelled: true });

    const snapshot = await invoke<LlamaCppModelInstallSnapshot>('getModelInstallSnapshot');
    expect(snapshot).toMatchObject({
      active: false,
      repoId: 'org/cancel-model',
      phase: 'cancelled',
      quantization: 'Q5_K_M',
    });
    expect(sendProgress).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: 'org/cancel-model', phase: 'cancelled' }),
    );
  });

  test('records failed snapshot and error when installModel throws', async () => {
    const { invoke } = createHarness({
      installModel: vi.fn().mockRejectedValue(new Error('checksum mismatch')),
    });

    await expect(
      invoke('installModel', {
        modelId: 'org/bad-model',
        filePath: 'bad-Q4_K_M.gguf',
      }),
    ).rejects.toThrow('checksum mismatch');

    const snapshot = await invoke<LlamaCppModelInstallSnapshot>('getModelInstallSnapshot');
    expect(snapshot).toMatchObject({
      active: false,
      repoId: 'org/bad-model',
      phase: 'failed',
      error: 'checksum mismatch',
    });
  });

  test('invokes residency.refreshPolicy after setModelPreference persists keep-alive change', async () => {
    const refreshPolicy = vi.fn();
    const { invoke, refreshRunningModelBindings } = createHarness({ refreshPolicy });

    await invoke('setModelPreference', {
      modelName: 'qwen3-8b',
      preference: {
        residency: { mode: LlamaCppModelResidencyMode.Forever },
      },
    });

    expect(refreshPolicy).toHaveBeenCalledTimes(1);
    expect(refreshPolicy).toHaveBeenCalledWith('qwen3-8b');
    // Residency-only change does not need a binding rebuild, yet still hot-reschedules policy.
    expect(refreshRunningModelBindings).not.toHaveBeenCalled();
  });
});
