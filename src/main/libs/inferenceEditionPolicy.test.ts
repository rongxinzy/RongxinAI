import { afterEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  isPackaged: false,
}));

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return state.isPackaged;
    },
    getAppPath: () => process.cwd(),
  },
}));

import { InferenceEdition } from '../../shared/inferenceEdition';
import {
  allowEndUserLlamaCppRuntimeDownload,
  isLocalInferenceFeatureEnabled,
  resolveEffectiveInferenceEdition,
  usesBundledLlamaCppRuntime,
} from './inferenceEditionPolicy';

const originalPlatform = process.platform;
const originalArch = process.arch;
const originalVariant = process.env.ZHIYUAN_UPDATE_VARIANT;
const originalUseBundled = process.env.ZHIYUAN_USE_BUNDLED_LLAMACPP;

afterEach(() => {
  state.isPackaged = false;
  Object.defineProperty(process, 'platform', { value: originalPlatform });
  Object.defineProperty(process, 'arch', { value: originalArch });
  if (originalVariant === undefined) delete process.env.ZHIYUAN_UPDATE_VARIANT;
  else process.env.ZHIYUAN_UPDATE_VARIANT = originalVariant;
  if (originalUseBundled === undefined) delete process.env.ZHIYUAN_USE_BUNDLED_LLAMACPP;
  else process.env.ZHIYUAN_USE_BUNDLED_LLAMACPP = originalUseBundled;
});

describe('inferenceEditionPolicy', () => {
  test('enables local inference and online R2 CUDA download for both lite and cuda', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    Object.defineProperty(process, 'arch', { value: 'x64' });

    process.env.ZHIYUAN_UPDATE_VARIANT = 'lite';
    expect(resolveEffectiveInferenceEdition()).toBe(InferenceEdition.Lite);
    expect(isLocalInferenceFeatureEnabled()).toBe(true);
    expect(allowEndUserLlamaCppRuntimeDownload()).toBe(true);

    process.env.ZHIYUAN_UPDATE_VARIANT = 'cuda';
    expect(resolveEffectiveInferenceEdition()).toBe(InferenceEdition.Cuda);
    expect(isLocalInferenceFeatureEnabled()).toBe(true);
    expect(allowEndUserLlamaCppRuntimeDownload()).toBe(true);
  });

  test('falls back unsupported cuda platform to lite instead of retired cpu', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    Object.defineProperty(process, 'arch', { value: 'arm64' });
    process.env.ZHIYUAN_UPDATE_VARIANT = 'cuda';

    expect(resolveEffectiveInferenceEdition()).toBe(InferenceEdition.Lite);
    expect(allowEndUserLlamaCppRuntimeDownload()).toBe(true);
  });

  test('usesBundledLlamaCppRuntime follows ZHIYUAN_USE_BUNDLED_LLAMACPP in dev mode', () => {
    state.isPackaged = false;
    delete process.env.ZHIYUAN_USE_BUNDLED_LLAMACPP;
    expect(usesBundledLlamaCppRuntime()).toBe(false);
    process.env.ZHIYUAN_USE_BUNDLED_LLAMACPP = '1';
    expect(usesBundledLlamaCppRuntime()).toBe(true);
  });
});
