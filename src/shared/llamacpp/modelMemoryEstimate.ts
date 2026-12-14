import { estimateLlamaCppKvBytesPerToken } from './kvCacheTypes';

export const LLAMACPP_MEMORY_ESTIMATE_MIB = 1024 * 1024;

export type LlamaCppModelMemoryEstimate = {
  estimatedVramMiB: number;
  estimatedSystemMemoryMiB: number;
};

export type LlamaCppModelMemoryEstimateInput = {
  modelSizeBytes?: number;
  mmprojBytes?: number;
  contextSize?: number;
  parallel?: number;
  cacheTypeK?: string;
  cacheTypeV?: string;
  /** When set, overrides heuristic KV/token (e.g. from GGUF metadata). */
  kvBytesPerToken?: number;
  /** Weight fraction resident on GPU (0–1); defaults to 1.0 for full-GPU fit. */
  gpuWeightFraction?: number;
};

/**
 * Estimates GGUF memory requirements before the runtime reports actual usage.
 * Assumes full GPU weight residency by default (gpuWeightFraction = 1) so
 * multi-GPU and fit checks do not silently under-provision VRAM.
 */
export function estimateLlamaCppModelMemory(
  input: LlamaCppModelMemoryEstimateInput,
): LlamaCppModelMemoryEstimate | undefined {
  if (
    !input.modelSizeBytes ||
    !Number.isFinite(input.modelSizeBytes) ||
    input.modelSizeBytes <= 0
  ) {
    return undefined;
  }

  const modelSizeMiB = input.modelSizeBytes / LLAMACPP_MEMORY_ESTIMATE_MIB;
  const mmprojMiB =
    typeof input.mmprojBytes === 'number' &&
    Number.isFinite(input.mmprojBytes) &&
    input.mmprojBytes > 0
      ? input.mmprojBytes / LLAMACPP_MEMORY_ESTIMATE_MIB
      : 0;
  const totalWeightMiB = modelSizeMiB + mmprojMiB;
  const contextTokens = Math.max(0, input.contextSize ?? 0);
  const slots =
    typeof input.parallel === 'number' && Number.isFinite(input.parallel) && input.parallel > 1
      ? Math.trunc(input.parallel)
      : 1;
  const kvBytesPerToken =
    input.kvBytesPerToken && input.kvBytesPerToken > 0
      ? input.kvBytesPerToken
      : estimateLlamaCppKvBytesPerToken({
          modelSizeBytes: input.modelSizeBytes,
          cacheTypeK: input.cacheTypeK,
          cacheTypeV: input.cacheTypeV,
        });
  const kvCacheMiB = (contextTokens * slots * kvBytesPerToken) / LLAMACPP_MEMORY_ESTIMATE_MIB;
  const runtimeBufferMiB = Math.max(128, Math.round(totalWeightMiB * 0.03 + contextTokens / 512));
  const gpuWeightFraction = clampFraction(input.gpuWeightFraction ?? 1);

  const estimatedVramMiB = Math.ceil(
    totalWeightMiB * gpuWeightFraction + kvCacheMiB + runtimeBufferMiB,
  );
  const estimatedSystemMemoryMiB = Math.ceil(
    totalWeightMiB * (1 - gpuWeightFraction * 0.65) + kvCacheMiB * 0.15 + runtimeBufferMiB * 1.2,
  );

  return {
    estimatedVramMiB,
    estimatedSystemMemoryMiB,
  };
}

export function estimateRequiredLlamaCppModelVramMiB(
  input: LlamaCppModelMemoryEstimateInput,
): number {
  return estimateLlamaCppModelMemory(input)?.estimatedVramMiB ?? 0;
}

function clampFraction(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
}
