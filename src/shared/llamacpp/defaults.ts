import type { NvidiaSmiSnapshot } from '../hardware';
import { LlamaCppMemoryPolicy, LlamaCppOrchestrator } from './constants';
import { LlamaCppKvCacheType } from './kvCacheTypes';
import type { LlamaCppServiceConfig } from './types';

const LLAMACPP_DEFAULT_CONTEXT_HIGH_VRAM_MIB = 20 * 1024;
const LLAMACPP_CACHE_RAM_HIGH_HOST_MIB = 60 * 1024;
const LLAMACPP_CACHE_RAM_MID_HOST_MIB = 28 * 1024;

export const DEFAULT_LLAMACPP_SERVICE_CONFIG: LlamaCppServiceConfig = {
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
};

export interface AutomaticLlamaCppContextOptions {
  platform?: string;
  totalMemoryMiB?: number;
}

export function resolveAutomaticLlamaCppContextSize(
  snapshot: NvidiaSmiSnapshot | null | undefined,
  options?: AutomaticLlamaCppContextOptions,
): string {
  const totalVramMiB = snapshot?.available
    ? snapshot.gpus.reduce((sum, gpu) => sum + gpu.memoryTotalMiB, 0)
    : 0;
  if (totalVramMiB >= LLAMACPP_DEFAULT_CONTEXT_HIGH_VRAM_MIB) return '32768';

  if (options?.totalMemoryMiB !== undefined && options.totalMemoryMiB >= 24 * 1024) {
    return '32768';
  }

  const platform =
    options?.platform ?? (typeof process !== 'undefined' ? process.platform : undefined);
  if (platform === 'darwin') {
    if (options?.totalMemoryMiB !== undefined && options.totalMemoryMiB < 24 * 1024) {
      return '8192';
    }
    return '32768';
  }

  return '8192';
}

export function resolveAutomaticLlamaCppCacheRamMiB(totalMemoryMiB?: number): string {
  if (totalMemoryMiB !== undefined && totalMemoryMiB >= LLAMACPP_CACHE_RAM_HIGH_HOST_MIB) {
    return '16384';
  }
  if (totalMemoryMiB !== undefined && totalMemoryMiB >= LLAMACPP_CACHE_RAM_MID_HOST_MIB) {
    return '8192';
  }
  return '4096';
}

export function resolveAutomaticLlamaCppThreads(logicalCpuCount?: number): string | undefined {
  if (logicalCpuCount === undefined || !Number.isFinite(logicalCpuCount) || logicalCpuCount <= 0) {
    return undefined;
  }
  const logical = Math.floor(logicalCpuCount);
  // Physical-core heuristic capped at 12 to avoid SMT/E-core thrash during hybrid MoE CPU offload.
  return String(Math.min(logical, Math.max(4, Math.min(Math.floor(logical / 2), 12))));
}

export function applyAutomaticLlamaCppServiceDefaults(
  config: LlamaCppServiceConfig,
  input: {
    nvidiaSnapshot?: NvidiaSmiSnapshot | null;
    platform?: string;
    totalMemoryMiB?: number;
    logicalCpuCount?: number;
  } = {},
): LlamaCppServiceConfig {
  const hasNvidiaGpu = Boolean(
    input.nvidiaSnapshot?.available && input.nvidiaSnapshot.gpus.length > 0,
  );
  const autoThreads = !config.threads?.trim()
    ? resolveAutomaticLlamaCppThreads(input.logicalCpuCount)
    : undefined;
  return {
    ...config,
    ...(config.ctxSize?.trim()
      ? {}
      : {
          ctxSize: resolveAutomaticLlamaCppContextSize(input.nvidiaSnapshot, {
            platform: input.platform,
            totalMemoryMiB: input.totalMemoryMiB,
          }),
        }),
    ...(!config.cacheRam?.trim() && input.totalMemoryMiB !== undefined
      ? { cacheRam: resolveAutomaticLlamaCppCacheRamMiB(input.totalMemoryMiB) }
      : {}),
    ...(autoThreads ? { threads: autoThreads } : {}),
    ...(hasNvidiaGpu && !config.flashAttn?.trim() ? { flashAttn: 'on' as const } : {}),
    // Keep q8_0 as the NVIDIA default for universal CUDA compatibility and accuracy;
    // f8_e4m3 (0.5 BPV) is available via explicit cacheTypeK/cacheTypeV on sm_89+ GPUs.
    ...(hasNvidiaGpu && !config.cacheTypeK?.trim() ? { cacheTypeK: LlamaCppKvCacheType.Q8_0 } : {}),
    ...(hasNvidiaGpu && !config.cacheTypeV?.trim() ? { cacheTypeV: LlamaCppKvCacheType.Q8_0 } : {}),
    ...(hasNvidiaGpu && !config.jinja?.trim() ? { jinja: 'on' as const } : {}),
  };
}
