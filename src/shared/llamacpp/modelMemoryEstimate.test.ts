import { expect, test } from 'vitest';

import { LlamaCppKvCacheType } from './kvCacheTypes';
import {
  estimateLlamaCppModelMemory,
  estimateRequiredLlamaCppModelVramMiB,
  LLAMACPP_MEMORY_ESTIMATE_MIB,
} from './modelMemoryEstimate';

test('estimates VRAM with KV cache scaling from context and quantization', () => {
  const modelSizeBytes = 4_000 * LLAMACPP_MEMORY_ESTIMATE_MIB;
  const f16 = estimateLlamaCppModelMemory({
    modelSizeBytes,
    contextSize: 32_768,
    cacheTypeK: LlamaCppKvCacheType.F16,
    cacheTypeV: LlamaCppKvCacheType.F16,
  });
  const q8 = estimateLlamaCppModelMemory({
    modelSizeBytes,
    contextSize: 32_768,
    cacheTypeK: LlamaCppKvCacheType.Q8_0,
    cacheTypeV: LlamaCppKvCacheType.Q8_0,
  });

  expect(f16).toBeDefined();
  expect(q8).toBeDefined();
  // Full GPU weights (4000 MiB) + ~4096 MiB F16 KV + runtime buffer
  expect(f16!.estimatedVramMiB).toBeGreaterThan(8_000);
  expect(q8!.estimatedVramMiB).toBeLessThan(f16!.estimatedVramMiB);
  expect(q8!.estimatedVramMiB).toBeGreaterThan(6_000);
});

test('includes mmprojBytes and parallel slots without under-counting GPU weights', () => {
  const modelSizeBytes = 12_000 * LLAMACPP_MEMORY_ESTIMATE_MIB;
  const base = estimateLlamaCppModelMemory({
    modelSizeBytes,
    contextSize: 32_768,
    cacheTypeK: LlamaCppKvCacheType.Q8_0,
    cacheTypeV: LlamaCppKvCacheType.Q8_0,
  })!;
  // 12 GiB weights + ~3.8 GiB Q8_0 KV exceeds a single 16 GiB 4090M (~16384 MiB)
  expect(base.estimatedVramMiB).toBeGreaterThan(15_000);

  const withVision = estimateLlamaCppModelMemory({
    modelSizeBytes,
    mmprojBytes: 1_000 * LLAMACPP_MEMORY_ESTIMATE_MIB,
    contextSize: 32_768,
    cacheTypeK: LlamaCppKvCacheType.Q8_0,
    cacheTypeV: LlamaCppKvCacheType.Q8_0,
  })!;
  expect(withVision.estimatedVramMiB).toBeGreaterThanOrEqual(base.estimatedVramMiB + 1_000);

  const withParallel2 = estimateLlamaCppModelMemory({
    modelSizeBytes,
    contextSize: 32_768,
    parallel: 2,
    cacheTypeK: LlamaCppKvCacheType.Q8_0,
    cacheTypeV: LlamaCppKvCacheType.Q8_0,
  })!;
  expect(withParallel2.estimatedVramMiB).toBeGreaterThan(base.estimatedVramMiB + 2_000);
});

test('estimateRequiredLlamaCppModelVramMiB grows with context length', () => {
  const modelSizeBytes = 8_000 * LLAMACPP_MEMORY_ESTIMATE_MIB;
  const smallCtx = estimateRequiredLlamaCppModelVramMiB({
    modelSizeBytes,
    contextSize: 4_096,
    cacheTypeK: LlamaCppKvCacheType.Q8_0,
    cacheTypeV: LlamaCppKvCacheType.Q8_0,
  });
  const largeCtx = estimateRequiredLlamaCppModelVramMiB({
    modelSizeBytes,
    contextSize: 32_768,
    cacheTypeK: LlamaCppKvCacheType.Q8_0,
    cacheTypeV: LlamaCppKvCacheType.Q8_0,
  });
  expect(largeCtx).toBeGreaterThan(smallCtx);
});

test('reserves runtime buffers and rejects missing model size', () => {
  expect(
    estimateLlamaCppModelMemory({
      modelSizeBytes: 1_000 * LLAMACPP_MEMORY_ESTIMATE_MIB,
      contextSize: 0,
    })?.estimatedVramMiB,
  ).toBeGreaterThan(900);
  expect(estimateLlamaCppModelMemory({ contextSize: 4_096 })).toBeUndefined();
});
