// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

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
});
