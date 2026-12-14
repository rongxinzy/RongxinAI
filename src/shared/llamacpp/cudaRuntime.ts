import { LlamaCppRuntimeCudaMajor } from './constants';

/**
 * Minimum NVIDIA driver major version confirmed safe for CUDA 13.5 auto-selection.
 * Drivers 580-59x only guarantee earlier CUDA 13.x releases, so auto-recommendation
 * defaults to CUDA 12.4 (compatible across RTX 30/40/50 drivers >= 551) unless the
 * driver meets this threshold or the user explicitly configures CUDA 13.
 */
export const LLAMACPP_CUDA13_MIN_DRIVER_MAJOR = 600;

export function parseNvidiaDriverMajor(driverVersion: string | undefined): number | undefined {
  const trimmed = driverVersion?.trim();
  if (!trimmed) return undefined;
  const major = Number.parseInt(trimmed.split('.')[0] ?? '', 10);
  return Number.isFinite(major) && major > 0 ? major : undefined;
}

export function resolvePreferredLlamaCppRuntimeCudaMajor(input: {
  configured?: (typeof LlamaCppRuntimeCudaMajor)[keyof typeof LlamaCppRuntimeCudaMajor];
  driverVersion?: string;
}): (typeof LlamaCppRuntimeCudaMajor)[keyof typeof LlamaCppRuntimeCudaMajor] {
  if (
    input.configured === LlamaCppRuntimeCudaMajor.Cuda12 ||
    input.configured === LlamaCppRuntimeCudaMajor.Cuda13
  ) {
    return input.configured;
  }
  const driverMajor = parseNvidiaDriverMajor(input.driverVersion);
  if (driverMajor !== undefined && driverMajor >= LLAMACPP_CUDA13_MIN_DRIVER_MAJOR) {
    return LlamaCppRuntimeCudaMajor.Cuda13;
  }
  return LlamaCppRuntimeCudaMajor.Cuda12;
}

export function isLikelyCudaDriverMismatchError(message: string | undefined): boolean {
  const trimmed = message?.trim();
  if (!trimmed) return false;
  if (/download failed|sha256 mismatch|archive does not contain/i.test(trimmed)) {
    return false;
  }
  return /cuda.*driver|cudart|cublas|cuda version|unsupported.*cuda|cuda.*(?:failed|error|incompatible)|did not detect any cuda devices|requires cuda, but only|0xc0000139/i.test(
    trimmed,
  );
}
