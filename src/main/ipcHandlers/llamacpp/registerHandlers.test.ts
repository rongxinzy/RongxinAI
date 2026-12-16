import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { llamacppContract } from '../../../shared/ipc/llamacppContract';
import {
  LlamaCppIpcChannel,
  LlamaCppModelResidencyMode,
  LlamaCppModelStatus,
} from '../../../shared/llamacpp';
import { t } from '../../i18n';
import type { LlamaCppManager } from '../../libs/llamacppManager';
import { LlamaCppModelResidencyState } from '../../libs/llamacppModelResidencyManager';
import {
  LlamaCppRouterOrchestrator,
  type LlamaCppRouterOrchestratorOptions,
} from '../../libs/llamacppRouterOrchestrator';
import { registerLlamaCppIpcHandlers } from './registerHandlers';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  windows: [] as Array<{
    isDestroyed: () => boolean;
    webContents: { send: ReturnType<typeof vi.fn> };
  }>,
  capturedRouterOptions: null as LlamaCppRouterOrchestratorOptions | null,
  findLlamaCppExecutable: vi.fn<() => Promise<string | null>>(
    async () => '/usr/local/bin/llama-server',
  ),
  userDataPath: '',
}));

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userDataPath },
  BrowserWindow: { getAllWindows: () => mocks.windows },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler);
    }),
  },
}));

beforeEach(() => {
  mocks.userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-register-handlers-'));
});

afterEach(() => {
  if (mocks.userDataPath) {
    fs.rmSync(mocks.userDataPath, { recursive: true, force: true });
    mocks.userDataPath = '';
  }
});

vi.mock('../../workbenchTask/artifactWorkerPool', () => ({
  readGgufPlacementAsync: vi.fn().mockResolvedValue({}),
}));

vi.mock('../../libs/nvidiaSmi', () => ({
  getNvidiaSmiSnapshot: vi.fn(async () => ({
    source: 'nvidia-smi',
    available: true,
    checkedAt: '2026-12-16T00:00:00.000Z',
    gpus: [
      {
        index: 0,
        name: 'NVIDIA GeForce RTX 4090 Laptop GPU',
        memoryTotalMiB: 16_384,
        memoryFreeMiB: 15_000,
        memoryUsedMiB: 1_384,
      },
    ],
  })),
}));

vi.mock('../../libs/llamacppRuntimePaths', async importOriginal => {
  const actual = await importOriginal<typeof import('../../libs/llamacppRuntimePaths')>();
  return {
    ...actual,
    findLlamaCppExecutable: (...args: Parameters<typeof actual.findLlamaCppExecutable>) =>
      mocks.findLlamaCppExecutable(...(args as [])),
  };
});

vi.mock('../../libs/llamacppRouterOrchestrator', async importOriginal => {
  const actual = await importOriginal<typeof import('../../libs/llamacppRouterOrchestrator')>();
  class InstrumentedRouterOrchestrator extends actual.LlamaCppRouterOrchestrator {
    constructor(options: LlamaCppRouterOrchestratorOptions) {
      super(options);
      mocks.capturedRouterOptions = options;
    }
  }
  return { ...actual, LlamaCppRouterOrchestrator: InstrumentedRouterOrchestrator };
});

test('unexpected router exit resets residency, clears bindings, notifies renderer, and allows clean reload', async () => {
  const send = vi.fn();
  mocks.windows = [{ isDestroyed: () => false, webContents: { send } }];
  mocks.handlers.clear();
  mocks.capturedRouterOptions = null;

  let routerAlive = true;
  let runningModels = [{ name: 'qwen-local', status: LlamaCppModelStatus.Loaded }];
  const routerReconnect = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'reconnect')
    .mockImplementation(async () =>
      routerAlive
        ? {
            status: { status: 'running', managedByApp: true, checkedAt: new Date(0).toISOString() },
            runningModels,
            modelProcesses: [],
            gatewayBaseUrl: 'http://127.0.0.1:8080/v1',
          }
        : null,
    );
  const listRunning = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'listRunningModels')
    .mockImplementation(async () => runningModels);
  const ensureModel = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'ensureModel')
    .mockImplementation(async () => {
      routerAlive = true;
      runningModels = [{ name: 'qwen-local', status: LlamaCppModelStatus.Loaded }];
      return {
        status: { status: 'running', managedByApp: true, checkedAt: new Date(0).toISOString() },
        runningModels,
        modelProcesses: [],
        gatewayBaseUrl: 'http://127.0.0.1:8080/v1',
      };
    });

  const storeData = new Map<string, unknown>([['llamacpp_service_config', { port: '8080' }]]);
  const store = {
    get: (key: string) => storeData.get(key),
    set: (key: string, value: unknown) => storeData.set(key, value),
    delete: (key: string) => storeData.delete(key),
  };
  const manager = {
    on: vi.fn(),
    getModelsDir: () => '/tmp/models',
    listLocalModels: vi
      .fn()
      .mockResolvedValue([{ name: 'qwen-local', path: '/tmp/models/q.gguf' }]),
    getRuntimeCapabilities: vi.fn().mockResolvedValue({
      success: true,
      deviceProbeSucceeded: true,
      gpuDeviceCount: 1,
      devices: [{ id: 'CUDA0', backend: 'cuda', description: 'RTX 4090M' }],
      backendKinds: ['cuda'],
    }),
  } as unknown as LlamaCppManager;
  const onModelBindingsChanged = vi.fn();

  try {
    registerLlamaCppIpcHandlers(manager, {
      getStore: () => store as never,
      onModelBindingsChanged,
    });
    // Wait for initial binding refresh to mark qwen-local Ready in residency.
    await vi.waitFor(() =>
      expect(onModelBindingsChanged).toHaveBeenCalledWith('http://127.0.0.1:8080/v1', [
        expect.objectContaining({ id: 'qwen-local' }),
      ]),
    );
    onModelBindingsChanged.mockClear();
    send.mockClear();

    // Simulate unexpected router exit.
    routerAlive = false;
    runningModels = [];
    mocks.capturedRouterOptions?.onRouterExited?.();

    await vi.waitFor(() => expect(onModelBindingsChanged).toHaveBeenCalledWith(null, []));
    expect(send).toHaveBeenCalledWith(
      LlamaCppIpcChannel.ModelResidencyChanged,
      expect.objectContaining({
        modelName: 'qwen-local',
        state: LlamaCppModelResidencyState.Unloaded,
      }),
    );
    expect(send).toHaveBeenCalledWith(LlamaCppIpcChannel.ModelBindingsChanged, undefined);

    // Next loadModel IPC genuinely reloads instead of silently no-oping on stale Ready state.
    const loadModel = mocks.handlers.get(LlamaCppIpcChannel.LoadModel)!;
    const result = await loadModel({}, { model: 'qwen-local', options: { device: 'CUDA0' } });
    expect(ensureModel).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      success: true,
      runningModels: [expect.objectContaining({ name: 'qwen-local' })],
    });
  } finally {
    routerReconnect.mockRestore();
    listRunning.mockRestore();
    ensureModel.mockRestore();
  }
});

test('reconnect hydrates local GGUF thinking-toggle and mmproj metadata for already-running models', async () => {
  mocks.windows = [];
  mocks.handlers.clear();
  mocks.capturedRouterOptions = null;

  const runningModels = [
    {
      name: 'qwen3-vl-local',
      status: LlamaCppModelStatus.Loaded,
      runtime_context_length: 32_768,
    },
  ];
  const routerReconnect = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'reconnect')
    .mockResolvedValue({
      status: { status: 'running', managedByApp: true, checkedAt: new Date(0).toISOString() },
      runningModels,
      modelProcesses: [],
      gatewayBaseUrl: 'http://127.0.0.1:8080/v1',
    });

  const storeData = new Map<string, unknown>([['llamacpp_service_config', { port: '8080' }]]);
  const store = {
    get: (key: string) => storeData.get(key),
    set: (key: string, value: unknown) => storeData.set(key, value),
    delete: (key: string) => storeData.delete(key),
  };
  const listLocalModels = vi.fn().mockResolvedValue([
    {
      name: 'qwen3-vl-local',
      path: '/tmp/models/qwen3-vl.gguf',
      mmprojPath: '/tmp/models/mmproj-qwen3-vl.gguf',
      supportsThinkingToggle: true,
    },
  ]);
  const manager = {
    on: vi.fn(),
    getModelsDir: () => '/tmp/models',
    listLocalModels,
  } as unknown as LlamaCppManager;
  const onModelBindingsChanged = vi.fn();

  try {
    const runtime = registerLlamaCppIpcHandlers(manager, {
      getStore: () => store as never,
      onModelBindingsChanged,
    });
    await vi.waitFor(() =>
      expect(onModelBindingsChanged).toHaveBeenCalledWith('http://127.0.0.1:8080/v1', [
        expect.objectContaining({
          id: 'qwen3-vl-local',
          input: ['text', 'image'],
          reasoningLevels: ['none', 'low', 'medium', 'high'],
        }),
      ]),
    );
    const snapshot = await runtime.readModelBindings();
    expect(snapshot.models).toEqual([
      expect.objectContaining({
        id: 'qwen3-vl-local',
        input: ['text', 'image'],
        reasoningLevels: ['none', 'low', 'medium', 'high'],
      }),
    ]);
    // Metadata stays cached after initial reconnect hydration.
    expect(listLocalModels).toHaveBeenCalledTimes(1);
  } finally {
    routerReconnect.mockRestore();
  }
});

test('setModelsDir rejects with busy error while a Pi Agent residency lease is active', async () => {
  mocks.windows = [];
  mocks.handlers.clear();
  mocks.capturedRouterOptions = null;

  const runningModels = [{ name: 'qwen-local', status: LlamaCppModelStatus.Loaded }];
  const routerReconnect = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'reconnect')
    .mockResolvedValue({
      status: { status: 'running', managedByApp: true, checkedAt: new Date(0).toISOString() },
      runningModels,
      modelProcesses: [],
      gatewayBaseUrl: 'http://127.0.0.1:8080/v1',
    });
  const routerRestart = vi.spyOn(LlamaCppRouterOrchestrator.prototype, 'restart');

  const storeData = new Map<string, unknown>([
    ['llamacpp_service_config', { port: '8080', modelsDir: '/tmp/models-a' }],
  ]);
  const store = {
    get: (key: string) => storeData.get(key),
    set: (key: string, value: unknown) => storeData.set(key, value),
    delete: (key: string) => storeData.delete(key),
  };
  const manager = {
    on: vi.fn(),
    getModelsDir: () => '/tmp/models-a',
    listLocalModels: vi.fn().mockResolvedValue([]),
  } as unknown as LlamaCppManager;
  const onModelBindingsChanged = vi.fn();

  try {
    const runtime = registerLlamaCppIpcHandlers(manager, {
      getStore: () => store as never,
      onModelBindingsChanged,
    });
    await vi.waitFor(() =>
      expect(onModelBindingsChanged).toHaveBeenCalledWith('http://127.0.0.1:8080/v1', [
        expect.objectContaining({ id: 'qwen-local' }),
      ]),
    );

    const releaseLease = runtime.retainModel('qwen-local');
    try {
      const setModelsDir = mocks.handlers.get(LlamaCppIpcChannel.SetModelsDir)!;
      await expect(setModelsDir({}, '/tmp/models-b')).rejects.toThrow(
        t('llamacppModelsDirChangeBusy'),
      );
      expect(routerRestart).not.toHaveBeenCalled();
      expect(storeData.get('llamacpp_service_config')).toMatchObject({
        modelsDir: '/tmp/models-a',
      });
    } finally {
      releaseLease();
    }
  } finally {
    routerReconnect.mockRestore();
    routerRestart.mockRestore();
  }
});

function createStartupTestHarness(input: {
  serviceConfig?: Record<string, unknown>;
  preferences?: Record<string, unknown>;
  localModels?: Array<{ name: string; id?: string; path: string }>;
  initialRunningModels?: Array<{ name: string; status: LlamaCppModelStatus }>;
}) {
  mocks.windows = [];
  mocks.handlers.clear();
  mocks.capturedRouterOptions = null;
  mocks.findLlamaCppExecutable.mockReset();
  mocks.findLlamaCppExecutable.mockResolvedValue('/usr/local/bin/llama-server');

  const runningModels = [...(input.initialRunningModels ?? [])];
  const storeData = new Map<string, unknown>([
    ['llamacpp_service_config', input.serviceConfig ?? { port: '8080', modelsMax: '3' }],
    ['llamacpp_model_preferences', input.preferences ?? {}],
  ]);
  const store = {
    get: (key: string) => storeData.get(key),
    set: (key: string, value: unknown) => storeData.set(key, value),
    delete: (key: string) => storeData.delete(key),
  };
  const listLocalModels = vi.fn().mockResolvedValue(input.localModels ?? []);
  const manager = {
    on: vi.fn(),
    getModelsDir: () => '/tmp/models',
    listLocalModels,
    getRuntimeCapabilities: vi.fn().mockResolvedValue({
      success: true,
      deviceProbeSucceeded: true,
      gpuDeviceCount: 1,
      devices: [{ id: 'CUDA0', backend: 'cuda', description: 'RTX 4090M' }],
      backendKinds: ['cuda'],
    }),
  } as unknown as LlamaCppManager;
  const onModelBindingsChanged = vi.fn();

  return { store, storeData, manager, listLocalModels, runningModels, onModelBindingsChanged };
}

test('restorePinnedModelsOnStartup is a zero-overhead no-op when no model has Forever residency', async () => {
  const harness = createStartupTestHarness({
    preferences: {
      'model-timed': {
        residency: { mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 30 },
      },
    },
    localModels: [{ name: 'model-timed', path: '/tmp/models/timed.gguf' }],
  });
  const routerReconnect = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'reconnect')
    .mockResolvedValue(null);
  const listRunning = vi.spyOn(LlamaCppRouterOrchestrator.prototype, 'listRunningModels');
  const ensureModel = vi.spyOn(LlamaCppRouterOrchestrator.prototype, 'ensureModel');

  try {
    const runtime = registerLlamaCppIpcHandlers(harness.manager, {
      getStore: () => harness.store as never,
      onModelBindingsChanged: harness.onModelBindingsChanged,
    });
    await runtime.restorePinnedModelsOnStartup();

    expect(mocks.findLlamaCppExecutable).not.toHaveBeenCalled();
    expect(harness.listLocalModels).not.toHaveBeenCalled();
    expect(listRunning).not.toHaveBeenCalled();
    expect(ensureModel).not.toHaveBeenCalled();
  } finally {
    routerReconnect.mockRestore();
    listRunning.mockRestore();
    ensureModel.mockRestore();
  }
});

test('restorePinnedModelsOnStartup skips cleanly when no runtime executable is installed', async () => {
  const harness = createStartupTestHarness({
    preferences: {
      'model-a': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
    },
    localModels: [{ name: 'model-a', path: '/tmp/models/a.gguf' }],
  });
  mocks.findLlamaCppExecutable.mockResolvedValue(null);

  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const routerReconnect = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'reconnect')
    .mockResolvedValue(null);
  const ensureModel = vi.spyOn(LlamaCppRouterOrchestrator.prototype, 'ensureModel');

  try {
    const runtime = registerLlamaCppIpcHandlers(harness.manager, {
      getStore: () => harness.store as never,
      onModelBindingsChanged: harness.onModelBindingsChanged,
    });
    await runtime.restorePinnedModelsOnStartup();

    expect(mocks.findLlamaCppExecutable).toHaveBeenCalledOnce();
    expect(harness.listLocalModels).not.toHaveBeenCalled();
    expect(ensureModel).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('[LlamaCppStartup]'));
  } finally {
    logSpy.mockRestore();
    routerReconnect.mockRestore();
    ensureModel.mockRestore();
  }
});

test('restorePinnedModelsOnStartup loads installed Forever models sequentially and skips Timed or missing models', async () => {
  const harness = createStartupTestHarness({
    preferences: {
      'model-b': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
      'model-a': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
      'model-timed': { residency: { mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 15 } },
      'model-missing': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
    },
    localModels: [
      { name: 'model-a', path: '/tmp/models/a.gguf' },
      { name: 'model-b', path: '/tmp/models/b.gguf' },
      { name: 'model-timed', path: '/tmp/models/timed.gguf' },
    ],
  });

  const routerReconnect = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'reconnect')
    .mockResolvedValue(null);
  const listRunning = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'listRunningModels')
    .mockImplementation(async () => [...harness.runningModels]);

  const firstLoadStarted = Promise.withResolvers<void>();
  const releaseFirstLoad = Promise.withResolvers<void>();
  const loadOrder: string[] = [];
  const ensureModel = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'ensureModel')
    .mockImplementation(async input => {
      loadOrder.push(input.model);
      if (input.model === 'model-a') {
        firstLoadStarted.resolve();
        await releaseFirstLoad.promise;
      }
      harness.runningModels.push({ name: input.model, status: LlamaCppModelStatus.Loaded });
      return {
        status: { status: 'running', managedByApp: true, checkedAt: new Date(0).toISOString() },
        runningModels: [...harness.runningModels],
        modelProcesses: [],
        gatewayBaseUrl: 'http://127.0.0.1:8080/v1',
      };
    });

  try {
    const runtime = registerLlamaCppIpcHandlers(harness.manager, {
      getStore: () => harness.store as never,
      onModelBindingsChanged: harness.onModelBindingsChanged,
    });
    const restorePromise = runtime.restorePinnedModelsOnStartup();

    await firstLoadStarted.promise;
    // Strict sequential loading: model-b must not start before model-a finishes.
    expect(loadOrder).toEqual(['model-a']);

    releaseFirstLoad.resolve();
    await restorePromise;

    expect(loadOrder).toEqual(['model-a', 'model-b']);
    expect(harness.onModelBindingsChanged.mock.lastCall?.[1]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'model-a' }),
        expect.objectContaining({ id: 'model-b' }),
      ]),
    );
  } finally {
    releaseFirstLoad.resolve();
    routerReconnect.mockRestore();
    listRunning.mockRestore();
    ensureModel.mockRestore();
  }
});

test('restorePinnedModelsOnStartup respects modelsMax cap', async () => {
  const harness = createStartupTestHarness({
    serviceConfig: { port: '8080', modelsMax: '2' },
    preferences: {
      'model-c': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
      'model-a': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
      'model-b': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
    },
    localModels: [
      { name: 'model-a', path: '/tmp/models/a.gguf' },
      { name: 'model-b', path: '/tmp/models/b.gguf' },
      { name: 'model-c', path: '/tmp/models/c.gguf' },
    ],
  });

  const routerReconnect = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'reconnect')
    .mockResolvedValue(null);
  const listRunning = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'listRunningModels')
    .mockImplementation(async () => [...harness.runningModels]);
  const loaded: string[] = [];
  const ensureModel = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'ensureModel')
    .mockImplementation(async input => {
      loaded.push(input.model);
      harness.runningModels.push({ name: input.model, status: LlamaCppModelStatus.Loaded });
      return {
        status: { status: 'running', managedByApp: true, checkedAt: new Date(0).toISOString() },
        runningModels: [...harness.runningModels],
        modelProcesses: [],
        gatewayBaseUrl: 'http://127.0.0.1:8080/v1',
      };
    });

  try {
    const runtime = registerLlamaCppIpcHandlers(harness.manager, {
      getStore: () => harness.store as never,
      onModelBindingsChanged: harness.onModelBindingsChanged,
    });
    await runtime.restorePinnedModelsOnStartup();

    expect(loaded).toEqual(['model-a', 'model-b']);
  } finally {
    routerReconnect.mockRestore();
    listRunning.mockRestore();
    ensureModel.mockRestore();
  }
});

test('restorePinnedModelsOnStartup isolates per-model load failures and continues to the next model', async () => {
  const harness = createStartupTestHarness({
    preferences: {
      'model-a': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
      'model-b': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
    },
    localModels: [
      { name: 'model-a', path: '/tmp/models/a.gguf' },
      { name: 'model-b', path: '/tmp/models/b.gguf' },
    ],
  });

  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const routerReconnect = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'reconnect')
    .mockResolvedValue(null);
  const listRunning = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'listRunningModels')
    .mockImplementation(async () => [...harness.runningModels]);
  const loaded: string[] = [];
  const ensureModel = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'ensureModel')
    .mockImplementation(async input => {
      loaded.push(input.model);
      if (input.model === 'model-a') {
        throw new Error('corrupted gguf header');
      }
      harness.runningModels.push({ name: input.model, status: LlamaCppModelStatus.Loaded });
      return {
        status: { status: 'running', managedByApp: true, checkedAt: new Date(0).toISOString() },
        runningModels: [...harness.runningModels],
        modelProcesses: [],
        gatewayBaseUrl: 'http://127.0.0.1:8080/v1',
      };
    });

  try {
    const runtime = registerLlamaCppIpcHandlers(harness.manager, {
      getStore: () => harness.store as never,
      onModelBindingsChanged: harness.onModelBindingsChanged,
    });
    await expect(runtime.restorePinnedModelsOnStartup()).resolves.toBeUndefined();

    expect(loaded).toEqual(['model-a', 'model-b']);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[LlamaCppStartup] Failed to auto-load pinned model model-a:'),
      expect.anything(),
    );
  } finally {
    warnSpy.mockRestore();
    routerReconnect.mockRestore();
    listRunning.mockRestore();
    ensureModel.mockRestore();
  }
});

test('restorePinnedModelsOnStartup aborts immediately on shutdownForQuit without hanging drained', async () => {
  const harness = createStartupTestHarness({
    preferences: {
      'model-a': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
      'model-b': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
    },
    localModels: [
      { name: 'model-a', path: '/tmp/models/a.gguf' },
      { name: 'model-b', path: '/tmp/models/b.gguf' },
    ],
  });

  const routerReconnect = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'reconnect')
    .mockResolvedValue(null);
  const listRunning = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'listRunningModels')
    .mockResolvedValue([]);
  const stopModel = vi.spyOn(LlamaCppRouterOrchestrator.prototype, 'stopModel');
  const routerShutdown = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'shutdownForQuit')
    .mockResolvedValue(undefined);

  const loadEntered = Promise.withResolvers<void>();
  let observedSignal: AbortSignal | undefined;
  const loaded: string[] = [];
  const ensureModel = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'ensureModel')
    .mockImplementation(async (input, options) => {
      loaded.push(input.model);
      observedSignal = options?.signal;
      loadEntered.resolve();
      await new Promise<never>((_resolve, reject) => {
        if (options?.signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        options?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
      throw new Error('unreachable');
    });

  try {
    const runtime = registerLlamaCppIpcHandlers(harness.manager, {
      getStore: () => harness.store as never,
      onModelBindingsChanged: harness.onModelBindingsChanged,
    });
    const restorePromise = runtime.restorePinnedModelsOnStartup();
    await loadEntered.promise;

    const shutdown = runtime.shutdownForQuit(Promise.resolve());
    await Promise.all([restorePromise, shutdown.drained, shutdown.stopped]);

    expect(observedSignal?.aborted).toBe(true);
    expect(loaded).toEqual(['model-a']);
    expect(stopModel).not.toHaveBeenCalled();
  } finally {
    routerReconnect.mockRestore();
    listRunning.mockRestore();
    stopModel.mockRestore();
    routerShutdown.mockRestore();
    ensureModel.mockRestore();
  }
});

test('restorePinnedModelsOnStartup skips models already loaded in residency', async () => {
  const harness = createStartupTestHarness({
    preferences: {
      'model-a': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
      'model-b': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
    },
    localModels: [
      { name: 'model-a', path: '/tmp/models/a.gguf' },
      { name: 'model-b', path: '/tmp/models/b.gguf' },
    ],
    initialRunningModels: [{ name: 'model-a', status: LlamaCppModelStatus.Loaded }],
  });

  const routerReconnect = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'reconnect')
    .mockResolvedValue({
      status: { status: 'running', managedByApp: true, checkedAt: new Date(0).toISOString() },
      runningModels: [...harness.runningModels],
      modelProcesses: [],
      gatewayBaseUrl: 'http://127.0.0.1:8080/v1',
    });
  const listRunning = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'listRunningModels')
    .mockImplementation(async () => [...harness.runningModels]);
  const loaded: string[] = [];
  const ensureModel = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'ensureModel')
    .mockImplementation(async input => {
      loaded.push(input.model);
      harness.runningModels.push({ name: input.model, status: LlamaCppModelStatus.Loaded });
      return {
        status: { status: 'running', managedByApp: true, checkedAt: new Date(0).toISOString() },
        runningModels: [...harness.runningModels],
        modelProcesses: [],
        gatewayBaseUrl: 'http://127.0.0.1:8080/v1',
      };
    });

  try {
    const runtime = registerLlamaCppIpcHandlers(harness.manager, {
      getStore: () => harness.store as never,
      onModelBindingsChanged: harness.onModelBindingsChanged,
    });
    // Wait for initial binding refresh to mark model-a Ready in residency.
    await vi.waitFor(() =>
      expect(harness.onModelBindingsChanged).toHaveBeenCalledWith('http://127.0.0.1:8080/v1', [
        expect.objectContaining({ id: 'model-a' }),
      ]),
    );

    await runtime.restorePinnedModelsOnStartup();
    expect(loaded).toEqual(['model-b']);
  } finally {
    routerReconnect.mockRestore();
    listRunning.mockRestore();
    ensureModel.mockRestore();
  }
});

test('stop IPC cancels in-flight startup auto-load so remaining pinned models are not loaded', async () => {
  const harness = createStartupTestHarness({
    preferences: {
      'model-a': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
      'model-b': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
    },
    localModels: [
      { name: 'model-a', path: '/tmp/models/a.gguf' },
      { name: 'model-b', path: '/tmp/models/b.gguf' },
    ],
  });

  const routerReconnect = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'reconnect')
    .mockResolvedValue(null);
  const listRunning = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'listRunningModels')
    .mockResolvedValue([]);
  const stopService = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'stopService')
    .mockResolvedValue(undefined);
  const stopModel = vi.spyOn(LlamaCppRouterOrchestrator.prototype, 'stopModel').mockResolvedValue({
    status: { status: 'stopped', managedByApp: true, checkedAt: new Date(0).toISOString() },
    runningModels: [],
    modelProcesses: [],
    gatewayBaseUrl: null,
  });

  const loadEntered = Promise.withResolvers<void>();
  const loaded: string[] = [];
  const ensureModel = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'ensureModel')
    .mockImplementation(async (input, options) => {
      loaded.push(input.model);
      loadEntered.resolve();
      await new Promise<never>((_resolve, reject) => {
        if (options?.signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        options?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
      throw new Error('unreachable');
    });

  try {
    const runtime = registerLlamaCppIpcHandlers(harness.manager, {
      getStore: () => harness.store as never,
      onModelBindingsChanged: harness.onModelBindingsChanged,
    });
    const restorePromise = runtime.restorePinnedModelsOnStartup();
    await loadEntered.promise;

    const stopHandler = mocks.handlers.get(LlamaCppIpcChannel.Stop)!;
    await stopHandler({});
    await restorePromise;

    expect(stopService).toHaveBeenCalledOnce();
    expect(loaded).toEqual(['model-a']);
  } finally {
    routerReconnect.mockRestore();
    listRunning.mockRestore();
    stopService.mockRestore();
    stopModel.mockRestore();
    ensureModel.mockRestore();
  }
});

test('restart IPC cancels in-flight startup auto-load so remaining pinned models are not loaded', async () => {
  const harness = createStartupTestHarness({
    preferences: {
      'model-a': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
      'model-b': { residency: { mode: LlamaCppModelResidencyMode.Forever } },
    },
    localModels: [
      { name: 'model-a', path: '/tmp/models/a.gguf' },
      { name: 'model-b', path: '/tmp/models/b.gguf' },
    ],
  });

  const routerReconnect = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'reconnect')
    .mockResolvedValue(null);
  const listRunning = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'listRunningModels')
    .mockResolvedValue([]);
  const restartRouter = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'restart')
    .mockResolvedValue({
      status: 'running',
      managedByApp: true,
      checkedAt: new Date(0).toISOString(),
    });
  const stopModel = vi.spyOn(LlamaCppRouterOrchestrator.prototype, 'stopModel').mockResolvedValue({
    status: { status: 'stopped', managedByApp: true, checkedAt: new Date(0).toISOString() },
    runningModels: [],
    modelProcesses: [],
    gatewayBaseUrl: null,
  });

  const loadEntered = Promise.withResolvers<void>();
  let observedSignal: AbortSignal | undefined;
  const loaded: string[] = [];
  const ensureModel = vi
    .spyOn(LlamaCppRouterOrchestrator.prototype, 'ensureModel')
    .mockImplementation(async (input, options) => {
      loaded.push(input.model);
      observedSignal = options?.signal;
      loadEntered.resolve();
      await new Promise<never>((_resolve, reject) => {
        if (options?.signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        options?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
      throw new Error('unreachable');
    });

  try {
    const runtime = registerLlamaCppIpcHandlers(harness.manager, {
      getStore: () => harness.store as never,
      onModelBindingsChanged: harness.onModelBindingsChanged,
    });
    const restorePromise = runtime.restorePinnedModelsOnStartup();
    await loadEntered.promise;

    const restartHandler = mocks.handlers.get(LlamaCppIpcChannel.Restart)!;
    const status = await restartHandler({});
    await restorePromise;

    expect(status).toMatchObject({ status: 'running' });
    expect(restartRouter).toHaveBeenCalledOnce();
    expect(observedSignal?.aborted).toBe(true);
    expect(loaded).toEqual(['model-a']);
  } finally {
    routerReconnect.mockRestore();
    listRunning.mockRestore();
    restartRouter.mockRestore();
    stopModel.mockRestore();
    ensureModel.mockRestore();
  }
});

test('llamacppContract.setServiceConfig tolerates legacy persisted keepRunningOnAppQuit', () => {
  expect(
    llamacppContract.setServiceConfig.args.safeParse([
      { port: '8080', keepRunningOnAppQuit: false },
    ]).success,
  ).toBe(true);
});
