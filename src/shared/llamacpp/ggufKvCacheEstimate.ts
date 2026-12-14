import { LlamaCppKvCacheType, resolveLlamaCppKvTypeBpvFactor } from './kvCacheTypes';

export type GgufKvCacheShape = {
  nLayer: number;
  nHeadKv: number;
  headDim: number;
  valueHeadDim?: number;
  contextTrainFull?: number;
};

export function estimateKvBytesPerTokenFromGgufShape(input: {
  shape: GgufKvCacheShape;
  cacheTypeK?: string;
  cacheTypeV?: string;
  parallel?: number;
}): number {
  const { nLayer, nHeadKv, headDim } = input.shape;
  const valueHeadDim = input.shape.valueHeadDim ?? headDim;
  if (nLayer <= 0 || nHeadKv <= 0 || headDim <= 0 || valueHeadDim <= 0) {
    return 0;
  }
  const slots =
    typeof input.parallel === 'number' && Number.isFinite(input.parallel) && input.parallel > 1
      ? Math.trunc(input.parallel)
      : 1;
  // Each token stores both K and V tensors at 2 bytes/element for F16 baseline (4 bytes combined for symmetric dims).
  const keyBytes =
    2 * nLayer * nHeadKv * headDim * resolveLlamaCppKvTypeBpvFactor(input.cacheTypeK);
  const valueBytes =
    2 * nLayer * nHeadKv * valueHeadDim * resolveLlamaCppKvTypeBpvFactor(input.cacheTypeV);
  return Math.max(16, Math.round((keyBytes + valueBytes) * slots));
}

export function resolveGgufKvCacheShapeFromMetadata(
  metadata: ReadonlyMap<string, unknown>,
): GgufKvCacheShape | undefined {
  const architecture = metadata.get('general.architecture');
  if (typeof architecture !== 'string' || !architecture.trim()) return undefined;

  const prefix = architecture.trim();
  const nLayer = readMetadataUInt(metadata, `${prefix}.block_count`);
  const nHeadKv =
    readMetadataUInt(metadata, `${prefix}.attention.head_count_kv`) ??
    readMetadataUInt(metadata, `${prefix}.attention.head_count`);
  const embeddingLength = readMetadataUInt(metadata, `${prefix}.embedding_length`);
  const nHead = readMetadataUInt(metadata, `${prefix}.attention.head_count`);
  const keyLength = readMetadataUInt(metadata, `${prefix}.attention.key_length`);
  const valueLength = readMetadataUInt(metadata, `${prefix}.attention.value_length`);
  const headDim =
    keyLength ??
    (embeddingLength && nHead && nHead > 0 ? Math.round(embeddingLength / nHead) : undefined);

  if (!nLayer || !nHeadKv || !headDim) return undefined;

  const contextTrainFull =
    readMetadataUInt(metadata, `${prefix}.context_length`) ??
    readMetadataUInt(metadata, 'llama.context_length');

  return {
    nLayer,
    nHeadKv,
    headDim,
    ...(valueLength && valueLength !== headDim ? { valueHeadDim: valueLength } : {}),
    ...(contextTrainFull ? { contextTrainFull } : {}),
  };
}

function readMetadataUInt(metadata: ReadonlyMap<string, unknown>, key: string): number | undefined {
  const value = metadata.get(key);
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.trunc(value);
  }
  if (typeof value === 'bigint' && value > 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(value);
  }
  return undefined;
}

export function mergeGgufAndHeuristicKvBytesPerToken(input: {
  ggufBytesPerToken?: number;
  heuristicBytesPerToken: number;
}): number {
  if (input.ggufBytesPerToken && input.ggufBytesPerToken > 0) {
    return input.ggufBytesPerToken;
  }
  return input.heuristicBytesPerToken;
}

export { LlamaCppKvCacheType };
