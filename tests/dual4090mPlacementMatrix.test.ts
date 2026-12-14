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

import type { NvidiaSmiSnapshot, SystemMemorySnapshot } from '../src/shared/hardware';
import {
  LlamaCppMemoryPolicy,
  LlamaCppRuntimeBackend,
  type LlamaCppRuntimeCapabilities,
  type LlamaCppServiceConfig,
} from '../src/shared/llamacpp';
import { readGgufPlacementMetadata } from '../src/main/libs/ggufMetadata';
import { modelLaunchOptionsToPreset } from '../src/main/libs/llamacppManager/fileUtils';
import {
  LlamaCppModelGpuPlacementMode,
  planLlamaCppModelGpuPlacement,
} from '../src/main/libs/llamacppModelGpuPlacement';
import { LlamaCppModelLoadFailureReason } from '../src/main/libs/llamacppModelLoadErrors';
import {
  upsertLlamaCppRouterModelPresetSection,
  writeLlamaCppRouterPresetGlobalSection,
} from '../src/main/libs/llamacppRouterProcess';
import { buildLlamaCppServeEnv, buildLlamaServerArgs } from '../src/main/libs/llamacppServe';
import { parseB12977PresetIni, REMOVED_B12977_PRESET_KEYS } from './helpers/fakeLlamaServerRouter';
import { GGUF_VALUE_TYPE, writeGgufV3File } from './helpers/ggufFixture';

const GIB = 1024 ** 3;
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-4090m-matrix-'));
  tempDirs.push(dir);
  return dir;
}

/** Windows AGC2F hardware: Intel iGPU (Vulkan0) + Dual RTX 4090M (14.2 GB / 15.8 GB free) + 64 GB RAM. */
const AGC2F_RUNTIME_CAPABILITIES: LlamaCppRuntimeCapabilities = {
  success: true,
  deviceProbeSucceeded: true,
  gpuDeviceCount: 3,
  backendKinds: ['vulkan', 'cuda'],
  devices: [
    { id: 'Vulkan0', name: 'Intel(R) Arc(TM) Graphics', backend: 'vulkan' },
    { id: 'CUDA0', name: 'NVIDIA GeForce RTX 4090 Laptop GPU', backend: 'cuda' },
    { id: 'CUDA1', name: 'NVIDIA GeForce RTX 4090 Laptop GPU', backend: 'cuda' },
    { id: 'CPU', name: 'Intel Core Ultra 9', backend: 'cpu' },
  ],
  supports: {
    moeCacheMib: true,
    moeCacheCpuShare: true,
    mlock: true,
  },
};

const AGC2F_NVIDIA_SNAPSHOT: NvidiaSmiSnapshot = {
  available: true,
  driverVersion: '580.42.01',
  gpus: [
    // Display GPU0: 14.2 GiB free / 16 GiB total
    {
      index: 0,
      name: 'NVIDIA GeForce RTX 4090 Laptop GPU',
      memoryTotalMiB: 16_384,
      memoryFreeMiB: 14_540,
      computeCapability: '8.9',
    },
    // Compute GPU1: 15.8 GiB free / 16 GiB total
    {
      index: 1,
      name: 'NVIDIA GeForce RTX 4090 Laptop GPU',
      memoryTotalMiB: 16_384,
      memoryFreeMiB: 16_179,
      computeCapability: '8.9',
    },
  ],
};

const AGC2F_SYSTEM_MEMORY: SystemMemorySnapshot = {
  available: true,
  totalMemoryMiB: 65_536,
  freeMemoryMiB: 52_000,
};

function createTargetModelFixtures(dir: string) {
  const qwen3 = writeGgufV3File(path.join(dir, 'Qwen3-30B-A3B.gguf'), {
    'general.architecture': { type: GGUF_VALUE_TYPE.String, value: 'qwen3moe' },
    'qwen3moe.block_count': { type: GGUF_VALUE_TYPE.Uint32, value: 48 },
    'qwen3moe.attention.head_count': { type: GGUF_VALUE_TYPE.Uint32, value: 32 },
    'qwen3moe.attention.head_count_kv': { type: GGUF_VALUE_TYPE.Uint32, value: 4 },
    'qwen3moe.attention.key_length': { type: GGUF_VALUE_TYPE.Uint32, value: 128 },
    'qwen3moe.attention.value_length': { type: GGUF_VALUE_TYPE.Uint32, value: 128 },
    'qwen3moe.expert_count': { type: GGUF_VALUE_TYPE.Uint32, value: 128 },
    'qwen3moe.expert_used_count': { type: GGUF_VALUE_TYPE.Uint32, value: 8 },
    'qwen3moe.context_length': { type: GGUF_VALUE_TYPE.Uint32, value: 131_072 },
  });

  const minicpm5 = writeGgufV3File(path.join(dir, 'MiniCPM5-15B-A2.5B.gguf'), {
    'general.architecture': { type: GGUF_VALUE_TYPE.String, value: 'minicpm' },
    'minicpm.block_count': { type: GGUF_VALUE_TYPE.Uint32, value: 40 },
    'minicpm.attention.head_count': { type: GGUF_VALUE_TYPE.Uint32, value: 24 },
    'minicpm.attention.head_count_kv': { type: GGUF_VALUE_TYPE.Uint32, value: 4 },
    'minicpm.attention.key_length': { type: GGUF_VALUE_TYPE.Uint32, value: 128 },
    'minicpm.expert_count': { type: GGUF_VALUE_TYPE.Uint32, value: 64 },
    'minicpm.expert_used_count': { type: GGUF_VALUE_TYPE.Uint32, value: 8 },
    'minicpm.context_length': { type: GGUF_VALUE_TYPE.Uint32, value: 131_072 },
  });

  const gemma4 = writeGgufV3File(path.join(dir, 'Gemma-4-26B-A4B.gguf'), {
    'general.architecture': { type: GGUF_VALUE_TYPE.String, value: 'gemma4' },
    'gemma4.block_count': { type: GGUF_VALUE_TYPE.Uint32, value: 46 },
    'gemma4.attention.head_count': { type: GGUF_VALUE_TYPE.Uint32, value: 16 },
    'gemma4.attention.head_count_kv': { type: GGUF_VALUE_TYPE.Uint32, value: 8 },
    'gemma4.attention.key_length': { type: GGUF_VALUE_TYPE.Uint32, value: 256 },
    'gemma4.expert_count': { type: GGUF_VALUE_TYPE.Uint32, value: 128 },
    'gemma4.expert_used_count': { type: GGUF_VALUE_TYPE.Uint32, value: 8 },
    'gemma4.context_length': { type: GGUF_VALUE_TYPE.Uint32, value: 131_072 },
  });
  const gemma4Mmproj = writeGgufV3File(path.join(dir, 'mmproj-Gemma-4-26B-BF16.gguf'), {
    'general.architecture': { type: GGUF_VALUE_TYPE.String, value: 'clip' },
  });

  const glm47Flash = writeGgufV3File(path.join(dir, 'GLM-4.7-Flash.gguf'), {
    'general.architecture': { type: GGUF_VALUE_TYPE.String, value: 'glm4' },
    'glm4.block_count': { type: GGUF_VALUE_TYPE.Uint32, value: 40 },
    'glm4.attention.head_count': { type: GGUF_VALUE_TYPE.Uint32, value: 32 },
    'glm4.attention.head_count_kv': { type: GGUF_VALUE_TYPE.Uint32, value: 2 },
    'glm4.attention.key_length': { type: GGUF_VALUE_TYPE.Uint32, value: 128 },
    'glm4.context_length': { type: GGUF_VALUE_TYPE.Uint32, value: 131_072 },
  });

  return { qwen3, minicpm5, gemma4, gemma4Mmproj, glm47Flash };
}

describe('Dual RTX 4090M (2x16GB) + 64GB RAM + Intel iGPU placement matrix', () => {
  test('sets CUDA_DEVICE_ORDER=PCI_BUS_ID, prepends win32 PATH, and uses b12977 CLI checkpoint-min-step', () => {
    const exePath =
      'C:\\Users\\demo\\AppData\\Local\\ZhiYuanAgent\\runtimes\\current\\build\\bin\\llama-server.exe';
    const env = buildLlamaCppServeEnv({ PATH: 'C:\\Windows\\System32' }, exePath, 'win32');
    expect(env.CUDA_DEVICE_ORDER).toBe('PCI_BUS_ID');
    expect(
      env.PATH?.startsWith(
        'C:\\Users\\demo\\AppData\\Local\\ZhiYuanAgent\\runtimes\\current\\build\\bin;',
      ),
    ).toBe(true);

    const cliArgs = buildLlamaServerArgs(
      { checkpointEveryNt: '16384', modelsMax: '2', mlock: true, noMmap: false },
      'C:\\models',
      'C:\\preset.ini',
    );
    expect(cliArgs).toContain('--checkpoint-min-step');
    expect(cliArgs).toContain('16384');
    expect(cliArgs).not.toContain('--checkpoint-every-n-tokens');
  });

  test('reads real binary GGUF v3 KV/MoE metadata, excludes Vulkan0, orders asymmetric 4090M VRAM, and assigns moe-cache-mib only to overflowing sparse MoE', async () => {
    const dir = createTempDir();
    const fixtures = createTargetModelFixtures(dir);

    // 1. Verify real binary GGUF v3 parsing for all 4 models.
    const qwenMeta = readGgufPlacementMetadata(fixtures.qwen3.filePath, 'q8_0', 'q8_0');
    expect(qwenMeta).toMatchObject({ blockCount: 48, expertCount: 128, expertUsedCount: 8 });
    expect(qwenMeta.kvBytesPerToken).toBeGreaterThan(0);

    const glmMeta = readGgufPlacementMetadata(fixtures.glm47Flash.filePath);
    expect(glmMeta.blockCount).toBe(40);
    expect(glmMeta.expertCount).toBeUndefined();

    // 2. Sparse MoE fitting in single freer GPU1 (MiniCPM5 10 GiB @ 32k ctx -> CUDA1, Vulkan0 excluded).
    const minicpmFit = await planLlamaCppModelGpuPlacement({
      launchInput: {
        model: 'MiniCPM5-15B-A2.5B',
        modelPath: fixtures.minicpm5.filePath,
        options: { ctxSize: 32_768 },
      },
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: AGC2F_RUNTIME_CAPABILITIES,
      nvidiaSnapshot: AGC2F_NVIDIA_SNAPSHOT,
      systemMemorySnapshot: AGC2F_SYSTEM_MEMORY,
      memoryPolicy: LlamaCppMemoryPolicy.Auto,
      modelSizeBytes: 10 * GIB,
    });
    expect(minicpmFit.success).toBe(true);
    if (!minicpmFit.success) return;
    expect(minicpmFit.mode).toBe(LlamaCppModelGpuPlacementMode.Auto);
    expect(minicpmFit.input.options?.device).toBe('CUDA1');
    expect(minicpmFit.input.options?.device).not.toContain('Vulkan0');
    expect(minicpmFit.input.options?.gpuLayers).toBe('auto');
    expect(minicpmFit.input.options?.tensorSplit).toBeUndefined();

    // 3. Overflowing sparse MoE models (Qwen3-30B-A3B Q8 ~32 GiB & Gemma-4-26B-A4B + mmproj ~31.2 GiB)
    //    -> both GPUs selected in asymmetric free-VRAM order (CUDA1,CUDA0), Vulkan0 excluded, moeCacheMib > 0.
    const qwenOverflow = await planLlamaCppModelGpuPlacement({
      launchInput: {
        model: 'Qwen3-30B-A3B',
        modelPath: fixtures.qwen3.filePath,
        options: { ctxSize: 32_768 },
      },
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: AGC2F_RUNTIME_CAPABILITIES,
      nvidiaSnapshot: AGC2F_NVIDIA_SNAPSHOT,
      systemMemorySnapshot: AGC2F_SYSTEM_MEMORY,
      memoryPolicy: LlamaCppMemoryPolicy.Auto,
      modelSizeBytes: 32 * GIB,
      cacheTypeK: 'q8_0',
      cacheTypeV: 'q8_0',
    });
    expect(qwenOverflow.success).toBe(true);
    if (!qwenOverflow.success) return;
    expect(qwenOverflow.input.options?.device).toBe('CUDA1,CUDA0');
    expect(qwenOverflow.input.options?.gpuLayers).toBe('auto');
    expect(qwenOverflow.input.options?.moeCacheMib).toBeGreaterThan(0);

    const gemmaOverflow = await planLlamaCppModelGpuPlacement({
      launchInput: {
        model: 'Gemma-4-26B-A4B',
        modelPath: fixtures.gemma4.filePath,
        mmprojPath: fixtures.gemma4Mmproj.filePath,
        options: { ctxSize: 32_768 },
      },
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: AGC2F_RUNTIME_CAPABILITIES,
      nvidiaSnapshot: AGC2F_NVIDIA_SNAPSHOT,
      systemMemorySnapshot: AGC2F_SYSTEM_MEMORY,
      memoryPolicy: LlamaCppMemoryPolicy.Auto,
      modelSizeBytes: 30 * GIB,
      mmprojSizeBytes: Math.round(1.2 * GIB),
      cacheTypeK: 'q8_0',
      cacheTypeV: 'q8_0',
    });
    expect(gemmaOverflow.success).toBe(true);
    if (!gemmaOverflow.success) return;
    expect(gemmaOverflow.input.options?.device).toBe('CUDA1,CUDA0');
    expect(gemmaOverflow.input.options?.moeCacheMib).toBeGreaterThan(0);

    // 4. Dense GLM-4.7-Flash: moeCacheMib omitted when global unset, forced to 0 when globalMoeCacheMib > 0.
    const glmAuto = await planLlamaCppModelGpuPlacement({
      launchInput: {
        model: 'GLM-4.7-Flash',
        modelPath: fixtures.glm47Flash.filePath,
        options: { ctxSize: 32_768 },
      },
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: AGC2F_RUNTIME_CAPABILITIES,
      nvidiaSnapshot: AGC2F_NVIDIA_SNAPSHOT,
      systemMemorySnapshot: AGC2F_SYSTEM_MEMORY,
      memoryPolicy: LlamaCppMemoryPolicy.Auto,
      modelSizeBytes: 20 * GIB,
    });
    expect(glmAuto.success).toBe(true);
    if (!glmAuto.success) return;
    expect(glmAuto.input.options?.device).toBe('CUDA1,CUDA0');
    expect(glmAuto.input.options?.moeCacheMib).toBeUndefined();

    const glmGuarded = await planLlamaCppModelGpuPlacement({
      launchInput: {
        model: 'GLM-4.7-Flash',
        modelPath: fixtures.glm47Flash.filePath,
        options: { ctxSize: 32_768 },
      },
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: AGC2F_RUNTIME_CAPABILITIES,
      nvidiaSnapshot: AGC2F_NVIDIA_SNAPSHOT,
      systemMemorySnapshot: AGC2F_SYSTEM_MEMORY,
      memoryPolicy: LlamaCppMemoryPolicy.Auto,
      modelSizeBytes: 20 * GIB,
      globalMoeCacheMib: 4096,
    });
    expect(glmGuarded.success).toBe(true);
    if (!glmGuarded.success) return;
    expect(glmGuarded.input.options?.moeCacheMib).toBe(0);

    // 5. Manual memoryPolicy admission: succeeds within budget, rejects oversized ctxSize / budget.
    const manualAdmitted = await planLlamaCppModelGpuPlacement({
      launchInput: {
        model: 'Qwen3-30B-A3B',
        modelPath: fixtures.qwen3.filePath,
        options: {
          ctxSize: 32_768,
          device: 'CUDA0,CUDA1',
          splitMode: 'layer',
          tensorSplit: '14.2,15.8',
        },
      },
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: AGC2F_RUNTIME_CAPABILITIES,
      nvidiaSnapshot: AGC2F_NVIDIA_SNAPSHOT,
      systemMemorySnapshot: AGC2F_SYSTEM_MEMORY,
      memoryPolicy: LlamaCppMemoryPolicy.Manual,
      memoryBudgetPercent: 50,
      modelSizeBytes: 32 * GIB,
    });
    expect(manualAdmitted.success).toBe(true);
    if (manualAdmitted.success) {
      expect(manualAdmitted.mode).toBe(LlamaCppModelGpuPlacementMode.Explicit);
      expect(manualAdmitted.input.options?.tensorSplit).toBe('14.2,15.8');
    }

    const manualRejected = await planLlamaCppModelGpuPlacement({
      launchInput: {
        model: 'Gemma-4-26B-A4B',
        modelPath: fixtures.gemma4.filePath,
        options: { ctxSize: 131_072 },
      },
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCapabilities: AGC2F_RUNTIME_CAPABILITIES,
      nvidiaSnapshot: AGC2F_NVIDIA_SNAPSHOT,
      systemMemorySnapshot: AGC2F_SYSTEM_MEMORY,
      memoryPolicy: LlamaCppMemoryPolicy.Manual,
      memoryBudgetPercent: 10,
      modelSizeBytes: 38 * GIB,
    });
    expect(manualRejected.success).toBe(false);
    if (!manualRejected.success) {
      expect(manualRejected.reason).toBe(LlamaCppModelLoadFailureReason.SystemMemoryInsufficient);
    }

    // 6. Full preset.ini serialization passes strict b12977 INI validation (ZERO removed legacy keys).
    const presetPath = path.join(dir, 'router-preset.ini');
    const globalConfig: LlamaCppServiceConfig = {
      ctxSize: '32768',
      flashAttn: 'on',
      cacheTypeK: 'q8_0',
      cacheTypeV: 'q8_0',
      noMmap: false,
      mlock: true,
      jinja: 'on',
    };
    writeLlamaCppRouterPresetGlobalSection({ presetPath, config: globalConfig });

    for (const placed of [
      minicpmFit.input,
      qwenOverflow.input,
      gemmaOverflow.input,
      glmGuarded.input,
    ]) {
      upsertLlamaCppRouterModelPresetSection({
        presetPath,
        modelName: placed.model,
        modelPath: placed.modelPath!,
        mmprojPath: placed.mmprojPath,
        options: placed.options,
      });
    }

    const rawIni = fs.readFileSync(presetPath, 'utf8');
    const parsed = parseB12977PresetIni(rawIni);
    expect(parsed.sections['*']?.['load-mode']).toBe('mmap+mlock');
    expect(parsed.sections['Gemma-4-26B-A4B']?.mmproj).toBe(fixtures.gemma4Mmproj.filePath);
    expect(Number(parsed.sections['Qwen3-30B-A3B']?.['moe-cache-mib'])).toBeGreaterThan(0);
    expect(parsed.sections['GLM-4.7-Flash']?.['moe-cache-mib']).toBe('0');

    for (const section of Object.values(parsed.sections)) {
      for (const removedKey of REMOVED_B12977_PRESET_KEYS) {
        expect(section[removedKey]).toBeUndefined();
      }
    }

    // Confirm modelLaunchOptionsToPreset maps mmap boolean to load-mode and never emits legacy keys.
    expect(modelLaunchOptionsToPreset({ mmap: false })).toEqual({ 'load-mode': 'none' });
    expect(() => parseB12977PresetIni('[*]\nno-mmap = true\n')).toThrow(
      /Removed b12977 preset key/,
    );
    expect(() => parseB12977PresetIni('[*]\ncheckpoint-every-n-tokens = 8192\n')).toThrow(
      /Removed b12977 preset key/,
    );
  });
});
