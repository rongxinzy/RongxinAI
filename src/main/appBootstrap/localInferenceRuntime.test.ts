import { afterEach, expect, test, vi } from 'vitest';

import { LOCAL_GPU_MAGPIE_PROVIDER_ID } from '../../shared/magpie/constants';

const mocks = vi.hoisted(() => {
  const release = vi.fn();
  const retainModel = vi.fn(() => release);
  const restorePinnedModelsOnStartup = vi.fn(async () => undefined);
  const shutdownForQuit = vi.fn();
  const readModelBindings = vi.fn(async () => ({ baseUrl: null, models: [] }));
  return {
    release,
    retainModel,
    restorePinnedModelsOnStartup,
    shutdownForQuit,
    readModelBindings,
    registerLlamaCppIpcHandlers: vi.fn(() => ({
      readModelBindings,
      retainModel,
      restorePinnedModelsOnStartup,
      shutdownForQuit,
    })),
    registerMarketplaceIpcHandlers: vi.fn(),
  };
});

vi.mock('../ipcHandlers/llamacpp', () => ({
  getLlamaCppServiceConfig: vi.fn(() => ({})),
  registerLlamaCppIpcHandlers: mocks.registerLlamaCppIpcHandlers,
}));

vi.mock('../ipcHandlers/marketplace', () => ({
  registerMarketplaceIpcHandlers: mocks.registerMarketplaceIpcHandlers,
}));

vi.mock('../libs/llamacppManager', () => ({
  LlamaCppManager: class {
    initializeModelsDir() {}
    listBackends() {
      return Promise.resolve([]);
    }
  },
}));

vi.mock('../libs/localModelCatalog', () => ({
  LOCAL_MODEL_CATALOG_FILE: 'catalog.json',
  LocalModelCatalog: class {},
}));

vi.mock('../libs/marketplaceService', () => ({
  MarketplaceService: class {},
}));

import {
  createLocalInferenceRuntime,
  extractLocalInferenceModelName,
  retainLocalInferenceModelForRun,
} from './localInferenceRuntime';

afterEach(() => {
  vi.clearAllMocks();
});

test('extractLocalInferenceModelName strips the local GPU provider prefix and handles nested names', () => {
  expect(extractLocalInferenceModelName(`${LOCAL_GPU_MAGPIE_PROVIDER_ID}/qwen-local`)).toBe(
    'qwen-local',
  );
  expect(
    extractLocalInferenceModelName(`${LOCAL_GPU_MAGPIE_PROVIDER_ID}/qwen/qwen3-8b-q4_k_m`),
  ).toBe('qwen/qwen3-8b-q4_k_m');
  expect(extractLocalInferenceModelName('qwen-local')).toBe('qwen-local');
  expect(extractLocalInferenceModelName(`${LOCAL_GPU_MAGPIE_PROVIDER_ID}/   `)).toBeNull();
  expect(extractLocalInferenceModelName('   ')).toBeNull();
});

test('retainLocalInferenceModelForRun returns a safe no-op before start and delegates while active', () => {
  const noopBeforeStart = retainLocalInferenceModelForRun(
    `${LOCAL_GPU_MAGPIE_PROVIDER_ID}/qwen-local`,
  );
  expect(() => noopBeforeStart()).not.toThrow();
  expect(mocks.retainModel).not.toHaveBeenCalled();

  const runtime = createLocalInferenceRuntime(() => ({}) as never);
  runtime.start({
    onLocalModelBindingsChanged: vi.fn(),
    onLanAccessChanged: vi.fn(),
    onLanAccessTokenRegenerated: vi.fn(),
  });
  expect(mocks.restorePinnedModelsOnStartup).toHaveBeenCalledOnce();

  const release = retainLocalInferenceModelForRun(`${LOCAL_GPU_MAGPIE_PROVIDER_ID}/qwen-local`);
  expect(mocks.retainModel).toHaveBeenCalledExactlyOnceWith('qwen-local');
  release();
  expect(mocks.release).toHaveBeenCalledOnce();

  runtime.stop(Promise.resolve());
  mocks.retainModel.mockClear();
  const noopAfterStop = retainLocalInferenceModelForRun(
    `${LOCAL_GPU_MAGPIE_PROVIDER_ID}/qwen-local`,
  );
  expect(() => noopAfterStop()).not.toThrow();
  expect(mocks.retainModel).not.toHaveBeenCalled();
});
