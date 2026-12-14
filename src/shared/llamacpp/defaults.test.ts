import { expect, test } from 'vitest';

import { LlamaCppMemoryPolicy, LlamaCppOrchestrator } from './constants';
import {
  applyAutomaticLlamaCppServiceDefaults,
  DEFAULT_LLAMACPP_SERVICE_CONFIG,
  resolveAutomaticLlamaCppCacheRamMiB,
  resolveAutomaticLlamaCppContextSize,
  resolveAutomaticLlamaCppThreads,
} from './defaults';

test('llama.cpp service defaults are explicit and stable', () => {
  expect(DEFAULT_LLAMACPP_SERVICE_CONFIG).toEqual({
    host: '127.0.0.1',
    port: '8080',
    orchestrator: LlamaCppOrchestrator.Router,
    modelsMax: '3',
    keepRunningOnAppQuit: true,
    timeout: '600',
    threadsHttp: '4',
    cacheReuse: '256',
    parallel: '2',
    kvUnified: true,
    batchSize: '512',
    ubatchSize: '512',
    gpuLayers: 'auto',
    memoryPolicy: LlamaCppMemoryPolicy.Auto,
    memoryBudgetPercent: 50,
  });
});

test('resolveAutomaticLlamaCppContextSize uses the local two-tier VRAM defaults on non-macOS', () => {
  expect(resolveAutomaticLlamaCppContextSize(null, { platform: 'linux' })).toBe('8192');
  expect(
    resolveAutomaticLlamaCppContextSize(
      {
        source: 'nvidia-smi',
        available: true,
        checkedAt: '2026-07-03T00:00:00.000Z',
        gpus: [{ index: 0, name: 'GPU 0', memoryTotalMiB: 4096 }],
      },
      { platform: 'linux' },
    ),
  ).toBe('8192');
  expect(
    resolveAutomaticLlamaCppContextSize(
      {
        source: 'nvidia-smi',
        available: true,
        checkedAt: '2026-07-03T00:00:00.000Z',
        gpus: [{ index: 0, name: 'GPU 0', memoryTotalMiB: 19 * 1024 }],
      },
      { platform: 'linux' },
    ),
  ).toBe('8192');
  expect(
    resolveAutomaticLlamaCppContextSize(
      {
        source: 'nvidia-smi',
        available: true,
        checkedAt: '2026-07-03T00:00:00.000Z',
        gpus: [{ index: 0, name: 'GPU 0', memoryTotalMiB: 20 * 1024 }],
      },
      { platform: 'linux' },
    ),
  ).toBe('32768');
});

test('resolveAutomaticLlamaCppContextSize defaults to 32768 on macOS or high-memory systems', () => {
  expect(resolveAutomaticLlamaCppContextSize(null, { platform: 'darwin' })).toBe('32768');
  expect(
    resolveAutomaticLlamaCppContextSize(null, {
      platform: 'darwin',
      totalMemoryMiB: 32 * 1024,
    }),
  ).toBe('32768');
  expect(
    resolveAutomaticLlamaCppContextSize(null, {
      platform: 'darwin',
      totalMemoryMiB: 16 * 1024,
    }),
  ).toBe('8192');
  expect(
    resolveAutomaticLlamaCppContextSize(null, {
      platform: 'linux',
      totalMemoryMiB: 32 * 1024,
    }),
  ).toBe('32768');
});

test('applyAutomaticLlamaCppServiceDefaults fills ctxSize only when unset', () => {
  expect(
    applyAutomaticLlamaCppServiceDefaults(
      {
        host: '127.0.0.1',
      },
      {
        nvidiaSnapshot: {
          source: 'nvidia-smi',
          available: true,
          checkedAt: '2026-07-03T00:00:00.000Z',
          gpus: [{ index: 0, name: 'GPU 0', memoryTotalMiB: 19 * 1024 }],
        },
        platform: 'linux',
      },
    ),
  ).toEqual({
    host: '127.0.0.1',
    ctxSize: '8192',
    flashAttn: 'on',
    cacheTypeK: 'q8_0',
    cacheTypeV: 'q8_0',
    jinja: 'on',
  });

  expect(
    applyAutomaticLlamaCppServiceDefaults(
      {
        host: '127.0.0.1',
        ctxSize: '8192',
      },
      {
        nvidiaSnapshot: {
          source: 'nvidia-smi',
          available: true,
          checkedAt: '2026-07-03T00:00:00.000Z',
          gpus: [{ index: 0, name: 'GPU 0', memoryTotalMiB: 48 * 1024 }],
        },
      },
    ),
  ).toEqual({
    host: '127.0.0.1',
    ctxSize: '8192',
    flashAttn: 'on',
    cacheTypeK: 'q8_0',
    cacheTypeV: 'q8_0',
    jinja: 'on',
  });

  // Dual RTX 4090M (2×16GB = 32GB VRAM) gets 32768 context, Flash Attention, Q8_0 KV, and Jinja.
  expect(
    applyAutomaticLlamaCppServiceDefaults(
      { host: '127.0.0.1' },
      {
        nvidiaSnapshot: {
          source: 'nvidia-smi',
          available: true,
          checkedAt: '2026-12-14T00:00:00.000Z',
          gpus: [
            { index: 0, name: 'NVIDIA GeForce RTX 4090 Laptop GPU', memoryTotalMiB: 16_384 },
            { index: 1, name: 'NVIDIA GeForce RTX 4090 Laptop GPU', memoryTotalMiB: 16_384 },
          ],
        },
        platform: 'win32',
      },
    ),
  ).toEqual({
    host: '127.0.0.1',
    ctxSize: '32768',
    flashAttn: 'on',
    cacheTypeK: 'q8_0',
    cacheTypeV: 'q8_0',
    jinja: 'on',
  });
});

test('scales cacheRam by installed host RAM and computes physical-core threads for hybrid MoE', () => {
  expect(resolveAutomaticLlamaCppCacheRamMiB(64 * 1024)).toBe('16384');
  expect(resolveAutomaticLlamaCppCacheRamMiB(60 * 1024)).toBe('16384');
  expect(resolveAutomaticLlamaCppCacheRamMiB(32 * 1024)).toBe('8192');
  expect(resolveAutomaticLlamaCppCacheRamMiB(28 * 1024)).toBe('8192');
  expect(resolveAutomaticLlamaCppCacheRamMiB(16 * 1024)).toBe('4096');
  expect(resolveAutomaticLlamaCppCacheRamMiB(undefined)).toBe('4096');

  expect(resolveAutomaticLlamaCppThreads(undefined)).toBeUndefined();
  expect(resolveAutomaticLlamaCppThreads(0)).toBeUndefined();
  expect(resolveAutomaticLlamaCppThreads(2)).toBe('2');
  expect(resolveAutomaticLlamaCppThreads(8)).toBe('4');
  expect(resolveAutomaticLlamaCppThreads(16)).toBe('8');
  expect(resolveAutomaticLlamaCppThreads(24)).toBe('12');
  expect(resolveAutomaticLlamaCppThreads(32)).toBe('12');
});

test('AGC2F (dual RTX 4090M 2×16GB + 64GB RAM + 24 logical CPUs) resolves full host defaults and respects explicit overrides', () => {
  const agc2fNvidia = {
    source: 'nvidia-smi' as const,
    available: true,
    checkedAt: '2026-12-14T00:00:00.000Z',
    gpus: [
      { index: 0, name: 'NVIDIA GeForce RTX 4090 Laptop GPU', memoryTotalMiB: 16_384 },
      { index: 1, name: 'NVIDIA GeForce RTX 4090 Laptop GPU', memoryTotalMiB: 16_384 },
    ],
  };

  expect(
    applyAutomaticLlamaCppServiceDefaults(
      { host: '127.0.0.1' },
      {
        nvidiaSnapshot: agc2fNvidia,
        platform: 'win32',
        totalMemoryMiB: 64 * 1024,
        logicalCpuCount: 24,
      },
    ),
  ).toEqual({
    host: '127.0.0.1',
    ctxSize: '32768',
    cacheRam: '16384',
    threads: '12',
    flashAttn: 'on',
    cacheTypeK: 'q8_0',
    cacheTypeV: 'q8_0',
    jinja: 'on',
  });

  // Explicit user overrides (including FP8 KV f8_e4m3 on sm_89) are preserved verbatim.
  expect(
    applyAutomaticLlamaCppServiceDefaults(
      {
        host: '127.0.0.1',
        cacheRam: '8192',
        threads: '6',
        cacheTypeK: 'f8_e4m3',
        cacheTypeV: 'f8_e4m3',
      },
      {
        nvidiaSnapshot: agc2fNvidia,
        platform: 'win32',
        totalMemoryMiB: 64 * 1024,
        logicalCpuCount: 24,
      },
    ),
  ).toEqual({
    host: '127.0.0.1',
    ctxSize: '32768',
    cacheRam: '8192',
    threads: '6',
    flashAttn: 'on',
    cacheTypeK: 'f8_e4m3',
    cacheTypeV: 'f8_e4m3',
    jinja: 'on',
  });
});
