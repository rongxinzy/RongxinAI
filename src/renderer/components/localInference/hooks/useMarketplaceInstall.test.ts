// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

import type { LlamaCppModelInstallSnapshot } from '../../../../shared/llamacpp';
import type { MarketplaceModel } from '../../../../shared/marketplace';
import { useMarketplaceInstall } from './useMarketplaceInstall';

const sampleModel: MarketplaceModel = {
  id: 'org/demo-model',
  repoId: 'org/demo-model',
  name: 'Demo Model',
  description: 'Demo',
  source: 'modelscope-gguf',
  tags: [],
  sizes: ['4 GB'],
  recommendedTag: 'Q4_K_M',
  capability: 'chat',
  installed: false,
  files: [{ path: 'demo-Q4_K_M.gguf', isRecommended: true }],
};

describe('useMarketplaceInstall', () => {
  test('surfaces failed progress and clears pulling when installModel rejects early', async () => {
    const installModel = vi.fn().mockRejectedValue(new Error('network unreachable'));
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { llamacpp: { installModel } },
    });

    const showToast = vi.fn();
    const { result } = renderHook(() =>
      useMarketplaceInstall({
        showToast,
        refreshLocalModels: vi.fn().mockResolvedValue([]),
        markMarketplaceInstalled: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.handleMarketplaceInstall(sampleModel);
    });

    expect(result.current.pulling).toBe(false);
    expect(result.current.marketplaceDownloadPanelProgress).toEqual(
      expect.objectContaining({
        modelId: sampleModel.repoId,
        phase: 'failed',
        error: expect.stringContaining('network unreachable'),
      }),
    );
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  test('surfaces failed progress when installModel returns unsuccessful without cancel', async () => {
    const installModel = vi.fn().mockResolvedValue({ success: false });
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { llamacpp: { installModel } },
    });

    const { result } = renderHook(() =>
      useMarketplaceInstall({
        showToast: vi.fn(),
        refreshLocalModels: vi.fn().mockResolvedValue([]),
        markMarketplaceInstalled: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.handleMarketplaceInstall(sampleModel);
    });

    expect(result.current.pulling).toBe(false);
    expect(result.current.marketplaceDownloadPanelProgress).toEqual(
      expect.objectContaining({
        modelId: sampleModel.repoId,
        phase: 'failed',
      }),
    );
  });

  test('hydrates active download state on remount and clears pulling when terminal progress arrives', async () => {
    const activeSnapshot: LlamaCppModelInstallSnapshot = {
      active: true,
      repoId: 'Qwen/Qwen3-8B-GGUF',
      modelName: 'Qwen/Qwen3-8B-GGUF',
      displayName: 'Qwen/Qwen3-8B-GGUF',
      filePath: 'qwen3-8b-Q4_K_M.gguf',
      quantization: 'Q4_K_M',
      sizeBytes: 5_000_000_000,
      phase: 'downloading-progress',
      progress: {
        phase: 'downloading-progress',
        modelId: 'Qwen/Qwen3-8B-GGUF',
        modelName: 'Qwen/Qwen3-8B-GGUF',
        percent: 58,
        completed: 2_900_000_000,
        total: 5_000_000_000,
        speed: 90_000_000,
      },
      startedAt: Date.now() - 12 * 60 * 1000,
      updatedAt: Date.now(),
    };
    const getModelInstallSnapshot = vi.fn().mockResolvedValue(activeSnapshot);
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { llamacpp: { getModelInstallSnapshot, installModel: vi.fn() } },
    });

    const { result } = renderHook(() =>
      useMarketplaceInstall({
        showToast: vi.fn(),
        refreshLocalModels: vi.fn().mockResolvedValue([]),
        markMarketplaceInstalled: vi.fn(),
      }),
    );

    await waitFor(() => expect(result.current.pulling).toBe(true));

    expect(result.current.activePullName).toBe('Qwen/Qwen3-8B-GGUF');
    expect(result.current.marketplaceDownloadModel).toMatchObject({
      repoId: 'Qwen/Qwen3-8B-GGUF',
      filePath: 'qwen3-8b-Q4_K_M.gguf',
      recommendedTag: 'Q4_K_M',
      files: [expect.objectContaining({ path: 'qwen3-8b-Q4_K_M.gguf', sizeBytes: 5_000_000_000 })],
    });
    expect(result.current.marketplaceDownloadPanelProgress).toMatchObject({
      phase: 'downloading-progress',
      percent: 58,
    });

    // When the user cancels or the download finishes later, pulling clears cleanly.
    act(() => {
      result.current.setPullProgress(current => ({
        ...current,
        'Qwen/Qwen3-8B-GGUF': {
          phase: 'cancelled',
          modelId: 'Qwen/Qwen3-8B-GGUF',
          modelName: 'Qwen/Qwen3-8B-GGUF',
        },
      }));
    });

    expect(result.current.pulling).toBe(false);
    expect(result.current.marketplaceDownloadPanelProgress?.phase).toBe('cancelled');
  });

  test('hydrates a recently completed snapshot on remount without marking pulling active', async () => {
    const doneSnapshot: LlamaCppModelInstallSnapshot = {
      active: false,
      repoId: 'Qwen/Qwen3-8B-GGUF',
      modelName: 'Qwen/Qwen3-8B-GGUF',
      displayName: 'Qwen/Qwen3-8B-GGUF',
      filePath: 'qwen3-8b-Q4_K_M.gguf',
      phase: 'done',
      progress: {
        phase: 'done',
        modelId: 'Qwen/Qwen3-8B-GGUF',
        modelName: 'Qwen/Qwen3-8B-GGUF',
        percent: 100,
      },
      updatedAt: Date.now() - 60_000,
    };
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: {
        llamacpp: {
          getModelInstallSnapshot: vi.fn().mockResolvedValue(doneSnapshot),
          installModel: vi.fn(),
        },
      },
    });

    const { result } = renderHook(() =>
      useMarketplaceInstall({
        showToast: vi.fn(),
        refreshLocalModels: vi.fn().mockResolvedValue([]),
        markMarketplaceInstalled: vi.fn(),
      }),
    );

    await waitFor(() =>
      expect(result.current.marketplaceDownloadPanelProgress?.phase).toBe('done'),
    );

    expect(result.current.pulling).toBe(false);
    expect(result.current.marketplaceDownloadModel?.repoId).toBe('Qwen/Qwen3-8B-GGUF');
  });

  test('preserves fresher live progress that arrives while getModelInstallSnapshot is in flight', async () => {
    let resolveSnapshot: ((value: LlamaCppModelInstallSnapshot) => void) | undefined;
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: {
        llamacpp: {
          getModelInstallSnapshot: vi.fn(
            () =>
              new Promise<LlamaCppModelInstallSnapshot>(resolve => {
                resolveSnapshot = resolve;
              }),
          ),
          installModel: vi.fn(),
        },
      },
    });

    const { result } = renderHook(() =>
      useMarketplaceInstall({
        showToast: vi.fn(),
        refreshLocalModels: vi.fn().mockResolvedValue([]),
        markMarketplaceInstalled: vi.fn(),
      }),
    );

    act(() => {
      result.current.setPullProgress({
        'Qwen/Qwen3-8B-GGUF': {
          phase: 'downloading-progress',
          modelId: 'Qwen/Qwen3-8B-GGUF',
          modelName: 'Qwen/Qwen3-8B-GGUF',
          percent: 72,
        },
      });
    });

    await act(async () => {
      resolveSnapshot?.({
        active: true,
        repoId: 'Qwen/Qwen3-8B-GGUF',
        modelName: 'Qwen/Qwen3-8B-GGUF',
        phase: 'downloading-progress',
        progress: {
          phase: 'downloading-progress',
          modelId: 'Qwen/Qwen3-8B-GGUF',
          modelName: 'Qwen/Qwen3-8B-GGUF',
          percent: 60,
        },
      });
      await Promise.resolve();
    });

    expect(result.current.pulling).toBe(true);
    expect(result.current.marketplaceDownloadPanelProgress?.percent).toBe(72);
  });

  test('forwards mmprojSizeBytes for VLM catalog installs', async () => {
    const installModel = vi.fn().mockResolvedValue({ success: true });
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { llamacpp: { installModel } },
    });

    const { result } = renderHook(() =>
      useMarketplaceInstall({
        showToast: vi.fn(),
        refreshLocalModels: vi.fn().mockResolvedValue([]),
        markMarketplaceInstalled: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.handleMarketplaceInstall({
        ...sampleModel,
        filePath: 'vlm-Q4_K_M.gguf',
        mmprojFilePath: 'mmproj-F16.gguf',
        files: [
          {
            path: 'vlm-Q4_K_M.gguf',
            isRecommended: true,
            sizeBytes: 4_000_000_000,
            downloadUrl: 'https://example.invalid/vlm.gguf',
            sha256: 'a'.repeat(64),
          },
          {
            path: 'mmproj-F16.gguf',
            sizeBytes: 800_000_000,
            downloadUrl: 'https://example.invalid/mmproj.gguf',
            sha256: 'b'.repeat(64),
          },
        ],
      });
    });

    expect(installModel).toHaveBeenCalledWith(
      expect.objectContaining({
        fileSizeBytes: 4_000_000_000,
        mmprojFilePath: 'mmproj-F16.gguf',
        mmprojSizeBytes: 800_000_000,
      }),
    );
  });
});
