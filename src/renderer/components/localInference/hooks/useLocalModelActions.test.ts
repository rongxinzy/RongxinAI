// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

import type { LlamaCppModel } from '../../../../shared/llamacpp';
import { LocalInferenceToastKind } from '../types';
import { useLocalModelActions } from './useLocalModelActions';

const sampleModel: LlamaCppModel = {
  name: 'qwen3-8b',
  path: '/models/qwen3-8b.gguf',
  size: 4_800_000_000,
};

function createHookInput(overrides?: {
  isVisible?: boolean;
  showToast?: (message: string, kind?: LocalInferenceToastKind) => void;
}) {
  const showToast = overrides?.showToast ?? vi.fn();
  return {
    runAction: async (action: () => Promise<void>) => {
      await action();
    },
    showToast,
    setRunningModels: vi.fn(),
    refreshStatus: vi.fn().mockResolvedValue({ status: 'running', checkedAt: '' }),
    refreshRunningModels: vi.fn().mockResolvedValue([]),
    refreshLocalModels: vi.fn().mockResolvedValue([]),
    refreshModelPreferences: vi.fn().mockResolvedValue({}),
    markMarketplaceUninstalled: vi.fn(),
    isVisible: overrides?.isVisible ?? true,
  };
}

describe('useLocalModelActions', () => {
  test('does not duplicate a global toast when loadModel fails while page is visible', async () => {
    const loadModel = vi.fn().mockRejectedValue(new Error('Not enough VRAM'));
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { llamacpp: { loadModel } },
    });

    const showToast = vi.fn();
    const { result } = renderHook(() =>
      useLocalModelActions(createHookInput({ isVisible: true, showToast })),
    );

    await act(async () => {
      const ok = await result.current.handleLoadModel(sampleModel);
      expect(ok).toBe(false);
    });

    expect(result.current.loadFailures['qwen3-8b']).toMatchObject({
      modelName: 'qwen3-8b',
      message: 'Not enough VRAM',
    });
    expect(showToast).not.toHaveBeenCalled();
  });

  test('shows a global error toast when loadModel fails after navigating away', async () => {
    let rejectLoad: ((reason?: unknown) => void) | undefined;
    const loadModel = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          rejectLoad = reject;
        }),
    );
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { llamacpp: { loadModel } },
    });

    const showToast = vi.fn();
    const { result, rerender } = renderHook(
      ({ isVisible }) => useLocalModelActions(createHookInput({ isVisible, showToast })),
      { initialProps: { isVisible: true } },
    );

    let loadPromise: Promise<boolean> | undefined;
    act(() => {
      loadPromise = result.current.handleLoadModel(sampleModel);
    });

    // User switches to Cowork while model is loading in the background.
    rerender({ isVisible: false });

    await act(async () => {
      rejectLoad?.(new Error('CUDA out of memory'));
      await loadPromise;
    });

    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('CUDA out of memory', LocalInferenceToastKind.Error);
    expect(result.current.loadFailures['qwen3-8b']?.message).toBe('CUDA out of memory');
  });

  test('shows a global error toast when loadModel fails after dormant unmount', async () => {
    let rejectLoad: ((reason?: unknown) => void) | undefined;
    const loadModel = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          rejectLoad = reject;
        }),
    );
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { llamacpp: { loadModel } },
    });

    const showToast = vi.fn();
    const { result, unmount } = renderHook(() =>
      useLocalModelActions(createHookInput({ isVisible: true, showToast })),
    );

    let loadPromise: Promise<boolean> | undefined;
    act(() => {
      loadPromise = result.current.handleLoadModel(sampleModel);
    });

    unmount();

    await act(async () => {
      rejectLoad?.(new Error('Failed to start model process'));
      await loadPromise;
    });

    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(
      'Failed to start model process',
      LocalInferenceToastKind.Error,
    );
  });

  test('does not toast when a background load is explicitly cancelled', async () => {
    let rejectLoad: ((reason?: unknown) => void) | undefined;
    const loadModel = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          rejectLoad = reject;
        }),
    );
    const cancelModelLoad = vi.fn().mockResolvedValue({ success: true, cancelled: true });
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { llamacpp: { loadModel, cancelModelLoad } },
    });

    const showToast = vi.fn();
    const { result, rerender } = renderHook(
      ({ isVisible }) => useLocalModelActions(createHookInput({ isVisible, showToast })),
      { initialProps: { isVisible: true } },
    );

    let loadPromise: Promise<boolean> | undefined;
    act(() => {
      loadPromise = result.current.handleLoadModel(sampleModel);
    });

    act(() => {
      result.current.handleCancelModelLoad();
    });
    rerender({ isVisible: false });

    await act(async () => {
      rejectLoad?.(new Error('Model load cancelled'));
      await loadPromise;
    });

    expect(showToast).not.toHaveBeenCalled();
  });
});
