// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

import { MARKETPLACE_PAGE_SIZE } from '../constants';
import type { LocalInferenceTab } from '../types';
import { useMarketplaceRecommendations } from './useMarketplaceRecommendations';

const tab: LocalInferenceTab = 'marketplace';

describe('useMarketplaceRecommendations', () => {
  test('loads all models once when the marketplace tab opens', () => {
    const onSearch = vi.fn().mockResolvedValue(undefined);
    const onHasSearchedChange = vi.fn();
    const { rerender } = renderHook(
      ({ hasSearched }) =>
        useMarketplaceRecommendations({
          activeTab: tab,
          hasSearched,
          query: '',
          onHasSearchedChange,
          onSearch,
        }),
      { initialProps: { hasSearched: false } },
    );

    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(onSearch).toHaveBeenCalledWith(
      expect.objectContaining({ featuredOnly: false, fit: 'all', limit: MARKETPLACE_PAGE_SIZE }),
    );
    expect(onHasSearchedChange).toHaveBeenCalledWith(true);

    // Once the parent reports a search happened, the hook stays quiet.
    rerender({ hasSearched: true });
    expect(onSearch).toHaveBeenCalledTimes(1);
  });

  test('does not fire while another tab is active', () => {
    const onSearch = vi.fn().mockResolvedValue(undefined);
    renderHook(() =>
      useMarketplaceRecommendations({
        activeTab: 'models',
        hasSearched: false,
        query: '',
        onHasSearchedChange: vi.fn(),
        onSearch,
      }),
    );
    expect(onSearch).not.toHaveBeenCalled();
  });

  test('defaults to compatible fit when a CUDA GPU is present', () => {
    const onSearch = vi.fn().mockResolvedValue(undefined);
    renderHook(() =>
      useMarketplaceRecommendations({
        activeTab: tab,
        hasSearched: false,
        query: '',
        hardware: { totalVramMiB: 16384, gpuCount: 1, systemMemoryMiB: 32768 },
        onHasSearchedChange: vi.fn(),
        onSearch,
      }),
    );

    expect(onSearch).toHaveBeenCalledWith(
      expect.objectContaining({
        featuredOnly: false,
        fit: 'compatible',
        limit: MARKETPLACE_PAGE_SIZE,
      }),
    );
  });
});
