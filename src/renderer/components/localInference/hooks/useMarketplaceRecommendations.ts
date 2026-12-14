import { useEffect } from 'react';

import type {
  MarketplaceSearchHardware,
  MarketplaceSearchParams,
} from '../../../../shared/marketplace';
import type { LocalInferenceTab } from '../types';
import { buildMarketplaceSearchParams } from '../utils/marketplace';

export function useMarketplaceRecommendations({
  activeTab,
  hasSearched,
  query,
  hardware,
  installedLlamaCppBuild,
  onHasSearchedChange,
  onSearch,
}: {
  activeTab: LocalInferenceTab;
  hasSearched: boolean;
  query: string;
  hardware?: MarketplaceSearchHardware;
  installedLlamaCppBuild?: number;
  onHasSearchedChange: (value: boolean) => void;
  onSearch: (params: MarketplaceSearchParams) => Promise<void>;
}): void {
  useEffect(() => {
    if (activeTab !== 'marketplace' || hasSearched) return;
    // Load the hardware-ranked model catalogue when the marketplace tab opens.
    const params = buildMarketplaceSearchParams({
      query,
      featuredOnly: false,
      fit: hardware && hardware.gpuCount > 0 ? 'compatible' : 'all',
      hardware,
      installedLlamaCppBuild,
    });
    if (!params) return;
    onHasSearchedChange(true);
    void onSearch(params);
  }, [
    activeTab,
    hardware,
    hasSearched,
    installedLlamaCppBuild,
    onHasSearchedChange,
    onSearch,
    query,
  ]);
}
