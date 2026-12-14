import { expect, test } from 'vitest';

import { LlamaCppRuntimeCudaMajor } from './constants';
import {
  LLAMACPP_CUDA13_MIN_DRIVER_MAJOR,
  isLikelyCudaDriverMismatchError,
  parseNvidiaDriverMajor,
  resolvePreferredLlamaCppRuntimeCudaMajor,
} from './cudaRuntime';

test('parseNvidiaDriverMajor reads the leading version segment', () => {
  expect(parseNvidiaDriverMajor('580.65.06')).toBe(580);
  expect(parseNvidiaDriverMajor('550.54.15')).toBe(550);
  expect(parseNvidiaDriverMajor('')).toBeUndefined();
});

test('resolvePreferredLlamaCppRuntimeCudaMajor defaults safely to CUDA 12 below CUDA 13.5 driver threshold', () => {
  expect(
    resolvePreferredLlamaCppRuntimeCudaMajor({
      configured: LlamaCppRuntimeCudaMajor.Cuda12,
      driverVersion: `${LLAMACPP_CUDA13_MIN_DRIVER_MAJOR + 10}.00.00`,
    }),
  ).toBe(LlamaCppRuntimeCudaMajor.Cuda12);
  expect(
    resolvePreferredLlamaCppRuntimeCudaMajor({
      configured: LlamaCppRuntimeCudaMajor.Cuda13,
      driverVersion: '580.42.01',
    }),
  ).toBe(LlamaCppRuntimeCudaMajor.Cuda13);
  expect(resolvePreferredLlamaCppRuntimeCudaMajor({ driverVersion: '550.54.15' })).toBe(
    LlamaCppRuntimeCudaMajor.Cuda12,
  );
  expect(resolvePreferredLlamaCppRuntimeCudaMajor({ driverVersion: '580.42.01' })).toBe(
    LlamaCppRuntimeCudaMajor.Cuda12,
  );
  expect(resolvePreferredLlamaCppRuntimeCudaMajor({ driverVersion: '595.10.00' })).toBe(
    LlamaCppRuntimeCudaMajor.Cuda12,
  );
  expect(
    resolvePreferredLlamaCppRuntimeCudaMajor({
      driverVersion: `${LLAMACPP_CUDA13_MIN_DRIVER_MAJOR}.12.00`,
    }),
  ).toBe(LlamaCppRuntimeCudaMajor.Cuda13);
});

test('isLikelyCudaDriverMismatchError detects driver/device failures without matching download errors', () => {
  expect(
    isLikelyCudaDriverMismatchError('CUDA driver version is insufficient for CUDA runtime'),
  ).toBe(true);
  expect(
    isLikelyCudaDriverMismatchError('The selected CUDA backend did not detect any CUDA devices.'),
  ).toBe(true);
  expect(
    isLikelyCudaDriverMismatchError(
      'The selected backend requires cuda, but only cpu devices were detected.',
    ),
  ).toBe(true);
  expect(isLikelyCudaDriverMismatchError('Failed to detect devices: exit status 0xc0000139')).toBe(
    true,
  );
  expect(isLikelyCudaDriverMismatchError('model file not found')).toBe(false);
  expect(
    isLikelyCudaDriverMismatchError(
      'Download failed: HTTP 500 (https://rongxinai.krli.org/llamacpp/b12977/cudart-llama-bin-win-cuda-13.5-x64.zip)',
    ),
  ).toBe(false);
  expect(
    isLikelyCudaDriverMismatchError('SHA256 mismatch for cudart-llama-bin-win-cuda-13.5-x64.zip.'),
  ).toBe(false);
});
