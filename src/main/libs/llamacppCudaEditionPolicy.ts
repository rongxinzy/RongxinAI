import { InferenceEdition } from '../../shared/inferenceEdition';
import type { NvidiaSmiSnapshot } from '../../shared/hardware';
import { t } from '../i18n';
import { resolveEffectiveInferenceEdition } from './inferenceEditionPolicy';

/** Minimum CUDA compute capability required by the bundled sm_89 CUDA edition. */
export const LLAMACPP_CUDA_EDITION_COMPUTE_CAPABILITY = '8.9';

const MIN_CUDA_EDITION_MAJOR = 8;
const MIN_CUDA_EDITION_MINOR = 9;

export function parseComputeCapability(
  value: string | undefined,
): { major: number; minor: number } | null {
  if (!value?.trim()) return null;
  const match = /^(\d+)\.(\d+)/.exec(value.trim());
  if (!match) return null;
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return null;
  return { major, minor };
}

export function isRtx40ClassComputeCapability(value: string | undefined): boolean {
  const parsed = parseComputeCapability(value);
  if (!parsed) return false;
  return (
    parsed.major > MIN_CUDA_EDITION_MAJOR ||
    (parsed.major === MIN_CUDA_EDITION_MAJOR && parsed.minor >= MIN_CUDA_EDITION_MINOR)
  );
}

/** True when any detected NVIDIA GPU satisfies the bundled sm_89 CUDA edition (>= 8.9). */
export function hasAnySupportedCudaEditionGpu(
  snapshot: NvidiaSmiSnapshot | null | undefined,
): boolean {
  if (!snapshot?.available || !snapshot.gpus?.length) return false;
  return snapshot.gpus.some(gpu => isRtx40ClassComputeCapability(gpu.computeCapability));
}

/** Kept for callers expecting the original export name; scans all detected GPUs. */
export function primaryGpuSupportsCudaEdition(
  snapshot: NvidiaSmiSnapshot | null | undefined,
): boolean {
  return hasAnySupportedCudaEditionGpu(snapshot);
}

/** True when any valid NVIDIA CUDA GPU is present (for downloaded multi-arch CUDA binaries). */
export function hasAnyValidCudaGpu(snapshot: NvidiaSmiSnapshot | null | undefined): boolean {
  if (!snapshot?.available || !snapshot.gpus?.length) return false;
  return snapshot.gpus.some(
    gpu => parseComputeCapability(gpu.computeCapability) !== null || Boolean(gpu.name?.trim()),
  );
}

export function resolveCudaEditionGpuMessage(
  snapshot: NvidiaSmiSnapshot | null | undefined,
): string {
  const capabilities = (snapshot?.gpus ?? [])
    .map(gpu => gpu.computeCapability?.trim())
    .filter((cap): cap is string => Boolean(cap));
  const capability = capabilities.length > 0 ? capabilities.join(', ') : '?';
  return t('llamacppCudaEditionUnsupportedGpu', {
    capability,
    required: LLAMACPP_CUDA_EDITION_COMPUTE_CAPABILITY,
  });
}

export function shouldEnforceCudaEditionGpuPolicy(): boolean {
  return resolveEffectiveInferenceEdition() === InferenceEdition.Cuda;
}
