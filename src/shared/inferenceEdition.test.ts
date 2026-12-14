import { describe, expect, test } from 'vitest';

import {
  InferenceEdition,
  isBundledRuntimeEdition,
  isCudaInferenceEditionSupported,
  isLocalInferenceEnabledForEdition,
  normalizeInferenceEdition,
} from './inferenceEdition';

describe('inferenceEdition', () => {
  test('normalizes update variants and retires cpu into lite', () => {
    expect(normalizeInferenceEdition('lite')).toBe(InferenceEdition.Lite);
    expect(normalizeInferenceEdition('CUDA')).toBe(InferenceEdition.Cuda);
    expect(normalizeInferenceEdition('cpu')).toBe(InferenceEdition.Lite);
    expect(normalizeInferenceEdition(undefined)).toBe(InferenceEdition.Lite);
  });

  test('both lite and cuda enable local inference; only cuda bundles a runtime', () => {
    expect(isLocalInferenceEnabledForEdition(InferenceEdition.Lite)).toBe(true);
    expect(isLocalInferenceEnabledForEdition(InferenceEdition.Cuda)).toBe(true);
    expect(isBundledRuntimeEdition(InferenceEdition.Lite)).toBe(false);
    expect(isBundledRuntimeEdition(InferenceEdition.Cuda)).toBe(true);
  });

  test('cuda edition is supported on win32/linux x64 only', () => {
    expect(isCudaInferenceEditionSupported(InferenceEdition.Cuda, 'win32', 'x64')).toBe(true);
    expect(isCudaInferenceEditionSupported(InferenceEdition.Cuda, 'linux', 'x64')).toBe(true);
    expect(isCudaInferenceEditionSupported(InferenceEdition.Cuda, 'darwin', 'arm64')).toBe(false);
    expect(isCudaInferenceEditionSupported(InferenceEdition.Lite, 'darwin', 'arm64')).toBe(true);
  });
});
