import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { TEST_MAGPIE_WORK_KEY } from '../../../../tests/helpers/createTestMagpie';
import { CoworkSessionMode } from '../../../shared/cowork/constants';
import { LOCAL_GPU_MAGPIE_PROVIDER_ID } from '../../../shared/magpie/constants';
import { LlamaCppModelResidencyMode } from '../../../shared/llamacpp';
import type { MagpieProviderSummary } from '../../../shared/magpie/types';
import { ZhiyuanManagedProviderBridge } from '../../enterpriseExtension/managedProviderBridge';
import { ManagedMagpieProviderBindings } from '../../magpie/managedProviderBindings';
import { MagpieModelService } from '../../magpie/modelService';
import { buildLlamaCppRunningModelBinding } from '../llamacppAgentBinding';
import {
  LlamaCppModelResidencyManager,
  LlamaCppModelResidencyState,
} from '../llamacppModelResidencyManager';

const mocks = vi.hoisted(() => {
  let subscriber: ((event: { type: string }) => void) | undefined;
  const session = {
    prompt: vi.fn<() => Promise<void>>(),
    subscribe: vi.fn((listener: (event: { type: string }) => void) => {
      subscriber = listener;
      return () => {
        if (subscriber === listener) subscriber = undefined;
      };
    }),
    abort: vi.fn().mockResolvedValue(undefined),
    abortBash: vi.fn(),
    dispose: vi.fn(),
    reload: vi.fn().mockResolvedValue(undefined),
  };
  let retainImpl: (modelNameOrId: string) => () => void = () => () => undefined;
  return {
    session,
    createAgentSession: vi.fn(async () => ({ session })),
    emitEvent: (event: { type: string }) => subscriber?.(event),
    retainLocalInferenceModelForRun: vi.fn((modelNameOrId: string) => retainImpl(modelNameOrId)),
    setRetainImpl: (impl: (modelNameOrId: string) => () => void) => {
      retainImpl = impl;
    },
  };
});

vi.mock('@earendil-works/pi-coding-agent', () => ({
  createAgentSession: mocks.createAgentSession,
  formatSkillsForPrompt: vi.fn(() => ''),
  DefaultResourceLoader: class {
    async reload() {}
  },
  SessionManager: { inMemory: vi.fn(() => ({})) },
  SettingsManager: { create: vi.fn(() => ({ applyOverrides: vi.fn() })) },
  getAgentDir: vi.fn(() => '/tmp/pi-agent'),
  ModelRuntime: {
    create: vi.fn(async () => ({
      registerProvider: vi.fn(),
      registerNativeProvider: vi.fn(),
      setRuntimeApiKey: vi.fn().mockResolvedValue(undefined),
    })),
  },
  createCodemodeExtension: vi.fn(),
  createMcpExtension: vi.fn(),
  createToolSearchExtension: vi.fn(),
}));

vi.mock('@earendil-works/pi-ai/compat', async importOriginal => ({
  ...(await importOriginal<typeof import('@earendil-works/pi-ai/compat')>()),
  getModel: vi.fn(),
  completeSimple: vi.fn(),
}));

vi.mock('../coworkUtil', async importOriginal => ({
  ...(await importOriginal<typeof import('../coworkUtil')>()),
  applyApplicationRuntimeEnv: vi.fn(),
}));

vi.mock('../../appBootstrap/localInferenceRuntime', () => ({
  retainLocalInferenceModelForRun: mocks.retainLocalInferenceModelForRun,
}));

import { PiRuntimeAdapter } from './piRuntimeAdapter';

function createLocalModelService(modelName: string): MagpieModelService {
  const localBinding = buildLlamaCppRunningModelBinding({
    name: modelName,
    runtime_context_length: 32768,
  })!;
  const canonicalId = `${LOCAL_GPU_MAGPIE_PROVIDER_ID}/${modelName}`;
  const bindings = new ManagedMagpieProviderBindings(new ZhiyuanManagedProviderBridge(), {
    syncHostProviders: async () => {},
  });
  bindings.setGpuSnapshot('http://127.0.0.1:8080/v1', [localBinding]);
  const provider: MagpieProviderSummary = {
    id: LOCAL_GPU_MAGPIE_PROVIDER_ID,
    name: '本地 GPU',
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:8080/v1',
    models: [modelName],
    off: false,
    hasKey: false,
  };
  return new MagpieModelService(
    {
      status: () => ({ state: 'running', version: 'test', gatewayUrl: 'http://127.0.0.1:1234' }),
      ensureRunning: async () => 'http://127.0.0.1:1234',
      models: async () => [
        { id: canonicalId, owned_by: LOCAL_GPU_MAGPIE_PROVIDER_ID, context_window: 32768 },
      ],
      providers: async () => [provider],
      workKeyResolver: () => () => TEST_MAGPIE_WORK_KEY,
    },
    {
      readDefaultModelId: () => canonicalId,
      writeDefaultModelId: () => {},
      readLocalGpuEligibility: id => bindings.localGpuEligibility(id),
    },
  );
}

describe('PiRuntimeAdapter local model residency lease', () => {
  let adapter: PiRuntimeAdapter;
  let residency: LlamaCppModelResidencyManager;
  let unload: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    unload = vi.fn(async () => undefined);
    residency = new LlamaCppModelResidencyManager({
      unload,
      getPolicy: () => ({ mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 5 }),
    });
    residency.markReady('qwen-local');
    mocks.setRetainImpl(modelNameOrId => {
      const prefix = `${LOCAL_GPU_MAGPIE_PROVIDER_ID}/`;
      const name = modelNameOrId.startsWith(prefix)
        ? modelNameOrId.slice(prefix.length)
        : modelNameOrId;
      return residency.retainModel(name);
    });
    adapter = new PiRuntimeAdapter({ modelService: createLocalModelService('qwen-local') });
    adapter.on('error', () => {});
  });

  afterEach(() => {
    adapter.stopAllSessions();
    residency.dispose();
    vi.useRealTimers();
  });

  test('holds local model residency across long tool execution and releases after completion', async () => {
    const promptEntered = Promise.withResolvers<void>();
    const toolWait = Promise.withResolvers<void>();
    const completed = Promise.withResolvers<void>();
    adapter.once('complete', () => completed.resolve());
    mocks.session.prompt.mockImplementation(async () => {
      mocks.emitEvent({ type: 'agent_start' });
      promptEntered.resolve();
      await toolWait.promise;
      mocks.emitEvent({ type: 'agent_end' });
      mocks.emitEvent({ type: 'agent_settled' });
    });

    const run = adapter.startSession('session-long-tool', 'run slow tool', {
      sessionMode: CoworkSessionMode.Work,
      modelOverride: `${LOCAL_GPU_MAGPIE_PROVIDER_ID}/qwen-local`,
    });

    await promptEntered.promise;
    expect(residency.getSnapshot('qwen-local')?.state).toBe(LlamaCppModelResidencyState.InUse);

    // Tool runs 10 minutes (> 5m Keep-Alive): model must NOT be evicted.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(unload).not.toHaveBeenCalled();

    toolWait.resolve();
    await run;
    await completed.promise;

    expect(residency.getSnapshot('qwen-local')).toMatchObject({
      state: LlamaCppModelResidencyState.Ready,
      activeRequests: 0,
    });

    // After the run finishes, a fresh 5-minute idle countdown applies.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(unload).toHaveBeenCalledExactlyOnceWith('qwen-local');
  });

  test('releases local model residency lease cleanly when Pi prompt throws an error', async () => {
    mocks.session.prompt.mockImplementation(async () => {
      mocks.emitEvent({ type: 'agent_start' });
      throw new Error('simulated model failure');
    });

    await expect(
      adapter.startSession('session-error', 'trigger failure', {
        sessionMode: CoworkSessionMode.Work,
        modelOverride: `${LOCAL_GPU_MAGPIE_PROVIDER_ID}/qwen-local`,
      }),
    ).rejects.toThrow('simulated model failure');

    expect(residency.getSnapshot('qwen-local')).toMatchObject({
      state: LlamaCppModelResidencyState.Ready,
      activeRequests: 0,
    });

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(unload).toHaveBeenCalledExactlyOnceWith('qwen-local');
  });

  test('retains default local model even without modelOverride and releases on stopSession', async () => {
    const started = Promise.withResolvers<void>();
    const pendingPrompt = Promise.withResolvers<void>();
    adapter.once('started', () => started.resolve());
    mocks.session.prompt.mockImplementation(async () => {
      mocks.emitEvent({ type: 'agent_start' });
      await pendingPrompt.promise;
    });

    const run = adapter.startSession('session-default-local', 'use default local model', {
      sessionMode: CoworkSessionMode.Work,
    });

    await started.promise;
    expect(residency.getSnapshot('qwen-local')?.state).toBe(LlamaCppModelResidencyState.InUse);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(unload).not.toHaveBeenCalled();

    adapter.stopSession('session-default-local');
    pendingPrompt.resolve();
    await run;

    expect(residency.getSnapshot('qwen-local')).toMatchObject({
      state: LlamaCppModelResidencyState.Ready,
      activeRequests: 0,
    });
  });
});
