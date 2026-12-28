import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  LlamaCppMemoryPolicy,
  LlamaCppModelResidencyMode,
  LlamaCppModelStatus,
  LlamaCppRuntimeBackend,
  type LlamaCppInstallModelInput,
  type LlamaCppInstallProgress,
  type LlamaCppModelInstallSnapshot,
} from '../../../shared/llamacpp';
import {
  LlamaCppModelResidencyManager,
  LlamaCppModelResidencyState,
} from '../../libs/llamacppModelResidencyManager';
import * as nvidiaSmi from '../../libs/nvidiaSmi';
import { t } from '../../i18n';
import * as systemMemory from '../../libs/systemMemory';
import { registerLlamaCppModelHandlers, type LlamaCppModelHandlerContext } from './modelHandlers';

vi.mock('../../workbenchTask/artifactWorkerPool', () => ({
  readGgufPlacementAsync: vi.fn().mockResolvedValue({}),
}));

type HandlerFn = (...args: unknown[]) => unknown;

function createHarness(overrides?: {
  installModel?: (
    input: LlamaCppInstallModelInput,
    onProgress?: (progress: LlamaCppInstallProgress) => void,
    options?: { signal?: AbortSignal },
  ) => Promise<unknown>;
  refreshPolicy?: (modelName: string) => void;
  listLocalModels?: ReturnType<typeof vi.fn>;
  getRuntimeCapabilities?: ReturnType<typeof vi.fn>;
  listRunningModels?: ReturnType<typeof vi.fn>;
  ensureModel?: ReturnType<typeof vi.fn>;
  stopModel?: ReturnType<typeof vi.fn>;
  readRunningModels?: ReturnType<typeof vi.fn>;
  getModelSlots?: ReturnType<typeof vi.fn>;
  residency?: LlamaCppModelResidencyManager;
  serviceConfig?: Record<string, unknown>;
}) {
  const handlers = new Map<string, HandlerFn>();
  const storeData = new Map<string, unknown>();
  if (overrides?.serviceConfig) {
    storeData.set('llamacpp_service_config', overrides.serviceConfig);
  }
  const sendProgress = vi.fn();
  const refreshRunningModelBindings = vi
    .fn()
    .mockResolvedValue({ changed: false, hasRunningModels: false });
  const refreshPolicy = overrides?.refreshPolicy ?? vi.fn();
  const stopModel = overrides?.stopModel ?? vi.fn().mockResolvedValue(undefined);
  const ensureModel = overrides?.ensureModel ?? vi.fn().mockResolvedValue({ runningModels: [] });
  const listRunningModels = overrides?.listRunningModels ?? vi.fn().mockResolvedValue([]);
  const readRunningModels = overrides?.readRunningModels ?? vi.fn().mockResolvedValue([]);

  const ctx = {
    manager: {
      listLocalModels: overrides?.listLocalModels ?? vi.fn().mockResolvedValue([]),
      getRuntimeCapabilities:
        overrides?.getRuntimeCapabilities ??
        vi.fn().mockResolvedValue({
          success: true,
          deviceProbeSucceeded: true,
          gpuDeviceCount: 1,
          devices: [{ id: 'CUDA0', backend: 'cuda', description: 'RTX 4090M' }],
          backendKinds: ['cuda'],
        }),
      installModel: overrides?.installModel ?? vi.fn().mockResolvedValue({ name: 'demo' }),
    },
    router: {
      listRunningModels,
      ensureModel,
      stopModel,
      getModelSlots:
        overrides?.getModelSlots ??
        vi.fn().mockResolvedValue({ busy: false, processingSlots: 0, totalSlots: 2 }),
    },
    residency: overrides?.residency ?? {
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
    readRunningModels,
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

  return {
    invoke,
    sendProgress,
    refreshPolicy,
    refreshRunningModelBindings,
    storeData,
    stopModel,
    ensureModel,
  };
}

describe('registerLlamaCppModelHandlers', () => {
  test('does not start the router or blame the GPU when deployment failed', async () => {
    const listRunningModels = vi.fn();
    const { invoke, ensureModel } = createHarness({
      listLocalModels: vi.fn().mockResolvedValue([{ name: 'target', path: '/models/target.gguf' }]),
      getRuntimeCapabilities: vi
        .fn()
        .mockRejectedValue(new Error('EPERM: rename staging directory')),
      listRunningModels,
    });
    await expect(invoke('loadModel', { model: 'target' })).rejects.toThrow(
      t('llamacppLoadModelRuntimeUnavailable'),
    );
    expect(listRunningModels).not.toHaveBeenCalled();
    expect(ensureModel).not.toHaveBeenCalled();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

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
      mmprojSizeBytes: 500_000_000,
    });

    const initial = await invoke<LlamaCppModelInstallSnapshot>('getModelInstallSnapshot');
    expect(initial).toMatchObject({
      active: true,
      repoId: 'Qwen/Qwen3-8B-GGUF',
      modelName: 'Qwen/Qwen3-8B-GGUF',
      displayName: 'Qwen/Qwen3-8B-GGUF',
      filePath: 'qwen3-8b-Q4_K_M.gguf',
      quantization: 'Q4_K_M',
      sizeBytes: 5_500_000_000,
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

  test('validate-before-evict preserves running models when target model file is missing', async () => {
    const getModelSlots = vi
      .fn()
      .mockResolvedValue({ busy: false, processingSlots: 0, totalSlots: 2 });
    const { invoke, stopModel } = createHarness({
      serviceConfig: { modelsMax: '1' },
      listLocalModels: vi
        .fn()
        .mockResolvedValue([{ name: 'healthy-model', path: '/models/h.gguf' }]),
      listRunningModels: vi
        .fn()
        .mockResolvedValue([{ name: 'healthy-model', status: LlamaCppModelStatus.Loaded }]),
      getModelSlots,
    });

    await expect(invoke('loadModel', { model: 'missing-model' })).rejects.toThrow();
    expect(stopModel).not.toHaveBeenCalled();
    expect(getModelSlots).not.toHaveBeenCalled();
  });

  test('validate-before-evict preserves running models when GPU placement fails precheck', async () => {
    const getModelSlots = vi
      .fn()
      .mockResolvedValue({ busy: false, processingSlots: 0, totalSlots: 2 });
    const { invoke, stopModel } = createHarness({
      serviceConfig: { modelsMax: '1', runtimeBackend: LlamaCppRuntimeBackend.Cpu },
      listLocalModels: vi
        .fn()
        .mockResolvedValue([{ name: 'target-model', path: '/models/t.gguf' }]),
      listRunningModels: vi
        .fn()
        .mockResolvedValue([{ name: 'healthy-model', status: LlamaCppModelStatus.Loaded }]),
      getModelSlots,
    });

    await expect(invoke('loadModel', { model: 'target-model' })).rejects.toThrow();
    expect(stopModel).not.toHaveBeenCalled();
    expect(getModelSlots).not.toHaveBeenCalled();
  });

  test('protects a model with an active Pi Agent residency lease from modelsMax eviction', async () => {
    const residency = new LlamaCppModelResidencyManager({
      unload: async () => undefined,
      getPolicy: () => ({ mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 5 }),
    });
    residency.markReady('agent-model');
    const releaseAgent = residency.retainModel('agent-model');
    const getModelSlots = vi
      .fn()
      .mockResolvedValue({ busy: false, processingSlots: 0, totalSlots: 2 });

    const { invoke, stopModel } = createHarness({
      serviceConfig: { modelsMax: '1' },
      listLocalModels: vi
        .fn()
        .mockResolvedValue([{ name: 'target-model', path: '/models/t.gguf' }]),
      listRunningModels: vi
        .fn()
        .mockResolvedValue([{ name: 'agent-model', status: LlamaCppModelStatus.Loaded }]),
      getModelSlots,
      residency,
    });

    try {
      await expect(
        invoke('loadModel', { model: 'target-model', options: { device: 'CUDA0' } }),
      ).rejects.toThrow();
      expect(stopModel).not.toHaveBeenCalled();
      expect(getModelSlots).not.toHaveBeenCalled();
    } finally {
      releaseAgent();
      residency.dispose();
    }
  });

  test('loadModel genuinely reloads after single-worker crash despite stale Ready residency', async () => {
    let liveRunning = [{ name: 'qwen-local', status: LlamaCppModelStatus.Loaded }];
    const readRunningModels = vi.fn(async () => liveRunning);
    const residency = new LlamaCppModelResidencyManager({
      unload: async () => undefined,
      getPolicy: () => ({ mode: LlamaCppModelResidencyMode.Forever }),
      isModelActuallyLoaded: async name => liveRunning.some(m => m.name === name),
    });
    residency.markReady('qwen-local');
    expect(residency.getSnapshot('qwen-local')?.state).toBe(LlamaCppModelResidencyState.Ready);

    // Simulate single worker crashing while residency still holds Ready.
    liveRunning = [];
    const ensureModel = vi.fn(async () => {
      liveRunning = [{ name: 'qwen-local', status: LlamaCppModelStatus.Loaded }];
      return { runningModels: liveRunning };
    });
    const { invoke } = createHarness({
      listLocalModels: vi.fn().mockResolvedValue([{ name: 'qwen-local', path: '/models/q.gguf' }]),
      listRunningModels: vi.fn(async () => liveRunning),
      readRunningModels,
      ensureModel,
      residency,
    });

    try {
      const result = await invoke<{ success: boolean; runningModels: Array<{ name: string }> }>(
        'loadModel',
        { model: 'qwen-local', options: { device: 'CUDA0' } },
      );
      expect(ensureModel).toHaveBeenCalledTimes(1);
      expect(result.runningModels.map(m => m.name)).toEqual(['qwen-local']);
    } finally {
      residency.dispose();
    }
  });

  test('Manual memory policy evicts idle model when freeing VRAM satisfies the budget', async () => {
    let running = [{ name: 'idle-model', status: LlamaCppModelStatus.Loaded }];
    const getModelSlots = vi
      .fn()
      .mockResolvedValue({ busy: false, processingSlots: 0, totalSlots: 2 });
    const stopModel = vi.fn(async () => {
      running = [];
    });
    const ensureModel = vi.fn(async () => {
      running = [{ name: 'target-model', status: LlamaCppModelStatus.Loaded }];
      return { runningModels: running };
    });
    vi.spyOn(nvidiaSmi, 'getNvidiaSmiSnapshot').mockImplementation(async () => ({
      source: 'nvidia-smi',
      available: true,
      checkedAt: new Date(0).toISOString(),
      gpus: [
        {
          index: 0,
          name: 'RTX 4090M',
          memoryTotalMiB: 24_576,
          // Before eviction: 4 GiB free (too low); after eviction: 24 GiB free.
          memoryFreeMiB: running.length > 0 ? 4_096 : 24_576,
        },
      ],
    }));
    vi.spyOn(systemMemory, 'getSystemMemorySnapshot').mockReturnValue({
      source: 'system',
      available: true,
      checkedAt: new Date(0).toISOString(),
      totalMemoryMiB: 32_768,
      freeMemoryMiB: 16_384,
    });

    const { invoke } = createHarness({
      serviceConfig: {
        modelsMax: '1',
        memoryPolicy: LlamaCppMemoryPolicy.Manual,
        memoryBudgetPercent: 25, // 8 GiB RAM budget + 4 GiB free VRAM = 12 GiB < 18 GiB model
      },
      listLocalModels: vi.fn().mockResolvedValue([
        {
          name: 'target-model',
          path: '/models/target.gguf',
          size: 16 * 1024 * 1024 * 1024,
        },
      ]),
      listRunningModels: vi.fn(async () => running),
      stopModel,
      ensureModel,
      getModelSlots,
    });

    const result = await invoke<{ success: boolean; runningModels: Array<{ name: string }> }>(
      'loadModel',
      { model: 'target-model' },
    );
    expect(stopModel).toHaveBeenCalledWith('idle-model');
    expect(ensureModel).toHaveBeenCalledTimes(1);
    expect(result.runningModels.map(m => m.name)).toEqual(['target-model']);
  });

  test('Manual memory policy rejects oversized model before evicting healthy idle model', async () => {
    const getModelSlots = vi
      .fn()
      .mockResolvedValue({ busy: false, processingSlots: 0, totalSlots: 2 });
    const stopModel = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(nvidiaSmi, 'getNvidiaSmiSnapshot').mockResolvedValue({
      source: 'nvidia-smi',
      available: true,
      checkedAt: new Date(0).toISOString(),
      gpus: [{ index: 0, name: 'RTX 4090M', memoryTotalMiB: 16_384, memoryFreeMiB: 2_048 }],
    });
    vi.spyOn(systemMemory, 'getSystemMemorySnapshot').mockReturnValue({
      source: 'system',
      available: true,
      checkedAt: new Date(0).toISOString(),
      totalMemoryMiB: 32_768,
      freeMemoryMiB: 16_384,
    });

    const { invoke } = createHarness({
      serviceConfig: {
        modelsMax: '1',
        memoryPolicy: LlamaCppMemoryPolicy.Manual,
        memoryBudgetPercent: 25, // 8 GiB RAM budget + 16 GiB total VRAM = 24 GiB < 60 GiB model
      },
      listLocalModels: vi.fn().mockResolvedValue([
        {
          name: 'huge-model',
          path: '/models/huge.gguf',
          size: 60 * 1024 * 1024 * 1024,
        },
      ]),
      listRunningModels: vi
        .fn()
        .mockResolvedValue([{ name: 'idle-model', status: LlamaCppModelStatus.Loaded }]),
      stopModel,
      getModelSlots,
    });

    await expect(invoke('loadModel', { model: 'huge-model' })).rejects.toThrow();
    expect(stopModel).not.toHaveBeenCalled();
    expect(getModelSlots).not.toHaveBeenCalled();
  });
});
