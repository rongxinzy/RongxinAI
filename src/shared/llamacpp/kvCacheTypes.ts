export const LlamaCppKvCacheType = {
  F32: 'f32',
  F16: 'f16',
  Bf16: 'bf16',
  F8E4M3: 'f8_e4m3',
  Q8_0: 'q8_0',
  Q4_0: 'q4_0',
  Q4_1: 'q4_1',
  Iq4Nl: 'iq4_nl',
  Q5_0: 'q5_0',
  Q5_1: 'q5_1',
} as const;

export type LlamaCppKvCacheType = (typeof LlamaCppKvCacheType)[keyof typeof LlamaCppKvCacheType];

/** Relative KV footprint versus f16/f16 (16 BPV baseline in llama.cpp docs). */
const KV_TYPE_BPV_FACTOR: Record<LlamaCppKvCacheType, number> = {
  [LlamaCppKvCacheType.F32]: 2,
  [LlamaCppKvCacheType.F16]: 1,
  [LlamaCppKvCacheType.Bf16]: 1,
  [LlamaCppKvCacheType.F8E4M3]: 0.5,
  [LlamaCppKvCacheType.Q8_0]: 8.5 / 16,
  [LlamaCppKvCacheType.Q4_0]: 4.75 / 16,
  [LlamaCppKvCacheType.Q4_1]: 5.5 / 16,
  [LlamaCppKvCacheType.Iq4Nl]: 4.75 / 16,
  [LlamaCppKvCacheType.Q5_0]: 5 / 16,
  [LlamaCppKvCacheType.Q5_1]: 6 / 16,
};

export function normalizeLlamaCppKvCacheType(value: string | undefined): LlamaCppKvCacheType {
  const normalized = value?.trim().toLowerCase();
  if (normalized && normalized in KV_TYPE_BPV_FACTOR) {
    return normalized as LlamaCppKvCacheType;
  }
  return LlamaCppKvCacheType.F16;
}

export function resolveLlamaCppKvTypeBpvFactor(cacheType: string | undefined): number {
  return KV_TYPE_BPV_FACTOR[normalizeLlamaCppKvCacheType(cacheType)];
}

export function resolveLlamaCppKvCacheBpvFactor(
  cacheTypeK: string | undefined,
  cacheTypeV: string | undefined,
): number {
  return (
    (resolveLlamaCppKvTypeBpvFactor(cacheTypeK) + resolveLlamaCppKvTypeBpvFactor(cacheTypeV)) / 2
  );
}

const KIB = 1024;

/**
 * Heuristic bytes/token for KV cache at f16/f16, scaled sub-linearly from GGUF
 * size (GQA models grow roughly with sqrt of parameter size).
 * Calibrated so a ~4 GiB Q4 7–8B class model lands at 128 KiB/token (131,072 B/token).
 */
export function estimateLlamaCppKvBytesPerToken(input: {
  modelSizeBytes: number;
  cacheTypeK?: string;
  cacheTypeV?: string;
}): number {
  const modelGiB = Math.max(0, input.modelSizeBytes / 1024 ** 3);
  const f16KiBPerToken = Math.max(
    48,
    Math.min(512, Math.round(128 * Math.max(0.5, Math.sqrt(modelGiB / 4)))),
  );
  const f16BytesPerToken = f16KiBPerToken * KIB;
  return Math.max(
    16,
    Math.round(
      f16BytesPerToken * resolveLlamaCppKvCacheBpvFactor(input.cacheTypeK, input.cacheTypeV),
    ),
  );
}
