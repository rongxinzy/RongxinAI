import { describe, expect, test } from 'vitest';

import {
  estimateKvBytesPerTokenFromGgufShape,
  resolveGgufKvCacheShapeFromMetadata,
} from './ggufKvCacheEstimate';
import { LlamaCppKvCacheType } from './kvCacheTypes';

describe('ggufKvCacheEstimate', () => {
  test('derives exact F16 and quantized K+V bytes per token from llama-shaped metadata', () => {
    const metadata = new Map<string, unknown>([
      ['general.architecture', 'llama'],
      ['llama.block_count', 32],
      ['llama.attention.head_count_kv', 8],
      ['llama.attention.head_count', 32],
      ['llama.embedding_length', 4096],
    ]);
    const shape = resolveGgufKvCacheShapeFromMetadata(metadata);
    expect(shape).toEqual({ nLayer: 32, nHeadKv: 8, headDim: 128 });
    // F16 K+V = 4 * 32 * 8 * 128 = 131,072 bytes/token (128 KiB/token)
    const f16Bytes = estimateKvBytesPerTokenFromGgufShape({
      shape: shape!,
      cacheTypeK: LlamaCppKvCacheType.F16,
      cacheTypeV: LlamaCppKvCacheType.F16,
    });
    expect(f16Bytes).toBe(131_072);

    const q8Bytes = estimateKvBytesPerTokenFromGgufShape({
      shape: shape!,
      cacheTypeK: LlamaCppKvCacheType.Q8_0,
      cacheTypeV: LlamaCppKvCacheType.Q8_0,
    });
    // 131,072 * (8.5 / 16) = 69,632
    expect(q8Bytes).toBe(69_632);

    // Parallel slots scale linearly when explicitly requested
    expect(
      estimateKvBytesPerTokenFromGgufShape({
        shape: shape!,
        cacheTypeK: LlamaCppKvCacheType.F16,
        cacheTypeV: LlamaCppKvCacheType.F16,
        parallel: 2,
      }),
    ).toBe(262_144);
  });

  test('supports asymmetric key_length and value_length dims', () => {
    const metadata = new Map<string, unknown>([
      ['general.architecture', 'deepseek2'],
      ['deepseek2.block_count', 40],
      ['deepseek2.attention.head_count_kv', 4],
      ['deepseek2.attention.key_length', 192],
      ['deepseek2.attention.value_length', 128],
    ]);
    const shape = resolveGgufKvCacheShapeFromMetadata(metadata);
    expect(shape).toEqual({ nLayer: 40, nHeadKv: 4, headDim: 192, valueHeadDim: 128 });
    // 2 * 40 * 4 * (192 + 128) = 102,400
    expect(
      estimateKvBytesPerTokenFromGgufShape({
        shape: shape!,
        cacheTypeK: LlamaCppKvCacheType.F16,
        cacheTypeV: LlamaCppKvCacheType.F16,
      }),
    ).toBe(102_400);
  });
});
