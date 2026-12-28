import { describe, expect, test, vi, beforeEach } from 'vitest';

import type { NvidiaSmiSnapshot, SystemMemorySnapshot } from '../../shared/hardware';
import {
  LlamaCppMemoryPolicy,
  type LlamaCppModelLaunchInput,
  LlamaCppRuntimeBackend,
} from '../../shared/llamacpp';
import { modelLaunchOptionsToPreset } from './llamacppManager/fileUtils';
import {
  estimateRequiredLlamaCppModelVramMiB,
  LlamaCppModelGpuPlacementMode,
  planLlamaCppModelGpuPlacement,
} from './llamacppModelGpuPlacement';
import { LlamaCppModelLoadFailureReason } from './llamacppModelLoadErrors';
import { readGgufPlacementAsync } from '../workbenchTask/artifactWorkerPool';

vi.mock('../workbenchTask/artifactWorkerPool', () => ({ readGgufPlacementAsync: vi.fn() }));

beforeEach(() => {
  vi.mocked(readGgufPlacementAsync).mockReset().mockResolvedValue({});
});

describe('llamacppModelGpuPlacement', () => {
  test.each([
    [undefined, false, LlamaCppModelLoadFailureReason.RuntimeUnavailable],
    ['engine.exe', true, LlamaCppModelLoadFailureReason.GpuProbeTimeout],
    ['engine.exe', false, LlamaCppModelLoadFailureReason.GpuProbeFailed],
  ] as const)(
    'keeps probe failure details for %s, timedOut=%s',
    async (executablePath, deviceProbeTimedOut, reason) => {
      const result = await planLlamaCppModelGpuPlacement({
        launchInput: modelLaunchInput({}),
        runtimeCapabilities: {
          ...gpuCapabilities(),
          deviceProbeSucceeded: false,
          executablePath,
          deviceProbeTimedOut,
          error: 'probe detail',
        },
        nvidiaSnapshot: availableSnapshot([{ index: 0, memoryFreeMiB: 16000 }]),
      });
      expect(result).toEqual({ success: false, reason, detail: 'probe detail' });
    },
  );

  test('a failed driver query is not a device enumeration failure', async () => {
    await expect(
      planLlamaCppModelGpuPlacement({
        launchInput: modelLaunchInput({}),
        runtimeCapabilities: gpuCapabilities(),
        nvidiaSnapshot: null,
      }),
    ).resolves.toMatchObject({
      success: false,
      reason: LlamaCppModelLoadFailureReason.DriverQueryFailed,
    });
  });

  test('writes llama.cpp device IDs for automatically selected GPUs', async () => {
    const result = await planLlamaCppModelGpuPlacement({
      launchInput: modelLaunchInput({ options: { ctxSize: 8192 } }),
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: gpuCapabilities(),
      nvidiaSnapshot: availableSnapshot([
        { index: 0, memoryFreeMiB: 8_000 },
        { index: 1, memoryFreeMiB: 8_000 },
      ]),
      modelSizeBytes: gib(14),
    });

    expect(result).toMatchObject({
      success: true,
      mode: LlamaCppModelGpuPlacementMode.Auto,
    });
    expect(result.success && result.input.options?.gpuLayers).toBe('auto');
    expect(result.success && result.input.options?.device).toBe('CUDA0,CUDA1');
  });

  // Guard for llama-server's --fit (ON by default): fit keeps dense/attention
  // weights on GPU and moves overflow MoE expert tensors to CPU across
  // devices, but ABORTS (common/fit.cpp:352-375) when the caller sets a
  // numeric/all n_gpu_layers (anything other than `auto`), tensor_split,
  // split-mode `row`, or any tensor_buft_override (`--n-cpu-moe`, `--cpu-moe`,
  // `--override-tensor`). The auto path must therefore never emit those keys.
  // The planner has no per-device VRAM margin of its own, so --fit-target is
  // deliberately not passed and fit's default margin applies.
  describe.each([
    ['single GPU', availableSnapshot([{ index: 0, memoryFreeMiB: 24_000 }])],
    [
      'dual GPU',
      availableSnapshot([
        { index: 0, memoryFreeMiB: 12_000 },
        { index: 1, memoryFreeMiB: 12_000 },
      ]),
    ],
  ])('auto placement fit guard (%s)', (_label, nvidiaSnapshot) => {
    test('keeps fit enabled: gpuLayers auto, no tensor overrides', async () => {
      const result = await planLlamaCppModelGpuPlacement({
        launchInput: modelLaunchInput({ options: { ctxSize: 8192 } }),
        runtimeBackend: LlamaCppRuntimeBackend.Cuda,
        runtimeCapabilities: gpuCapabilities(),
        nvidiaSnapshot,
        modelSizeBytes: gib(14),
      });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.mode).toBe(LlamaCppModelGpuPlacementMode.Auto);
      expect(result.input.options?.gpuLayers).toBe('auto');
      expect(result.input.options?.tensorSplit).toBeUndefined();
      expect(result.input.options?.splitMode).not.toBe('row');

      const preset = modelLaunchOptionsToPreset(result.input.options ?? {});
      if (preset['n-gpu-layers'] !== undefined) {
        expect(preset['n-gpu-layers']).toBe('auto');
      }
      expect(preset['tensor-split']).toBeUndefined();
      expect(preset['n-cpu-moe']).toBeUndefined();
      expect(preset['override-tensor']).toBeUndefined();
      expect(preset['cpu-moe']).toBeUndefined();
    });
  });

  test('does not treat nCpuMoe as explicit GPU placement and keeps gpuLayers auto', async () => {
    const result = await planLlamaCppModelGpuPlacement({
      launchInput: modelLaunchInput({
        modelPath: '/models/qwen3-30b.gguf',
        options: { nCpuMoe: 12 },
      }),
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: gpuCapabilities(),
      nvidiaSnapshot: availableSnapshot([{ index: 0, memoryFreeMiB: 24_000 }]),
      modelSizeBytes: gib(18),
    });

    expect(result).toMatchObject({
      success: true,
      mode: LlamaCppModelGpuPlacementMode.Auto,
    });
    expect(result.success && result.input.options?.gpuLayers).toBe('auto');
    expect(result.success && result.input.options?.nCpuMoe).toBe(12);
    expect(
      result.success && modelLaunchOptionsToPreset(result.input.options ?? {})['n-cpu-moe'],
    ).toBe(12);
  });

  test('rejects nCpuMoe exceeding the model block count', async () => {
    vi.mocked(readGgufPlacementAsync).mockResolvedValue({ blockCount: 48 });
    const result = await planLlamaCppModelGpuPlacement({
      launchInput: modelLaunchInput({
        modelPath: '/models/qwen3-30b-a3b.gguf',
        options: { nCpuMoe: 49 },
      }),
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: gpuCapabilities(),
      nvidiaSnapshot: availableSnapshot([{ index: 0, memoryFreeMiB: 24_000 }]),
      modelSizeBytes: gib(18),
    });

    expect(result).toMatchObject({
      success: false,
      reason: LlamaCppModelLoadFailureReason.ModelFileInvalid,
    });
    expect(result.success === false && result.detail).toContain('49');
  });

  test('allows nCpuMoe within the model block count (Qwen3-30B-A3B: 48)', async () => {
    vi.mocked(readGgufPlacementAsync).mockResolvedValue({ blockCount: 48 });
    const result = await planLlamaCppModelGpuPlacement({
      launchInput: modelLaunchInput({
        modelPath: '/models/qwen3-30b-a3b.gguf',
        options: { nCpuMoe: 48 },
      }),
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: gpuCapabilities(),
      nvidiaSnapshot: availableSnapshot([{ index: 0, memoryFreeMiB: 24_000 }]),
      modelSizeBytes: gib(18),
    });

    expect(result).toMatchObject({
      success: true,
      mode: LlamaCppModelGpuPlacementMode.Auto,
    });
  });

  test('passes nCpuMoe through when the block count is unreadable', async () => {
    const result = await planLlamaCppModelGpuPlacement({
      launchInput: modelLaunchInput({
        modelPath: '/models/unknown.gguf',
        options: { nCpuMoe: 999 },
      }),
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: gpuCapabilities(),
      nvidiaSnapshot: availableSnapshot([{ index: 0, memoryFreeMiB: 24_000 }]),
      modelSizeBytes: gib(18),
    });

    expect(result).toMatchObject({ success: true });
  });

  test('rejects CPU runtime under CUDA-only inference policy', async () => {
    const result = await planLlamaCppModelGpuPlacement({
      launchInput: modelLaunchInput(),
      runtimeBackend: LlamaCppRuntimeBackend.Cpu,
      modelSizeBytes: gib(7),
    });

    expect(result).toMatchObject({
      success: false,
      reason: LlamaCppModelLoadFailureReason.GpuNotFound,
    });
  });

  test('dual RTX 4090M (2×16GB): aggregates both GPUs for 20GB model and for 13GB model + 32K KV', async () => {
    const dual4090M = availableSnapshot([
      { index: 0, memoryFreeMiB: 15_400 },
      { index: 1, memoryFreeMiB: 15_600 },
    ]);
    const dualCaps = {
      success: true,
      deviceProbeSucceeded: true,
      gpuDeviceCount: 2,
      backendKinds: ['cuda'],
      devices: [
        { id: 'CUDA0', name: 'NVIDIA GeForce RTX 4090 Laptop GPU', backend: 'cuda' },
        { id: 'CUDA1', name: 'NVIDIA GeForce RTX 4090 Laptop GPU', backend: 'cuda' },
      ],
    };

    // 20 GiB MoE/dense model needs both 16GB cards
    const large = await planLlamaCppModelGpuPlacement({
      launchInput: modelLaunchInput({ options: { ctxSize: 32_768 } }),
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: dualCaps,
      nvidiaSnapshot: dual4090M,
      modelSizeBytes: gib(20),
      cacheTypeK: 'q8_0',
      cacheTypeV: 'q8_0',
    });
    expect(large.success && large.input.options?.device).toBe('CUDA1,CUDA0');
    expect(large.success && large.input.options?.gpuLayers).toBe('auto');

    // 13 GiB model + 32K Q8_0 KV (~3.8 GiB) > 15.6 GiB single card -> must use BOTH cards
    const mediumWith32k = await planLlamaCppModelGpuPlacement({
      launchInput: modelLaunchInput({ options: { ctxSize: 32_768 } }),
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: dualCaps,
      nvidiaSnapshot: dual4090M,
      modelSizeBytes: gib(13),
      cacheTypeK: 'q8_0',
      cacheTypeV: 'q8_0',
    });
    expect(mediumWith32k.success && mediumWith32k.input.options?.device).toBe('CUDA1,CUDA0');

    // Small 6 GiB model + 32K Q8_0 KV fits comfortably on the single freer 16GB card
    const small = await planLlamaCppModelGpuPlacement({
      launchInput: modelLaunchInput({ options: { ctxSize: 32_768 } }),
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: dualCaps,
      nvidiaSnapshot: dual4090M,
      modelSizeBytes: gib(6),
      cacheTypeK: 'q8_0',
      cacheTypeV: 'q8_0',
    });
    expect(small.success && small.input.options?.device).toBe('CUDA1');
  });

  test('dual RTX 4090M hybrid laptop: filters non-CUDA iGPU/CPU devices before mapping nvidia-smi indexes', async () => {
    const result = await planLlamaCppModelGpuPlacement({
      launchInput: modelLaunchInput({ options: { ctxSize: 32_768 } }),
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: {
        success: true,
        deviceProbeSucceeded: true,
        gpuDeviceCount: 3,
        backendKinds: ['vulkan', 'cuda'],
        devices: [
          { id: 'Vulkan0', name: 'Intel UHD Graphics', backend: 'vulkan' },
          { id: 'CUDA0', name: 'NVIDIA GeForce RTX 4090 Laptop GPU', backend: 'cuda' },
          { id: 'CUDA1', name: 'NVIDIA GeForce RTX 4090 Laptop GPU', backend: 'cuda' },
          { id: 'CPU', name: 'CPU', backend: 'cpu' },
        ],
      },
      nvidiaSnapshot: availableSnapshot([
        { index: 0, memoryFreeMiB: 15_500 },
        { index: 1, memoryFreeMiB: 15_000 },
      ]),
      modelSizeBytes: gib(18),
      cacheTypeK: 'q8_0',
      cacheTypeV: 'q8_0',
    });

    expect(result.success).toBe(true);
    expect(result.success && result.input.options?.device).toBe('CUDA0,CUDA1');
  });

  describe('AGC2F hybrid MoE placement (dual RTX 4090M 2×16GB VRAM + 64GB RAM)', () => {
    const agc2fGpus = availableSnapshot([
      { index: 0, memoryFreeMiB: 15_400 },
      { index: 1, memoryFreeMiB: 15_600 },
    ]);
    const agc2fCaps = {
      success: true,
      deviceProbeSucceeded: true,
      gpuDeviceCount: 2,
      backendKinds: ['cuda'],
      devices: [
        { id: 'CUDA0', name: 'NVIDIA GeForce RTX 4090 Laptop GPU', backend: 'cuda' },
        { id: 'CUDA1', name: 'NVIDIA GeForce RTX 4090 Laptop GPU', backend: 'cuda' },
      ],
      supports: { moeCacheMib: true, moeCacheCpuShare: true },
    };
    const agc2fRam64 = systemMemorySnapshot({
      totalMemoryMiB: 64 * 1024,
      freeMemoryMiB: 48 * 1024,
    });

    test('auto-enables safe moeCacheMib for overflowing sparse MoE while keeping --fit intact', async () => {
      vi.mocked(readGgufPlacementAsync).mockResolvedValue({
        blockCount: 64,
        expertCount: 128,
        expertUsedCount: 8,
      });

      const result = await planLlamaCppModelGpuPlacement({
        launchInput: modelLaunchInput({
          modelPath: '/models/sparse-moe-80b-a3b-q4.gguf',
          options: { ctxSize: 32_768 },
        }),
        runtimeBackend: LlamaCppRuntimeBackend.Cuda,
        runtimeCapabilities: agc2fCaps,
        nvidiaSnapshot: agc2fGpus,
        systemMemorySnapshot: agc2fRam64,
        modelSizeBytes: gib(48),
        cacheTypeK: 'q8_0',
        cacheTypeV: 'q8_0',
      });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.mode).toBe(LlamaCppModelGpuPlacementMode.Auto);
      expect(result.input.options?.device).toBe('CUDA1,CUDA0');
      expect(result.input.options?.gpuLayers).toBe('auto');
      expect(result.input.options?.moeCacheMib).toBeGreaterThanOrEqual(1024);
      expect(result.input.options?.moeCacheMib).toBeLessThanOrEqual(12 * 1024);

      // Must keep --fit enabled: no tensor-split, n-cpu-moe, cpu-moe, or override-tensor.
      const preset = modelLaunchOptionsToPreset(result.input.options ?? {});
      expect(preset['n-gpu-layers']).toBe('auto');
      expect(preset['moe-cache-mib']).toBe(result.input.options?.moeCacheMib);
      expect(preset['tensor-split']).toBeUndefined();
      expect(preset['n-cpu-moe']).toBeUndefined();
      expect(preset['cpu-moe']).toBeUndefined();
      expect(preset['override-tensor']).toBeUndefined();
    });

    test('never enables moeCacheMib for overflowing dense models (prevents llama.cpp load crash)', async () => {
      for (const denseMetadata of [{ blockCount: 80 }, { blockCount: 80, expertCount: 0 }]) {
        vi.mocked(readGgufPlacementAsync).mockResolvedValue(denseMetadata);
        const result = await planLlamaCppModelGpuPlacement({
          launchInput: modelLaunchInput({
            modelPath: '/models/dense-70b-q4.gguf',
            options: { ctxSize: 32_768 },
          }),
          runtimeBackend: LlamaCppRuntimeBackend.Cuda,
          runtimeCapabilities: agc2fCaps,
          nvidiaSnapshot: agc2fGpus,
          systemMemorySnapshot: agc2fRam64,
          modelSizeBytes: gib(42),
          cacheTypeK: 'q8_0',
          cacheTypeV: 'q8_0',
        });

        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(result.input.options?.moeCacheMib).toBeUndefined();
        expect(
          modelLaunchOptionsToPreset(result.input.options ?? {})['moe-cache-mib'],
        ).toBeUndefined();
      }
    });

    test('overrides global moeCacheMib to 0 for confirmed dense models to block [*] preset inheritance', async () => {
      for (const denseMetadata of [{ blockCount: 80 }, { blockCount: 80, expertCount: 0 }]) {
        vi.mocked(readGgufPlacementAsync).mockResolvedValue(denseMetadata);
        const autoResult = await planLlamaCppModelGpuPlacement({
          launchInput: modelLaunchInput({
            modelPath: '/models/dense-8b-q4.gguf',
            options: { ctxSize: 32_768 },
          }),
          runtimeBackend: LlamaCppRuntimeBackend.Cuda,
          runtimeCapabilities: agc2fCaps,
          nvidiaSnapshot: agc2fGpus,
          systemMemorySnapshot: agc2fRam64,
          modelSizeBytes: gib(6),
          globalMoeCacheMib: 4096,
        });
        expect(autoResult.success).toBe(true);
        if (!autoResult.success) return;
        expect(autoResult.input.options?.moeCacheMib).toBe(0);
        expect(modelLaunchOptionsToPreset(autoResult.input.options ?? {})['moe-cache-mib']).toBe(0);

        const explicitResult = await planLlamaCppModelGpuPlacement({
          launchInput: modelLaunchInput({
            modelPath: '/models/dense-8b-q4.gguf',
            options: { device: 'CUDA0', gpuLayers: 32 },
          }),
          runtimeBackend: LlamaCppRuntimeBackend.Cuda,
          runtimeCapabilities: agc2fCaps,
          globalMoeCacheMib: 4096,
        });
        expect(explicitResult.success).toBe(true);
        if (!explicitResult.success) return;
        expect(explicitResult.input.options?.moeCacheMib).toBe(0);
      }

      // MoE model fitting in VRAM continues inheriting global [*] moe-cache-mib.
      vi.mocked(readGgufPlacementAsync).mockResolvedValue({
        blockCount: 48,
        expertCount: 128,
        expertUsedCount: 8,
      });
      const moeResult = await planLlamaCppModelGpuPlacement({
        launchInput: modelLaunchInput({
          modelPath: '/models/qwen4-35b-a3b-q4.gguf',
          options: { ctxSize: 32_768 },
        }),
        runtimeBackend: LlamaCppRuntimeBackend.Cuda,
        runtimeCapabilities: agc2fCaps,
        nvidiaSnapshot: agc2fGpus,
        systemMemorySnapshot: agc2fRam64,
        modelSizeBytes: gib(24),
        globalMoeCacheMib: 4096,
      });
      expect(moeResult.success && moeResult.input.options?.moeCacheMib).toBeUndefined();
    });

    test('skips moeCacheMib when a sparse MoE model fits entirely in dual 4090M VRAM (Qwen4-35B-A3B)', async () => {
      vi.mocked(readGgufPlacementAsync).mockResolvedValue({
        blockCount: 48,
        expertCount: 128,
        expertUsedCount: 8,
      });

      const result = await planLlamaCppModelGpuPlacement({
        launchInput: modelLaunchInput({
          modelPath: '/models/qwen4-35b-a3b-q4.gguf',
          options: { ctxSize: 32_768 },
        }),
        runtimeBackend: LlamaCppRuntimeBackend.Cuda,
        runtimeCapabilities: agc2fCaps,
        nvidiaSnapshot: agc2fGpus,
        systemMemorySnapshot: agc2fRam64,
        modelSizeBytes: gib(24),
        cacheTypeK: 'q8_0',
        cacheTypeV: 'q8_0',
      });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.input.options?.device).toBe('CUDA1,CUDA0');
      expect(result.input.options?.moeCacheMib).toBeUndefined();
    });

    test('respects OS RAM headroom and skips auto moeCacheMib on 16GB RAM or memory-starved hosts', async () => {
      vi.mocked(readGgufPlacementAsync).mockResolvedValue({
        blockCount: 64,
        expertCount: 128,
        expertUsedCount: 8,
      });

      const lowTotalRam = await planLlamaCppModelGpuPlacement({
        launchInput: modelLaunchInput({
          modelPath: '/models/sparse-moe-80b-a3b-q4.gguf',
          options: { ctxSize: 32_768 },
        }),
        runtimeBackend: LlamaCppRuntimeBackend.Cuda,
        runtimeCapabilities: agc2fCaps,
        nvidiaSnapshot: agc2fGpus,
        systemMemorySnapshot: systemMemorySnapshot({
          totalMemoryMiB: 16 * 1024,
          freeMemoryMiB: 14 * 1024,
        }),
        modelSizeBytes: gib(48),
      });
      expect(lowTotalRam.success && lowTotalRam.input.options?.moeCacheMib).toBeUndefined();

      const lowFreeRam = await planLlamaCppModelGpuPlacement({
        launchInput: modelLaunchInput({
          modelPath: '/models/sparse-moe-80b-a3b-q4.gguf',
          options: { ctxSize: 32_768 },
        }),
        runtimeBackend: LlamaCppRuntimeBackend.Cuda,
        runtimeCapabilities: agc2fCaps,
        nvidiaSnapshot: agc2fGpus,
        systemMemorySnapshot: systemMemorySnapshot({
          totalMemoryMiB: 64 * 1024,
          freeMemoryMiB: 8 * 1024,
        }),
        modelSizeBytes: gib(48),
      });
      expect(lowFreeRam.success && lowFreeRam.input.options?.moeCacheMib).toBeUndefined();
    });

    test('preserves explicit moeCacheMib and skips auto moeCacheMib when runtime lacks flag support', async () => {
      vi.mocked(readGgufPlacementAsync).mockResolvedValue({
        blockCount: 64,
        expertCount: 128,
        expertUsedCount: 8,
      });

      const explicit = await planLlamaCppModelGpuPlacement({
        launchInput: modelLaunchInput({
          modelPath: '/models/sparse-moe-80b-a3b-q4.gguf',
          options: { ctxSize: 32_768, moeCacheMib: 4096 },
        }),
        runtimeBackend: LlamaCppRuntimeBackend.Cuda,
        runtimeCapabilities: agc2fCaps,
        nvidiaSnapshot: agc2fGpus,
        systemMemorySnapshot: agc2fRam64,
        modelSizeBytes: gib(48),
      });
      expect(explicit.success && explicit.input.options?.moeCacheMib).toBe(4096);

      const unsupportedRuntime = await planLlamaCppModelGpuPlacement({
        launchInput: modelLaunchInput({
          modelPath: '/models/sparse-moe-80b-a3b-q4.gguf',
          options: { ctxSize: 32_768 },
        }),
        runtimeBackend: LlamaCppRuntimeBackend.Cuda,
        runtimeCapabilities: { ...agc2fCaps, supports: { moeCacheMib: false } },
        nvidiaSnapshot: agc2fGpus,
        systemMemorySnapshot: agc2fRam64,
        modelSizeBytes: gib(48),
      });
      expect(
        unsupportedRuntime.success && unsupportedRuntime.input.options?.moeCacheMib,
      ).toBeUndefined();
    });
  });

  test('does not alter explicit GPU placement', async () => {
    const launchInput = modelLaunchInput({
      options: { device: '1', gpuLayers: 32, splitMode: 'layer' },
    });
    const result = await planLlamaCppModelGpuPlacement({
      launchInput,
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
    });

    expect(result).toEqual({
      success: true,
      mode: LlamaCppModelGpuPlacementMode.Explicit,
      input: launchInput,
    });
  });

  test('allows a manual budget when the model estimate fits system-memory budget plus free VRAM', async () => {
    const result = await planLlamaCppModelGpuPlacement({
      launchInput: modelLaunchInput({ options: { ctxSize: 1024 } }),
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      memoryPolicy: LlamaCppMemoryPolicy.Manual,
      memoryBudgetPercent: 50,
      systemMemorySnapshot: systemMemorySnapshot({ totalMemoryMiB: 64_000, freeMemoryMiB: 40_000 }),
      nvidiaSnapshot: availableSnapshot([{ index: 0, memoryFreeMiB: 8_000 }]),
      modelSizeBytes: gib(32),
    });

    expect(result).toMatchObject({ success: true, mode: LlamaCppModelGpuPlacementMode.Auto });
  });

  test('blocks a manual budget when the model estimate exceeds system-memory budget plus free VRAM', async () => {
    const result = await planLlamaCppModelGpuPlacement({
      launchInput: modelLaunchInput({ options: { ctxSize: 1024 } }),
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      memoryPolicy: LlamaCppMemoryPolicy.Manual,
      memoryBudgetPercent: 50,
      systemMemorySnapshot: systemMemorySnapshot({ totalMemoryMiB: 64_000, freeMemoryMiB: 40_000 }),
      nvidiaSnapshot: availableSnapshot([{ index: 0, memoryFreeMiB: 8_000 }]),
      modelSizeBytes: gib(52),
    });

    expect(result).toMatchObject({
      success: false,
      reason: LlamaCppModelLoadFailureReason.SystemMemoryInsufficient,
    });
    expect(result.success === false && result.requiredMemoryMiB).toBeGreaterThan(
      result.success === false ? (result.availableMemoryMiB ?? 0) : 0,
    );
  });

  test('blocks manual loading when a system-memory snapshot is unavailable', async () => {
    const result = await planLlamaCppModelGpuPlacement({
      launchInput: modelLaunchInput(),
      memoryPolicy: LlamaCppMemoryPolicy.Manual,
      modelSizeBytes: gib(7),
    });

    expect(result).toMatchObject({
      success: false,
      reason: LlamaCppModelLoadFailureReason.SystemMemoryInsufficient,
    });
  });

  test('estimates model startup memory from model size and KV cache context', () => {
    const small = estimateRequiredLlamaCppModelVramMiB({
      modelSizeBytes: gib(10),
      contextSize: 4096,
    });
    const large = estimateRequiredLlamaCppModelVramMiB({
      modelSizeBytes: gib(10),
      contextSize: 32_768,
    });
    expect(small).toBeGreaterThan(8 * 1024);
    expect(large).toBeGreaterThan(small);
  });
});

function modelLaunchInput(input: Partial<LlamaCppModelLaunchInput> = {}): LlamaCppModelLaunchInput {
  return { model: input.model ?? 'qwen.gguf', modelPath: input.modelPath, options: input.options };
}

function gpuCapabilities() {
  return {
    success: true,
    deviceProbeSucceeded: true,
    devices: [
      { id: 'CUDA0', name: 'GPU 0', backend: 'cuda' },
      { id: 'CUDA1', name: 'GPU 1', backend: 'cuda' },
    ],
    gpuDeviceCount: 2,
    backendKinds: ['cuda'],
  };
}

function availableSnapshot(
  gpus: Array<{ index: number; memoryFreeMiB: number }>,
): NvidiaSmiSnapshot {
  return {
    source: 'nvidia-smi',
    available: true,
    checkedAt: '2026-08-13T00:00:00.000Z',
    gpus: gpus.map(gpu => ({
      index: gpu.index,
      name: `GPU ${gpu.index}`,
      memoryTotalMiB: gpu.memoryFreeMiB,
      memoryFreeMiB: gpu.memoryFreeMiB,
    })),
  };
}

function systemMemorySnapshot(input: {
  totalMemoryMiB: number;
  freeMemoryMiB: number;
}): SystemMemorySnapshot {
  return { source: 'system', available: true, checkedAt: '2026-08-13T00:00:00.000Z', ...input };
}

function gib(value: number): number {
  return value * 1024 * 1024 * 1024;
}
