import { describe, expect, test } from 'vitest';

import {
  estimateLlamaCppKvBytesPerToken,
  LlamaCppKvCacheType,
  normalizeLlamaCppKvCacheType,
  resolveLlamaCppKvCacheBpvFactor,
  resolveLlamaCppKvTypeBpvFactor,
} from './kvCacheTypes';

const GIB = 1024 ** 3;

describe('kvCacheTypes', () => {
  test('calibrates F16 heuristic KV bytes/token at 128 KiB/token for a 4 GiB 7-8B Q4 model', () => {
    const bytes = estimateLlamaCppKvBytesPerToken({
      modelSizeBytes: 4 * GIB,
      cacheTypeK: LlamaCppKvCacheType.F16,
      cacheTypeV: LlamaCppKvCacheType.F16,
    });
    expect(bytes).toBe(128 * 1024);
  });

  test('scales sub-linearly for 16 GiB (32B class) and discounts quantized KV cache', () => {
    const f16 = estimateLlamaCppKvBytesPerToken({
      modelSizeBytes: 16 * GIB,
      cacheTypeK: LlamaCppKvCacheType.F16,
      cacheTypeV: LlamaCppKvCacheType.F16,
    });
    expect(f16).toBe(256 * 1024);

    const q8 = estimateLlamaCppKvBytesPerToken({
      modelSizeBytes: 16 * GIB,
      cacheTypeK: LlamaCppKvCacheType.Q8_0,
      cacheTypeV: LlamaCppKvCacheType.Q8_0,
    });
    expect(q8).toBe(Math.round(256 * 1024 * resolveLlamaCppKvCacheBpvFactor('q8_0', 'q8_0')));
    expect(q8).toBeLessThan(f16);
  });

  test('supports llama.cpp b12977 OCP FP8 KV cache type f8_e4m3 with 0.5 BPV factor', () => {
    expect(LlamaCppKvCacheType.F8E4M3).toBe('f8_e4m3');
    expect(normalizeLlamaCppKvCacheType('F8_E4M3')).toBe(LlamaCppKvCacheType.F8E4M3);
    expect(resolveLlamaCppKvTypeBpvFactor(LlamaCppKvCacheType.F8E4M3)).toBe(0.5);
    expect(
      resolveLlamaCppKvCacheBpvFactor(LlamaCppKvCacheType.F8E4M3, LlamaCppKvCacheType.F8E4M3),
    ).toBe(0.5);

    const f16 = estimateLlamaCppKvBytesPerToken({
      modelSizeBytes: 16 * GIB,
      cacheTypeK: LlamaCppKvCacheType.F16,
      cacheTypeV: LlamaCppKvCacheType.F16,
    });
    const q8 = estimateLlamaCppKvBytesPerToken({
      modelSizeBytes: 16 * GIB,
      cacheTypeK: LlamaCppKvCacheType.Q8_0,
      cacheTypeV: LlamaCppKvCacheType.Q8_0,
    });
    const fp8 = estimateLlamaCppKvBytesPerToken({
      modelSizeBytes: 16 * GIB,
      cacheTypeK: LlamaCppKvCacheType.F8E4M3,
      cacheTypeV: LlamaCppKvCacheType.F8E4M3,
    });
    expect(fp8).toBe(f16 / 2);
    expect(fp8).toBeLessThan(q8);
  });
});
