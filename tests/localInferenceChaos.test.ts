import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('../src/main/workbenchTask/artifactWorkerPool', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../src/main/workbenchTask/artifactWorkerPool')>();
  const { readGgufPlacementMetadata } = await import('../src/main/libs/ggufMetadata');
  return {
    ...actual,
    readGgufPlacementAsync: async (filePath: string, cacheTypeK?: string, cacheTypeV?: string) =>
      readGgufPlacementMetadata(filePath, cacheTypeK, cacheTypeV),
  };
});

import { LlamaCppModelResidencyMode, LlamaCppRuntimeBackend } from '../src/shared/llamacpp';
import { LlamaCppClient } from '../src/main/libs/llamacppClient';
import {
  createLlamaCppModelGateway,
  type LlamaCppModelGateway,
} from '../src/main/libs/llamacppModelGateway';
import {
  classifyLlamaCppModelLoadError,
  LlamaCppModelLoadFailureReason,
} from '../src/main/libs/llamacppModelLoadErrors';
import { loadLlamaCppModelThroughPipeline } from '../src/main/libs/llamacppModelLoadPipeline';
import {
  LlamaCppModelResidencyManager,
  LlamaCppModelResidencyState,
} from '../src/main/libs/llamacppModelResidencyManager';
import {
  evictIdleLlamaCppRouterModelsForLoad,
  planLlamaCppRouterEviction,
} from '../src/main/libs/llamacppRouterEviction';
import { LlamaCppRouterLogSplitter } from '../src/main/libs/llamacppRouterLogSplitter';
import { upsertLlamaCppRouterModelPresetSection } from '../src/main/libs/llamacppRouterProcess';
import { FakeLlamaServerRouter } from './helpers/fakeLlamaServerRouter';

const tempDirs: string[] = [];
const activeRouters: FakeLlamaServerRouter[] = [];
const activeGateways: Array<{ gateway: LlamaCppModelGateway; shutdown: AbortController }> = [];

afterEach(async () => {
  for (const entry of activeGateways.splice(0)) {
    entry.shutdown.abort();
    await entry.gateway.stop().catch(() => {});
  }
  for (const router of activeRouters.splice(0)) {
    await router.stop().catch(() => {});
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-chaos-'));
  tempDirs.push(dir);
  return dir;
}

describe('local inference chaos & fault injection (b12977)', () => {
  test('mid-SSE router crash propagates stream error, releases lease, resets residency, and recovers cleanly', async () => {
    const dir = createTempDir();
    const presetPath = path.join(dir, 'preset.ini');
    upsertLlamaCppRouterModelPresetSection({
      presetPath,
      modelName: 'qwen3-30b',
      modelPath: path.join(dir, 'qwen3-30b.gguf'),
      options: { ctxSize: 32_768, gpuLayers: 'auto', mmap: true },
    });

    const router = new FakeLlamaServerRouter({ presetPath });
    activeRouters.push(router);
    await router.start();
    const client = new LlamaCppClient(router.baseUrl, { loadTimeoutMs: 5_000 });

    // Confirm real b12977 preset parsing & meta.n_ctx shape (no legacy status.n_ctx).
    const listed = await client.listModels();
    const entry = listed.find(m => m.id === 'qwen3-30b');
    expect(entry?.runtime_context_length).toBe(32_768);
    expect(router.presets?.sections['qwen3-30b']?.['load-mode']).toBe('mmap');

    const residency = new LlamaCppModelResidencyManager({
      unload: name => client.unloadModel(name),
      getPolicy: () => ({ mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 10 }),
      isModelActuallyLoaded: async name => {
        try {
          const models = await client.listRouterModels(1_000);
          return models.some(m => m.id === name && m.state === 'loaded');
        } catch {
          return false;
        }
      },
    });

    const shutdown = new AbortController();
    const gateway = createLlamaCppModelGateway({
      shutdownSignal: shutdown.signal,
      listModels: () => [{ id: 'qwen3-30b' }],
      acquireModel: async (modelName, signal) => {
        const release = await residency.acquire(modelName, async () => {
          await client.loadModel({ model: modelName }, { signal });
        });
        return { baseUrl: router.baseUrl, release };
      },
    });
    activeGateways.push({ gateway, shutdown });
    await gateway.start(0);

    router.enqueueStreamScript([
      { reasoningContent: 'step 1' },
      { content: 'never-delivered', finishReason: 'stop' },
    ]);
    const gate = router.armStreamPauseAfterFirstChunk();

    const streamPromise = fetch(`${gateway.baseUrl()}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'qwen3-30b',
        stream: true,
        messages: [{ role: 'user', content: 'hello' }],
      }),
    });

    await gate.firstChunkSent;
    expect(residency.getSnapshot('qwen3-30b')?.state).toBe(LlamaCppModelResidencyState.InUse);
    expect(residency.getSnapshot('qwen3-30b')?.activeRequests).toBe(1);

    const response = await streamPromise;
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const firstRead = await reader.read();
    expect(new TextDecoder().decode(firstRead.value)).toContain('step 1');

    // Simulate abrupt router SIGKILL mid-SSE stream.
    await router.simulateCrash();

    let streamFailed = false;
    try {
      while (!(await reader.read()).done) {
        // drain until socket reset
      }
    } catch {
      streamFailed = true;
    }
    expect(streamFailed).toBe(true);

    // Wait briefly for gateway finally-block lease release.
    await vi.waitFor(() => {
      expect(residency.getSnapshot('qwen3-30b')?.activeRequests).toBe(0);
    });

    // Router exit clears residency state; subsequent request on restarted router recovers.
    residency.reset();
    expect(residency.getSnapshot('qwen3-30b')).toBeUndefined();

    await router.start(router.port);
    router.enqueueStreamScript([
      {
        content: 'recovered ok',
        finishReason: 'stop',
        usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
      },
    ]);
    const recovered = await fetch(`${gateway.baseUrl()}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'qwen3-30b',
        stream: false,
        messages: [{ role: 'user', content: 'ping after crash' }],
      }),
    });
    expect(recovered.status).toBe(200);
    const json = (await recovered.json()) as { choices: Array<{ message: { content: string } }> };
    expect(json.choices[0]?.message.content).toBe('recovered ok');
    expect(residency.getSnapshot('qwen3-30b')?.state).toBe(LlamaCppModelResidencyState.Ready);
  });

  test('client abort during slow cold-load cancels acquireModel before upstream POST, and mid-SSE abort frees router slot', async () => {
    const router = new FakeLlamaServerRouter({
      models: [{ id: 'slow-model', modelPath: '/models/slow.gguf', status: 'unloaded' }],
    });
    activeRouters.push(router);
    await router.start();
    const client = new LlamaCppClient(router.baseUrl, { loadTimeoutMs: 10_000 });

    const acquireSignals: AbortSignal[] = [];
    const acquireStarted = Promise.withResolvers<void>();
    const shutdown = new AbortController();
    const gateway = createLlamaCppModelGateway({
      shutdownSignal: shutdown.signal,
      listModels: () => [{ id: 'slow-model' }],
      acquireModel: async (modelName, signal) => {
        if (signal) acquireSignals.push(signal);
        acquireStarted.resolve();
        await client.loadModel({ model: modelName }, { signal });
        return { baseUrl: router.baseUrl, release: () => {} };
      },
    });
    activeGateways.push({ gateway, shutdown });
    await gateway.start(0);

    // (1) Slow cold-load aborted by client before model becomes ready.
    router.setLoadDelayMs(5_000);
    const coldAbort = new AbortController();
    const coldRequest = fetch(`${gateway.baseUrl()}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'slow-model',
        stream: true,
        messages: [{ role: 'user', content: 'cold start' }],
      }),
      signal: coldAbort.signal,
    });

    await acquireStarted.promise;
    coldAbort.abort();
    await expect(coldRequest).rejects.toThrow();
    await vi.waitFor(() => {
      expect(acquireSignals[0]?.aborted).toBe(true);
    });
    expect(router.recordedRequests).toHaveLength(0);

    // (2) Mid-SSE disconnect aborts upstream router request and returns slot to idle.
    router.setLoadDelayMs(0);
    router.upsertModel({ id: 'slow-model', modelPath: '/models/slow.gguf', status: 'loaded' });
    router.enqueueStreamScript([
      { reasoningContent: 'long think' },
      { content: 'tail', finishReason: 'stop' },
    ]);
    const gate = router.armStreamPauseAfterFirstChunk();
    const sseAbort = new AbortController();
    const sseResponse = await fetch(`${gateway.baseUrl()}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'slow-model',
        stream: true,
        messages: [{ role: 'user', content: 'stream then cancel' }],
      }),
      signal: sseAbort.signal,
    });
    await gate.firstChunkSent;
    expect((await client.getModelSlots('slow-model')).busy).toBe(true);

    sseAbort.abort();
    await sseResponse.body?.cancel().catch(() => {});
    await router.waitForAbortedRequest();
    expect(router.abortedRequestCount).toBe(1);
    await vi.waitFor(async () => {
      const slots = await client.getModelSlots('slow-model');
      expect(slots.busy).toBe(false);
      expect(slots.processingSlots).toBe(0);
    });
  });

  test('40-line Windows RTX 4090M VMM CUDA OOM log tail classifies as VramInsufficient and auto-halves ctxSize on retry', async () => {
    const dir = createTempDir();
    const splitter = new LlamaCppRouterLogSplitter({ userDataPath: dir });
    splitter.appendChunk(
      'srv  load: spawning server instance with name=qwen3-30b on port 41234\n',
      'stderr',
    );
    splitter.appendChunk(
      '[41234] ggml_cuda_init: found 2 CUDA devices (NVIDIA GeForce RTX 4090 Laptop GPU)\n',
      'stderr',
    );
    splitter.appendChunk(
      '[41234] ggml_backend_cuda_buffer_type_alloc_buffer: allocating 14892.50 MiB on device 0: CUDA error: out of memory\n',
      'stderr',
    );
    splitter.appendChunk(
      '[41234] llama_context: failed to allocate compute pp buffers on CUDA0\n',
      'stderr',
    );
    // 36 lines of Windows VMM stack trace AFTER the OOM line (exceeds naive 20-line tails, fits 200-line tail).
    for (let frame = 0; frame < 36; frame += 1) {
      splitter.appendChunk(
        `[41234]   #${frame.toString().padStart(2, '0')} 0x00007ff9a${frame.toString(16).padStart(4, '0')} ggml-cuda.dll!ggml_backend_cuda_graph_compute+0x${(frame * 16).toString(16)}\n`,
        'stderr',
      );
    }
    splitter.flush();
    await splitter.idle();

    const tail = splitter.getRecentLines('qwen3-30b', 200);
    expect(tail.length).toBeGreaterThanOrEqual(38);
    const syntheticError = new Error(
      `llama.cpp could not load model qwen3-30b:\n${tail.join('\n')}`,
    );
    expect(classifyLlamaCppModelLoadError(syntheticError)).toBe(
      LlamaCppModelLoadFailureReason.VramInsufficient,
    );

    const attemptedCtxSizes: Array<number | undefined> = [];
    const pipelineResult = await loadLlamaCppModelThroughPipeline({
      launchInput: {
        model: 'qwen3-30b',
        options: { ctxSize: 65_536 },
      },
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: {
        success: true,
        deviceProbeSucceeded: true,
        gpuDeviceCount: 2,
        backendKinds: ['cuda'],
        devices: [
          { id: 'CUDA0', name: 'RTX 4090M', backend: 'cuda' },
          { id: 'CUDA1', name: 'RTX 4090M', backend: 'cuda' },
        ],
      },
      nvidiaSnapshot: {
        available: true,
        gpus: [
          { index: 0, name: 'RTX 4090M', memoryTotalMiB: 16_384, memoryFreeMiB: 14_540 },
          { index: 1, name: 'RTX 4090M', memoryTotalMiB: 16_384, memoryFreeMiB: 16_179 },
        ],
      },
      modelSizeBytes: 18 * 1024 ** 3,
      listRunningModels: async () => [],
      loadModel: async attemptInput => {
        attemptedCtxSizes.push(attemptInput.options?.ctxSize);
        if ((attemptInput.options?.ctxSize ?? 0) > 32_768) {
          throw syntheticError;
        }
        return {
          success: true,
          runningModels: [
            {
              name: 'qwen3-30b',
              id: 'qwen3-30b',
              model: 'qwen3-30b',
              status: 'loaded',
              source: 'local',
            },
          ],
        };
      },
    });

    expect(pipelineResult.success).toBe(true);
    expect(attemptedCtxSizes).toEqual([65_536, 32_768]);
    expect(pipelineResult.finalInput.options?.ctxSize).toBe(32_768);
  });

  test('eviction protects active Pi Agent residency lease, Forever-pinned model, and busy slot while evicting idle LRU model', async () => {
    const router = new FakeLlamaServerRouter({
      models: [
        { id: 'agent-leased', modelPath: '/m/a.gguf', status: 'loaded' },
        { id: 'pinned-forever', modelPath: '/m/b.gguf', status: 'loaded' },
        { id: 'busy-slot', modelPath: '/m/c.gguf', status: 'loaded' },
        { id: 'idle-lru', modelPath: '/m/d.gguf', status: 'loaded' },
      ],
    });
    activeRouters.push(router);
    await router.start();
    router.setModelBusyForTest('busy-slot', true);

    const client = new LlamaCppClient(router.baseUrl, { loadTimeoutMs: 5_000 });
    const policies = new Map<string, { mode: LlamaCppModelResidencyMode; idleMinutes?: number }>([
      ['pinned-forever', { mode: LlamaCppModelResidencyMode.Forever }],
    ]);
    const residency = new LlamaCppModelResidencyManager({
      unload: name => client.unloadModel(name),
      getPolicy: name =>
        policies.get(name) ?? { mode: LlamaCppModelResidencyMode.Timed, idleMinutes: 30 },
    });

    for (const id of ['agent-leased', 'pinned-forever', 'busy-slot', 'idle-lru']) {
      residency.markReady(id);
    }
    const releaseAgentLease = residency.retainModel('agent-leased');
    expect(residency.getSnapshot('agent-leased')?.activeRequests).toBe(1);
    expect(residency.getSnapshot('agent-leased')?.state).toBe(LlamaCppModelResidencyState.InUse);

    const isPinned = (name: string) =>
      residency.getSnapshot(name)?.policy.mode === LlamaCppModelResidencyMode.Forever;
    const isInUse = (name: string) => (residency.getSnapshot(name)?.activeRequests ?? 0) > 0;

    // Verify plan classifications explicitly.
    const slotsByModel = new Map([
      ['busy-slot', await client.getModelSlots('busy-slot')],
      ['idle-lru', await client.getModelSlots('idle-lru')],
    ]);
    const plan = planLlamaCppRouterEviction({
      candidates: [
        {
          modelName: 'agent-leased',
          routerOrder: 0,
          lastUsedAt: 100,
          inUse: isInUse('agent-leased'),
        },
        {
          modelName: 'pinned-forever',
          routerOrder: 1,
          lastUsedAt: 50,
          pinned: isPinned('pinned-forever'),
        },
        { modelName: 'busy-slot', routerOrder: 2, lastUsedAt: 75 },
        { modelName: 'idle-lru', routerOrder: 3, lastUsedAt: 200 },
      ],
      slotsByModel,
    });
    expect(plan.evictable).toEqual(['idle-lru']);
    expect(plan.protected).toEqual([
      { modelName: 'pinned-forever', reason: 'pinned' },
      { modelName: 'busy-slot', reason: 'busy' },
      { modelName: 'agent-leased', reason: 'in-use' },
    ]);

    const evicted = await evictIdleLlamaCppRouterModelsForLoad({
      limit: 4,
      runningModelNames: ['agent-leased', 'pinned-forever', 'busy-slot', 'idle-lru'],
      targetModelName: 'new-model',
      isPinned,
      isInUse,
      slotsBusy: async name => (await client.getModelSlots(name)).busy,
      stopModel: name => client.unloadModel(name),
    });

    expect(evicted).toEqual(['idle-lru']);
    const afterModels = await client.listRouterModels();
    expect(afterModels.find(m => m.id === 'idle-lru')?.state).toBe('unloaded');
    expect(afterModels.find(m => m.id === 'agent-leased')?.state).toBe('loaded');
    expect(afterModels.find(m => m.id === 'pinned-forever')?.state).toBe('loaded');
    expect(afterModels.find(m => m.id === 'busy-slot')?.state).toBe('loaded');

    releaseAgentLease();
    expect(residency.getSnapshot('agent-leased')?.activeRequests).toBe(0);
  });
});
