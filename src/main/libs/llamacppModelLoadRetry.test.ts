import { describe, expect, test, vi } from 'vitest';

import type { LlamaCppModelLaunchInput, LlamaCppRunningModel } from '../../shared/llamacpp';
import { LlamaCppModelLoadError, LlamaCppModelLoadFailureReason } from './llamacppModelLoadErrors';
import {
  halveLlamaCppModelLoadContext,
  LlamaCppModelLoadRetryDefaults,
  loadLlamaCppModelWithRetry,
} from './llamacppModelLoadRetry';

describe('llamacppModelLoadRetry', () => {
  test('runs at most two attempts when the default retry count is one', async () => {
    const attemptLoad = vi
      .fn()
      .mockRejectedValueOnce(new Error('CUDA error: out of memory'))
      .mockResolvedValueOnce({ ok: true });

    const result = await loadLlamaCppModelWithRetry({
      initialInput: inputWithContext(8192),
      attemptLoad,
    });

    expect(result.result).toEqual({ ok: true });
    expect(result.attempts).toHaveLength(2);
    expect(attemptLoad).toHaveBeenCalledTimes(2);
    expect(attemptLoad.mock.calls[0][0].options?.ctxSize).toBe(8192);
    expect(attemptLoad.mock.calls[1][0].options?.ctxSize).toBe(4096);
    expect(result.finalInput.options?.ctxSize).toBe(4096);
  });

  test('does not retry non-retryable failures', async () => {
    const attemptLoad = vi.fn(async () => {
      throw new LlamaCppModelLoadError({
        reason: LlamaCppModelLoadFailureReason.ModelFileInvalid,
        detail: 'invalid GGUF magic',
      });
    });

    await expect(
      loadLlamaCppModelWithRetry({
        initialInput: inputWithContext(8192),
        attemptLoad,
      }),
    ).rejects.toMatchObject({
      reason: LlamaCppModelLoadFailureReason.ModelFileInvalid,
    });

    expect(attemptLoad).toHaveBeenCalledTimes(1);
  });

  test('keeps context size at the minimum when halving', () => {
    expect(
      halveLlamaCppModelLoadContext(
        inputWithContext(256),
        LlamaCppModelLoadRetryDefaults.MinContextSize,
      ).options?.ctxSize,
    ).toBe(128);

    expect(
      halveLlamaCppModelLoadContext(
        inputWithContext(128),
        LlamaCppModelLoadRetryDefaults.MinContextSize,
      ).options?.ctxSize,
    ).toBe(128);
  });

  test('retries without changing input when ctxSize is absent', async () => {
    const attemptLoad = vi
      .fn()
      .mockRejectedValueOnce(new Error('fetch failed: ECONNREFUSED'))
      .mockResolvedValueOnce('loaded');

    const result = await loadLlamaCppModelWithRetry({
      initialInput: { model: 'qwen.gguf' },
      attemptLoad,
    });

    expect(result.result).toBe('loaded');
    expect(attemptLoad).toHaveBeenCalledTimes(2);
    expect(attemptLoad.mock.calls[1][0].options?.ctxSize).toBeUndefined();
  });

  test('halves fallbackContextSize on VRAM OOM when initial ctxSize is unset', async () => {
    const attemptLoad = vi
      .fn()
      .mockRejectedValueOnce(new Error('CUDA error: out of memory'))
      .mockResolvedValueOnce('loaded');

    const result = await loadLlamaCppModelWithRetry({
      initialInput: { model: 'qwen4.gguf' },
      fallbackContextSize: 32_768,
      attemptLoad,
    });

    expect(result.result).toBe('loaded');
    expect(attemptLoad).toHaveBeenCalledTimes(2);
    expect(attemptLoad.mock.calls[1][0].options?.ctxSize).toBe(16_384);
  });

  test('unloads only the exact matching target running model before retry without basename collision', async () => {
    const attemptLoad = vi
      .fn()
      .mockRejectedValueOnce(new Error('context too large'))
      .mockResolvedValueOnce('loaded');
    const unloadModel = vi.fn(async () => undefined);

    await loadLlamaCppModelWithRetry({
      initialInput: {
        model: 'orgB/qwen.gguf',
        options: { ctxSize: 4096 },
      },
      attemptLoad,
      listRunningModels: async () => [
        runningModel('orgA/qwen.gguf', 'loaded'),
        runningModel('orgB\\qwen.gguf', 'loading'),
      ],
      unloadModel,
    });

    expect(unloadModel).toHaveBeenCalledTimes(1);
    expect(unloadModel).toHaveBeenCalledWith('orgB\\qwen.gguf');
  });

  test('skips unload when the target model is not present before retry', async () => {
    const attemptLoad = vi
      .fn()
      .mockRejectedValueOnce(new Error('context too large'))
      .mockResolvedValueOnce('loaded');
    const unloadModel = vi.fn(async () => undefined);

    await loadLlamaCppModelWithRetry({
      initialInput: inputWithContext(4096),
      attemptLoad,
      listRunningModels: async () => [runningModel('other.gguf', 'loaded')],
      unloadModel,
    });

    expect(unloadModel).not.toHaveBeenCalled();
  });

  test('stops without retrying when the load is cancelled', async () => {
    const controller = new AbortController();
    const attemptLoad = vi.fn(async () => {
      controller.abort();
      throw new Error('request aborted');
    });

    await expect(
      loadLlamaCppModelWithRetry({
        initialInput: inputWithContext(4096),
        attemptLoad,
        signal: controller.signal,
      }),
    ).rejects.toThrow();

    expect(attemptLoad).toHaveBeenCalledTimes(1);
  });
});

function inputWithContext(ctxSize: number): LlamaCppModelLaunchInput {
  return {
    model: 'qwen.gguf',
    options: {
      ctxSize,
    },
  };
}

function runningModel(
  name: string,
  status: NonNullable<LlamaCppRunningModel['status']>,
): LlamaCppRunningModel {
  return {
    name,
    id: name,
    model: name,
    status,
  };
}
