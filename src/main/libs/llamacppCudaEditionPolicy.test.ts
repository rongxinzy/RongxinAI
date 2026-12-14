import { describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd() },
}));

import type { NvidiaSmiSnapshot } from '../../shared/hardware';
import {
  hasAnySupportedCudaEditionGpu,
  hasAnyValidCudaGpu,
  isRtx40ClassComputeCapability,
  parseComputeCapability,
  primaryGpuSupportsCudaEdition,
  resolveCudaEditionGpuMessage,
} from './llamacppCudaEditionPolicy';

function makeSnapshot(
  gpus: Array<{ name?: string; computeCapability?: string }>,
  available = true,
): NvidiaSmiSnapshot {
  return {
    source: 'nvidia-smi',
    available,
    checkedAt: '2026-12-14T00:00:00.000Z',
    gpus: gpus.map((gpu, index) => ({
      index,
      name: gpu.name ?? `NVIDIA GPU ${index}`,
      computeCapability: gpu.computeCapability,
      memoryTotalMiB: 16384,
      memoryFreeMiB: 16384,
    })),
  };
}

describe('llamacppCudaEditionPolicy', () => {
  test('parses and compares compute capability >= 8.9 numerically', () => {
    expect(parseComputeCapability('8.9')).toEqual({ major: 8, minor: 9 });
    expect(parseComputeCapability('12.0')).toEqual({ major: 12, minor: 0 });
    expect(parseComputeCapability('')).toBeNull();
    expect(isRtx40ClassComputeCapability('8.9')).toBe(true);
    expect(isRtx40ClassComputeCapability('9.0')).toBe(true);
    expect(isRtx40ClassComputeCapability('10.0')).toBe(true);
    expect(isRtx40ClassComputeCapability('12.0')).toBe(true);
    expect(isRtx40ClassComputeCapability('8.6')).toBe(false);
    expect(isRtx40ClassComputeCapability('7.5')).toBe(false);
    expect(isRtx40ClassComputeCapability(undefined)).toBe(false);
  });

  test('scans all detected GPUs so secondary RTX 4090M or dual 4090M passes', () => {
    const dual4090m = makeSnapshot([
      { name: 'RTX 4090 Laptop GPU', computeCapability: '8.9' },
      { name: 'RTX 4090 Laptop GPU', computeCapability: '8.9' },
    ]);
    expect(hasAnySupportedCudaEditionGpu(dual4090m)).toBe(true);
    expect(primaryGpuSupportsCudaEdition(dual4090m)).toBe(true);

    const mixedWithSecondaryAda = makeSnapshot([
      { name: 'RTX 3060', computeCapability: '8.6' },
      { name: 'RTX 4090 Laptop GPU', computeCapability: '8.9' },
    ]);
    expect(hasAnySupportedCudaEditionGpu(mixedWithSecondaryAda)).toBe(true);
    expect(primaryGpuSupportsCudaEdition(mixedWithSecondaryAda)).toBe(true);

    const olderOnly = makeSnapshot([{ name: 'RTX 3090', computeCapability: '8.6' }]);
    expect(hasAnySupportedCudaEditionGpu(olderOnly)).toBe(false);
    expect(hasAnyValidCudaGpu(olderOnly)).toBe(true);
    expect(hasAnyValidCudaGpu(makeSnapshot([], false))).toBe(false);
    expect(hasAnyValidCudaGpu(null)).toBe(false);
  });

  test('lists all detected capabilities in unsupported GPU message', () => {
    const olderPair = makeSnapshot([
      { computeCapability: '7.5' },
      { computeCapability: '8.6' },
    ]);
    const message = resolveCudaEditionGpuMessage(olderPair);
    expect(message).toContain('7.5, 8.6');
    expect(message).toContain('8.9');
  });
});
