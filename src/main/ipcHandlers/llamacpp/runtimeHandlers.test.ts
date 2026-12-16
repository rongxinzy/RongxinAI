import { describe, expect, test, vi } from 'vitest';

import { LlamaCppGatewayAccessMode, type LlamaCppServiceConfig } from '../../../shared/llamacpp';
import { t } from '../../i18n';
import { LlamaCppServiceTransitionLock } from '../../libs/llamacppServiceTransitionLock';
import {
  LLAMACPP_SERVICE_CONFIG_KEY,
  registerLlamaCppRuntimeHandlers,
  type LlamaCppRuntimeHandlerContext,
} from './runtimeHandlers';

type HandlerFn = (...args: unknown[]) => unknown;

function createRuntimeHarness(overrides?: {
  initialConfig?: LlamaCppServiceConfig;
  hasModelWork?: () => boolean;
  applyConfigIfRunning?: ReturnType<typeof vi.fn>;
  regenerateLanToken?: ReturnType<typeof vi.fn>;
  onLanAccessChanged?: ReturnType<typeof vi.fn>;
  onLanAccessTokenRegenerated?: ReturnType<typeof vi.fn>;
}) {
  const handlers = new Map<string, HandlerFn>();
  const storeData = new Map<string, unknown>();
  if (overrides?.initialConfig) {
    storeData.set(LLAMACPP_SERVICE_CONFIG_KEY, overrides.initialConfig);
  }
  const serviceTransitionLock = new LlamaCppServiceTransitionLock();
  const refreshRunningModelBindings = vi
    .fn()
    .mockResolvedValue({ changed: true, hasRunningModels: true });
  const applyConfigIfRunning = overrides?.applyConfigIfRunning ?? vi.fn().mockResolvedValue({});
  const regenerateLanToken =
    overrides?.regenerateLanToken ?? vi.fn().mockResolvedValue('sk-lan-new');
  const onLanAccessChanged = overrides?.onLanAccessChanged ?? vi.fn().mockResolvedValue(undefined);
  const onLanAccessTokenRegenerated =
    overrides?.onLanAccessTokenRegenerated ?? vi.fn().mockResolvedValue(undefined);
  const abortStartupRestore = vi.fn();
  const restart = vi.fn().mockResolvedValue({
    status: 'running',
    managedByApp: true,
    checkedAt: new Date(0).toISOString(),
  });

  const ctx = {
    manager: { getModelsDir: () => '/models' },
    router: {
      applyConfigIfRunning,
      getLanToken: () => 'sk-lan-existing',
      regenerateLanToken,
      reconnect: vi.fn().mockResolvedValue(null),
      start: vi.fn(),
      restart,
    },
    residency: { reset: vi.fn() },
    serviceTransitionLock,
    runtimeInstallState: { snapshot: () => ({ active: false }) },
    getStore: () => ({
      get: (key: string) => storeData.get(key),
      set: (key: string, value: unknown) => void storeData.set(key, value),
      delete: (key: string) => void storeData.delete(key),
    }),
    resolveServiceConfig: () =>
      (storeData.get(LLAMACPP_SERVICE_CONFIG_KEY) ?? {}) as LlamaCppServiceConfig,
    runServiceTransition: <T>(action: () => Promise<T>) =>
      serviceTransitionLock.runExclusive(action, () => new Error('Service transition busy')),
    suspendBindingReads: async <T>(run: () => Promise<T>) => run(),
    refreshRunningModelBindings,
    scheduleStartupModelBindingSync: vi.fn(),
    changeModelsDir: vi.fn().mockResolvedValue(undefined),
    stopRuntime: vi.fn().mockResolvedValue(undefined),
    abortStartupRestore,
    hasModelWork: overrides?.hasModelWork ?? (() => false),
    onLanAccessChanged,
    onLanAccessTokenRegenerated,
    registerImpl: (method: string, fn: (...args: never[]) => unknown) => {
      handlers.set(method, fn as HandlerFn);
    },
  } as unknown as LlamaCppRuntimeHandlerContext;

  registerLlamaCppRuntimeHandlers(ctx);

  const invoke = <T>(method: string, ...args: unknown[]): Promise<T> =>
    Promise.resolve(handlers.get(method)!(undefined, ...args) as T);

  return {
    invoke,
    storeData,
    applyConfigIfRunning,
    refreshRunningModelBindings,
    abortStartupRestore,
    restart,
    onLanAccessChanged,
    onLanAccessTokenRegenerated,
  };
}

describe('registerLlamaCppRuntimeHandlers', () => {
  test('refreshes running model bindings immediately when gateway port changes', async () => {
    const { invoke, applyConfigIfRunning, refreshRunningModelBindings } = createRuntimeHarness({
      initialConfig: { port: '8080' },
    });

    await invoke('setServiceConfig', { port: '18080' });

    expect(applyConfigIfRunning).toHaveBeenCalledWith(expect.objectContaining({ port: '18080' }));
    expect(refreshRunningModelBindings).toHaveBeenCalledTimes(1);

    // Non-port config change does not trigger unnecessary binding refresh.
    refreshRunningModelBindings.mockClear();
    await invoke('setServiceConfig', { port: '18080', ctxSize: '32768' });
    expect(refreshRunningModelBindings).not.toHaveBeenCalled();
  });

  test('rejects LAN access toggle while active local inference work is in progress', async () => {
    const { invoke, storeData, onLanAccessChanged, applyConfigIfRunning } = createRuntimeHarness({
      initialConfig: { port: '8080', gatewayAccessMode: LlamaCppGatewayAccessMode.Local },
      hasModelWork: () => true,
    });

    await expect(
      invoke('setServiceConfig', {
        port: '8080',
        gatewayAccessMode: LlamaCppGatewayAccessMode.Lan,
        listenHost: '0.0.0.0',
      }),
    ).rejects.toThrow(t('llamacppLanAccessChangeBusy'));

    expect(onLanAccessChanged).not.toHaveBeenCalled();
    expect(applyConfigIfRunning).not.toHaveBeenCalled();
    expect(storeData.get(LLAMACPP_SERVICE_CONFIG_KEY)).toMatchObject({
      gatewayAccessMode: LlamaCppGatewayAccessMode.Local,
    });
  });

  test('serializes regenerateGatewayLanToken under serviceTransitionLock', async () => {
    const firstEntered = Promise.withResolvers<void>();
    const finishFirst = Promise.withResolvers<void>();
    const regenerateLanToken = vi.fn().mockImplementation(async () => {
      firstEntered.resolve();
      await finishFirst.promise;
      return 'sk-lan-rotated';
    });

    const { invoke, onLanAccessTokenRegenerated } = createRuntimeHarness({
      initialConfig: {
        port: '8080',
        gatewayAccessMode: LlamaCppGatewayAccessMode.Lan,
        listenHost: '0.0.0.0',
      },
      regenerateLanToken,
    });

    const first = invoke<{ token: string; lanAccessSynced: boolean }>('regenerateGatewayLanToken');
    await firstEntered.promise;

    // Concurrent rotation must be rejected by serviceTransitionLock rather than interleaving.
    await expect(invoke('regenerateGatewayLanToken')).rejects.toThrow('Service transition busy');

    finishFirst.resolve();
    await expect(first).resolves.toEqual({ token: 'sk-lan-rotated', lanAccessSynced: true });
    expect(onLanAccessTokenRegenerated).toHaveBeenCalledTimes(1);
  });

  test('aborts in-flight startup restore before restarting router', async () => {
    const order: string[] = [];
    const { invoke, abortStartupRestore, restart } = createRuntimeHarness();
    abortStartupRestore.mockImplementation(() => {
      order.push('abortStartupRestore');
    });
    restart.mockImplementation(async () => {
      order.push('router.restart');
      return {
        status: 'running',
        managedByApp: true,
        checkedAt: new Date(0).toISOString(),
      };
    });

    await invoke('restart');

    expect(order).toEqual(['abortStartupRestore', 'router.restart']);
  });
});
