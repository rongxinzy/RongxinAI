import { useCallback, useEffect, useState } from 'react';

import {
  createMarketplaceHardwareProfile,
  type MarketplaceHardwareProfile,
} from '../../../../shared/marketplace/scoring';

/**
 * Detects local NVIDIA GPU and system memory, and exposes a refresh callback so
 * telemetry stays accurate after model load/unload transitions.
 */
export function useMarketplaceHardware(): {
  hardware: MarketplaceHardwareProfile | undefined;
  hardwareChecked: boolean;
  refreshHardware: () => Promise<void>;
} {
  const [hardware, setHardware] = useState<MarketplaceHardwareProfile>();
  const [hardwareChecked, setHardwareChecked] = useState(false);

  const refreshHardware = useCallback(async () => {
    const [gpuSnapshot, memorySnapshot] = await Promise.all([
      typeof window.electron.hardware.nvidiaSmi === 'function'
        ? window.electron.hardware.nvidiaSmi().catch(() => null)
        : Promise.resolve(null),
      typeof window.electron.hardware.systemMemory === 'function'
        ? window.electron.hardware.systemMemory().catch(() => null)
        : Promise.resolve(null),
    ]);
    setHardware(createMarketplaceHardwareProfile(gpuSnapshot, memorySnapshot));
    setHardwareChecked(true);
  }, []);

  useEffect(() => {
    void refreshHardware();
  }, [refreshHardware]);

  return { hardware, hardwareChecked, refreshHardware };
}
