import os from 'os';
import { afterEach, expect, test, vi } from 'vitest';

import { DEFAULT_LLAMACPP_SERVICE_CONFIG } from '../../shared/llamacpp';
import { resolveLlamaCppHostServiceDefaults } from './llamacppNvidiaEnvironment';

vi.mock('./nvidiaSmi', () => ({ getNvidiaSmiSnapshot: async () => null }));

afterEach(() => vi.restoreAllMocks());

test('host service defaults use installed memory for both preflight and startup', async () => {
  vi.spyOn(os, 'totalmem').mockReturnValue(32 * 1024 ** 3);
  const config = await resolveLlamaCppHostServiceDefaults({
    ...DEFAULT_LLAMACPP_SERVICE_CONFIG,
    ctxSize: '',
  });
  expect(config.ctxSize).toBe('32768');
});

test('host service defaults preserve an explicitly configured context', async () => {
  vi.spyOn(os, 'totalmem').mockReturnValue(32 * 1024 ** 3);
  const config = await resolveLlamaCppHostServiceDefaults({
    ...DEFAULT_LLAMACPP_SERVICE_CONFIG,
    ctxSize: '65536',
  });
  expect(config.ctxSize).toBe('65536');
});

test('host service defaults scale cacheRam and threads for 64GB AGC2F host while respecting overrides', async () => {
  vi.spyOn(os, 'totalmem').mockReturnValue(64 * 1024 ** 3);
  vi.spyOn(os, 'cpus').mockReturnValue(new Array(24).fill({} as os.CpuInfo));

  const autoConfig = await resolveLlamaCppHostServiceDefaults({
    ...DEFAULT_LLAMACPP_SERVICE_CONFIG,
  });
  expect(autoConfig.cacheRam).toBe('16384');
  expect(autoConfig.threads).toBe('12');

  const explicitConfig = await resolveLlamaCppHostServiceDefaults({
    ...DEFAULT_LLAMACPP_SERVICE_CONFIG,
    cacheRam: '4096',
    threads: '8',
  });
  expect(explicitConfig.cacheRam).toBe('4096');
  expect(explicitConfig.threads).toBe('8');
});
