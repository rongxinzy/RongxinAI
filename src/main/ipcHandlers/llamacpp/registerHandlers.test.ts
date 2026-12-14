import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { LlamaCppIpcChannel, LlamaCppModelStatus } from '../../../shared/llamacpp';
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
