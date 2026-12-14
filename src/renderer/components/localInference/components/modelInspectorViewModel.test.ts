import { describe, expect, test } from 'vitest';

import {
  formatModelInspectorContext,
  formatResidencyValue,
  getModelInspectorContextLimit,
  getModelInspectorContextValue,
  getModelInspectorMemoryProjection,
  getNextLowerContextPreset,
  isLikelyMoeModel,
  MODEL_INSPECTOR_CONTEXT_MAX,
  parseModelInspectorContextK,
} from './modelInspectorViewModel';

describe('modelInspectorViewModel', () => {
  test('formats context values in K units', () => {
    expect(formatModelInspectorContext(4096)).toBe('4K');
    expect(formatModelInspectorContext(1536)).toBe('1.5K');
    expect(formatModelInspectorContext()).toBeUndefined();
  });

  test('caps the configurable context at the trained limit and 128K', () => {
    expect(getModelInspectorContextLimit({ name: 'small', trained_context_length: 32768 })).toBe(
      32768,
    );
    expect(getModelInspectorContextLimit({ name: 'large', trained_context_length: 262144 })).toBe(
      MODEL_INSPECTOR_CONTEXT_MAX,
    );
  });

  test('uses the saved model preference before runtime and model metadata', () => {
    expect(
      getModelInspectorContextValue({
        model: { name: 'model', trained_context_length: 65536 },
        preference: { ctxSize: 16384 },
        runningModel: { name: 'model', runtime_context_length: 32768 },
      }),
    ).toBe(16384);
  });

  test('uses an unsaved context draft for memory estimates before runtime telemetry', () => {
    expect(
      getModelInspectorMemoryProjection({
        contextDraftSize: 65536,
        preference: { ctxSize: 16384 },
        runningModel: { name: 'model', runtime_context_length: 32768 },
      }),
    ).toEqual({ contextSize: 65536, useEstimatedVram: true });
  });

  test('keeps runtime telemetry for memory estimates when no context draft exists', () => {
    expect(
      getModelInspectorMemoryProjection({
        preference: { ctxSize: 16384 },
        runningModel: { name: 'model', runtime_context_length: 32768 },
      }),
    ).toEqual({ contextSize: 32768, useEstimatedVram: false });
  });

  test('accepts only whole-K values inside the supported range', () => {
    expect(parseModelInspectorContextK('64', 65536)).toBe(65536);
    expect(parseModelInspectorContextK('3', 65536)).toBeUndefined();
    expect(parseModelInspectorContextK('65', 65536)).toBeUndefined();
    expect(parseModelInspectorContextK('4.5', 65536)).toBeUndefined();
  });

  test('detects MoE models and selects next lower context preset for recovery', () => {
    expect(isLikelyMoeModel({ name: 'Qwen3-8B-Q4_K_M.gguf' })).toBe(false);
    expect(isLikelyMoeModel({ name: 'Qwen3-30B-A3B-Q4_K_M.gguf' })).toBe(true);
    expect(isLikelyMoeModel({ name: 'Dense-7B.gguf' }, { nCpuMoe: 4 })).toBe(true);

    expect(getNextLowerContextPreset(65536, 131072)).toBe(32768);
    expect(getNextLowerContextPreset(32768, 131072)).toBe(16384);
    expect(getNextLowerContextPreset(4096, 131072)).toBeUndefined();
  });

  test('formats 60-minute residency as one hour instead of 60 minutes', () => {
    expect(formatResidencyValue({ residency: { mode: 'timed', idleMinutes: 60 } })).toMatch(
      /1 小时|1 hour/i,
    );
  });
});
