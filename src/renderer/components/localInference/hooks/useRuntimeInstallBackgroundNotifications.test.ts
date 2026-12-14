// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import {
  LLAMACPP_RUNTIME_INSTALL_PROGRESS_ID,
  type LlamaCppInstallProgress,
  type LlamaCppRuntimeInstallSnapshot,
} from '../../../../shared/llamacpp';
import { resetAppToastDedupeForTests } from '../../../services/toastNotification';
import {
  requestRuntimeInstallBackgroundContinuation,
  useRuntimeInstallBackgroundNotifications,
} from './useRuntimeInstallBackgroundNotifications';

describe('useRuntimeInstallBackgroundNotifications', () => {
  beforeEach(() => {
    resetAppToastDedupeForTests();
  });

  test('fires continuation and terminal completion/failure toasts while mounted at app level', async () => {
    let progressListener: ((progress: LlamaCppInstallProgress) => void) | undefined;
    const unsubscribe = vi.fn();
    const activeSnapshot: LlamaCppRuntimeInstallSnapshot = {
      active: true,
      progress: {
        modelId: LLAMACPP_RUNTIME_INSTALL_PROGRESS_ID,
        modelName: 'b12977',
        phase: 'downloading-progress',
        percent: 35,
      },
    };
    const getRuntimeInstallSnapshot = vi.fn().mockResolvedValue(activeSnapshot);
    const onInstallProgress = vi.fn((cb: (progress: LlamaCppInstallProgress) => void) => {
      progressListener = cb;
      return unsubscribe;
    });
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { llamacpp: { getRuntimeInstallSnapshot, onInstallProgress } },
    });

    const dispatchedToasts: Array<{ message: string; isError?: boolean }> = [];
    const onToast = (event: Event) => {
      dispatchedToasts.push((event as CustomEvent<{ message: string; isError?: boolean }>).detail);
    };
    window.addEventListener('app:showToast', onToast);

    try {
      const { rerender, unmount } = renderHook(
        ({ isVisible }) =>
          useRuntimeInstallBackgroundNotifications({
            enabled: true,
            isVisible,
          }),
        { initialProps: { isVisible: true } },
      );

      // User switches away from Local Inference (and even after >10m dormant unmount of the view,
      // App.tsx keeps this hook mounted).
      await act(async () => {
        rerender({ isVisible: false });
        await Promise.resolve();
      });

      expect(getRuntimeInstallSnapshot).toHaveBeenCalledTimes(1);
      expect(dispatchedToasts).toHaveLength(1);
      expect(dispatchedToasts[0].message).toContain('b12977');
      expect(dispatchedToasts[0].isError).toBe(false);

      // Unrelated model download progress must be ignored.
      act(() => {
        progressListener?.({
          modelId: 'Qwen/Qwen3-8B-GGUF',
          modelName: 'Qwen/Qwen3-8B-GGUF',
          phase: 'done',
        });
      });
      expect(dispatchedToasts).toHaveLength(1);

      // Runtime download finishes in the background.
      act(() => {
        progressListener?.({
          modelId: LLAMACPP_RUNTIME_INSTALL_PROGRESS_ID,
          modelName: 'b12977',
          phase: 'done',
        });
      });

      expect(dispatchedToasts).toHaveLength(2);
      expect(dispatchedToasts[1].message).toContain('b12977');
      expect(dispatchedToasts[1].isError).toBe(false);

      // Closing settings sheet triggers continuation for a subsequent runtime install, then failure toasts as error.
      getRuntimeInstallSnapshot.mockResolvedValueOnce({
        active: true,
        progress: {
          modelId: LLAMACPP_RUNTIME_INSTALL_PROGRESS_ID,
          modelName: 'b12978',
          phase: 'downloading-progress',
          percent: 10,
        },
      });
      await act(async () => {
        requestRuntimeInstallBackgroundContinuation();
        await Promise.resolve();
      });
      expect(dispatchedToasts).toHaveLength(3);
      expect(dispatchedToasts[2].message).toContain('b12978');

      act(() => {
        progressListener?.({
          modelId: LLAMACPP_RUNTIME_INSTALL_PROGRESS_ID,
          modelName: 'b12978',
          phase: 'failed',
          error: 'network reset',
        });
      });
      expect(dispatchedToasts).toHaveLength(4);
      expect(dispatchedToasts[3].isError).toBe(true);

      unmount();
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('app:showToast', onToast);
    }
  });

  test('does not subscribe or query snapshot when disabled', async () => {
    const getRuntimeInstallSnapshot = vi.fn();
    const onInstallProgress = vi.fn();
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { llamacpp: { getRuntimeInstallSnapshot, onInstallProgress } },
    });

    const { rerender } = renderHook(
      ({ isVisible }) =>
        useRuntimeInstallBackgroundNotifications({
          enabled: false,
          isVisible,
        }),
      { initialProps: { isVisible: true } },
    );

    await act(async () => {
      rerender({ isVisible: false });
      requestRuntimeInstallBackgroundContinuation();
      await Promise.resolve();
    });

    expect(onInstallProgress).not.toHaveBeenCalled();
    expect(getRuntimeInstallSnapshot).not.toHaveBeenCalled();
  });

  test('is wired in App.tsx rather than inside LocalInferenceView.tsx', () => {
    const appSource = readFileSync(path.resolve(__dirname, '../../../App.tsx'), 'utf8');
    const viewSource = readFileSync(path.resolve(__dirname, '../LocalInferenceView.tsx'), 'utf8');

    expect(appSource).toContain('useRuntimeInstallBackgroundNotifications(');
    expect(viewSource).not.toContain('useRuntimeInstallBackgroundNotifications(');
    expect(viewSource).toContain('requestRuntimeInstallBackgroundContinuation()');
  });
});
