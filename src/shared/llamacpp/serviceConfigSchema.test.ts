import { expect, test } from 'vitest';

import {
  getLlamaCppGpuDetectionState,
  isSupportedLlamaCppKvCacheType,
  LLAMACPP_STRUCTURED_SERVICE_FIELD_KEYS,
  LlamaCppGpuDetectionState,
  validateLlamaCppStructuredServiceConfig,
} from './serviceConfigSchema';

test('validateLlamaCppStructuredServiceConfig rejects Chinese values for structured fields', () => {
  const result = validateLlamaCppStructuredServiceConfig({
    mainGpu: '主卡',
    cacheReuse: '中文',
    device: '显卡0',
    gpuLayers: '自动',
    tensorSplit: '按张量拆分',
    splitMode: 'layer',
  });

  expect(result.fieldErrors.mainGpu?.code).toBe('integer-range');
  expect(result.fieldErrors.cacheReuse?.code).toBe('integer-range');
  expect(result.fieldErrors.device?.code).toBe('device-format');
  expect(result.fieldErrors.gpuLayers?.code).toBe('gpu-layers-format');
  expect(result.fieldErrors.tensorSplit?.code).toBe('tensor-split-format');
});

test('validateLlamaCppStructuredServiceConfig accepts valid structured values', () => {
  const result = validateLlamaCppStructuredServiceConfig({
    modelsMax: '0',
    device: '0,1',
    parallel: '8',
    timeout: '120',
    threadsHttp: '4',
    cacheReuse: '256',
    cacheRam: '8192',
    ctxSize: '4096',
    tensorSplit: '3,2',
    splitMode: 'layer',
    mainGpu: '2',
    batchSize: '2048',
    ubatchSize: '512',
    threads: '-1',
    threadsBatch: '8',
    gpuLayers: 'auto',
    moeCacheMib: '6144',
    moeCacheCpuShare: '0.25',
    runtimeDevices: {
      success: true,
      devices: [
        { id: 'CUDA0', name: 'NVIDIA 0', backend: 'cuda' },
        { id: 'CUDA1', name: 'NVIDIA 1', backend: 'cuda' },
        { id: 'CUDA2', name: 'NVIDIA 2', backend: 'cuda' },
      ],
    },
  });

  expect(result.hasErrors).toBe(false);
  expect(result.fieldErrors).toEqual({});
});

test('validateLlamaCppStructuredServiceConfig accepts only numeric device indexes', () => {
  expect(
    validateLlamaCppStructuredServiceConfig({
      device: '0,1,2',
    }).fieldErrors.device,
  ).toBeUndefined();

  expect(
    validateLlamaCppStructuredServiceConfig({
      device: 'CUDA0,CUDA1',
    }).fieldErrors.device?.code,
  ).toBe('device-format');
});

test('validateLlamaCppStructuredServiceConfig rejects device and mainGpu indexes outside detected accelerators', () => {
  const result = validateLlamaCppStructuredServiceConfig({
    device: '0,2',
    mainGpu: '2',
    runtimeDevices: {
      success: true,
      devices: [
        { id: 'CUDA0', name: 'GPU 0', backend: 'cuda' },
        { id: 'CUDA1', name: 'GPU 1', backend: 'cuda' },
      ],
    },
  });

  expect(result.fieldErrors.device?.code).toBe('device-out-of-range');
  expect(result.fieldErrors.mainGpu?.code).toBe('main-gpu-out-of-range');
});

test('validateLlamaCppStructuredServiceConfig marks gpu selectors unavailable when runtime has only cpu', () => {
  const result = validateLlamaCppStructuredServiceConfig({
    device: '0',
    mainGpu: '0',
    runtimeDevices: {
      success: true,
      devices: [{ id: 'CPU', name: 'CPU', backend: 'cpu' }],
    },
  });

  expect(result.fieldErrors.device?.code).toBe('device-unavailable');
  expect(result.fieldErrors.mainGpu?.code).toBe('main-gpu-unavailable');
});

test('validateLlamaCppStructuredServiceConfig marks gpu selectors unavailable when runtime device detection fails', () => {
  const result = validateLlamaCppStructuredServiceConfig({
    device: '0,1',
    mainGpu: '1',
    runtimeDevices: {
      success: false,
      devices: [],
    },
  });

  expect(result.fieldErrors.device?.code).toBe('device-detection-failed');
  expect(result.fieldErrors.mainGpu?.code).toBe('main-gpu-detection-failed');
});

test('getLlamaCppGpuDetectionState distinguishes available, unavailable, failed, and unknown states', () => {
  expect(getLlamaCppGpuDetectionState(null)).toBe(LlamaCppGpuDetectionState.Unknown);
  expect(
    getLlamaCppGpuDetectionState({
      success: false,
      devices: [],
    }),
  ).toBe(LlamaCppGpuDetectionState.DetectionFailed);
  expect(
    getLlamaCppGpuDetectionState({
      success: true,
      devices: [{ id: 'CPU', name: 'CPU', backend: 'cpu' }],
    }),
  ).toBe(LlamaCppGpuDetectionState.Unavailable);
  expect(
    getLlamaCppGpuDetectionState({
      success: true,
      devices: [{ id: 'CUDA0', name: 'GPU 0', backend: 'cuda' }],
    }),
  ).toBe(LlamaCppGpuDetectionState.Available);
});

test('validateLlamaCppStructuredServiceConfig requires layer or row split mode for tensorSplit', () => {
  expect(
    validateLlamaCppStructuredServiceConfig({
      tensorSplit: '3,2',
      splitMode: 'none',
    }).fieldErrors.tensorSplit?.code,
  ).toBe('tensor-split-requires-mode');

  expect(
    validateLlamaCppStructuredServiceConfig({
      tensorSplit: '1,1',
      splitMode: 'layer',
    }).fieldErrors.tensorSplit,
  ).toBeUndefined();

  expect(
    validateLlamaCppStructuredServiceConfig({
      tensorSplit: '1,1',
      splitMode: 'row',
    }).fieldErrors.tensorSplit,
  ).toBeUndefined();
});

test('validateLlamaCppStructuredServiceConfig keeps field coverage aligned with the visible structured fields', () => {
  expect(LLAMACPP_STRUCTURED_SERVICE_FIELD_KEYS).toEqual([
    'modelsMax',
    'device',
    'parallel',
    'timeout',
    'threadsHttp',
    'cacheReuse',
    'cacheRam',
    'ctxSize',
    'tensorSplit',
    'mainGpu',
    'batchSize',
    'ubatchSize',
    'threads',
    'threadsBatch',
    'gpuLayers',
    'moeCacheMib',
    'moeCacheCpuShare',
  ]);
});

test('validateLlamaCppStructuredServiceConfig validates moeCacheMib, moeCacheCpuShare, and f8_e4m3 KV support', () => {
  expect(
    validateLlamaCppStructuredServiceConfig({
      moeCacheMib: '-1',
      moeCacheCpuShare: '1.5',
    }).fieldErrors,
  ).toEqual({
    moeCacheMib: { code: 'integer-range', min: 0, max: 65_536 },
    moeCacheCpuShare: { code: 'moe-cache-cpu-share-range', min: 0, max: 1 },
  });

  expect(
    validateLlamaCppStructuredServiceConfig({
      moeCacheMib: '8192',
      moeCacheCpuShare: '0.5',
    }).hasErrors,
  ).toBe(false);

  expect(isSupportedLlamaCppKvCacheType('f8_e4m3')).toBe(true);
  expect(isSupportedLlamaCppKvCacheType('q8_0')).toBe(true);
  expect(isSupportedLlamaCppKvCacheType('f8_e5m2')).toBe(false);
});
