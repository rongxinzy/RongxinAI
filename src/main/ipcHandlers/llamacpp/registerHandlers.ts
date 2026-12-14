// ipcMain handler registration for llama.cpp (#1069).
import { app, BrowserWindow } from 'electron';
import fs from 'fs';

import type { LlamaCppInstallProgress, LlamaCppServiceConfig } from '../../../shared/llamacpp';
import {
  LLAMACPP_RUNTIME_INSTALL_PROGRESS_ID,
  LlamaCppIpcChannel,
  LlamaCppOrchestrator,
} from '../../../shared/llamacpp';
import { llamacppContract } from '../../../shared/ipc/llamacppContract';
import { t } from '../../i18n';
import { handleIpcContract, handleIpcContractSubset } from '../../ipc/handleIpcContract';
import {
  buildLlamaCppRunningModelBindings,
  type LocalGpuSnapshot,
} from '../../libs/llamacppAgentBinding';
import { LlamaCppManager } from '../../libs/llamacppManager';
import { LlamaCppModelDaemonController } from '../../libs/llamacppModelDaemonController';
import type { LlamaCppModelOrchestrator } from '../../libs/llamacppModelOrchestrator';
import {
  LlamaCppModelResidencyManager,
  LlamaCppModelResidencyState,
} from '../../libs/llamacppModelResidencyManager';
import { LlamaCppRouterOrchestrator } from '../../libs/llamacppRouterOrchestrator';
import { createLlamaCppRuntimeInstallState } from '../../libs/llamacppRuntimeInstallState';
import { LlamaCppServiceTransitionLock } from '../../libs/llamacppServiceTransitionLock';
import { resolveLlamaCppHostServiceDefaults } from '../../libs/llamacppNvidiaEnvironment';
import type { SqliteStore } from '../../sqliteStore';
import { registerLlamaCppModelLaunchLogIpcHandlers } from '../llamacppModelLaunchLogs';
import { getLlamaCppModelPreferences, getLlamaCppServiceConfig } from './config';
import {
  broadcastLlamaCppModelResidencyState,
  enrichRunningModelsWithLocalMeta,
  recordLocalModelMeta,
  waitForLlamaCppModelUnloadConfirmation,
  waitForLlamaCppStartupModelBindings,
  type LlamaCppLocalModelMeta,
  type LlamaCppModelBindingRefreshResult,
} from './helpers';
import { registerLlamaCppModelHandlers } from './modelHandlers';
import {
  LLAMACPP_SERVICE_CONFIG_KEY,
  LlamaCppServiceStatus,
  registerLlamaCppRuntimeHandlers,
} from './runtimeHandlers';

export function registerLlamaCppIpcHandlers(
  manager: LlamaCppManager,
  options: {
    getStore: () => SqliteStore;
    onModelBindingsChanged?: (
      baseUrl: string | null,
      models: readonly import('../../libs/llamacppAgentBinding').LlamaCppRunningModelBinding[],
    ) => void | Promise<void>;
    /** Notified when the LAN access toggle or its token changes so the model gateway follows. */
    onLanAccessChanged?: () => void | Promise<void>;
    /** Notified after a LAN token regeneration so the imported gateway key is replaced. */
    onLanAccessTokenRegenerated?: () => void | Promise<void>;
  },
) {
  let closing = false;
  const pending = new Set<Promise<unknown>>();
  const runWhileOpen = async <T>(run: () => T): Promise<Awaited<T>> => {
    if (closing) throw new Error(t('llamacppLoadModelServiceUnavailable'));
    const operation = Promise.resolve(run());
    pending.add(operation);
    try {
      return await operation;
    } finally {
      pending.delete(operation);
    }
  };
  const broadcast = (channel: string, payload: unknown): void => {
    BrowserWindow.getAllWindows().forEach(win => {
      if (win.isDestroyed()) return;
      win.webContents.send(channel, payload);
    });
  };
  const localModelMetaByName = new Map<string, LlamaCppLocalModelMeta>();
  const lastUsedAtByModel = new Map<string, number>();
  const hydrateLocalModelMeta = async (
    runningModels: Awaited<ReturnType<LlamaCppModelOrchestrator['listRunningModels']>>,
  ): Promise<void> => {
    if (runningModels.length === 0 || typeof manager.listLocalModels !== 'function') return;
    const missingMeta = runningModels.some(model => {
      const key = (model.name || model.model || model.id || '').trim();
      return (
        key.length > 0 &&
        !localModelMetaByName.has(key) &&
        (model.supportsThinkingToggle === undefined || model.mmprojPath === undefined)
      );
    });
    if (!missingMeta) return;
    const localModels = await manager.listLocalModels().catch((): null => null);
    if (Array.isArray(localModels)) {
      recordLocalModelMeta(localModels, localModelMetaByName);
    }
  };
  const projectBindings = (
    runningModels: Awaited<ReturnType<LlamaCppModelOrchestrator['listRunningModels']>>,
  ) =>
    buildLlamaCppRunningModelBindings(
      enrichRunningModelsWithLocalMeta(runningModels, localModelMetaByName),
      getLlamaCppModelPreferences(options.getStore()),
    );
  const updateRunningModelBindings = async (
    runningModels: Parameters<typeof projectBindings>[0],
    baseUrl = daemon.gatewayBaseUrl(),
  ): Promise<boolean> => {
    if (closing) return false;
    await options.onModelBindingsChanged?.(baseUrl, projectBindings(runningModels));
    broadcast(LlamaCppIpcChannel.ModelBindingsChanged, undefined);
    return true;
  };

  const readCurrentBindingState = async () => {
    const generation = bindingRefreshGeneration;
    const isCurrent = () =>
      !closing && !bindingRefreshSuppressed && generation === bindingRefreshGeneration;
    if (!isCurrent()) return;
    try {
      const snapshot = await daemon.reconnect();
      if (isCurrent()) {
        return {
          runningModels: snapshot?.runningModels ?? [],
          baseUrl: snapshot?.gatewayBaseUrl ?? null,
        };
      }
    } catch (error) {
      if (isCurrent()) throw error;
    }
  };

  const refreshRunningModelBindings = async (
    input: { preserveExistingWhenEmpty?: boolean } = {},
  ): Promise<LlamaCppModelBindingRefreshResult> => {
    if (closing || bindingRefreshSuppressed) {
      return { changed: false, hasRunningModels: false };
    }
    const refreshGeneration = bindingRefreshGeneration;
    try {
      const snapshot = await readCurrentBindingState();
      if (!snapshot || closing || refreshGeneration !== bindingRefreshGeneration) {
        return { changed: false, hasRunningModels: false };
      }
      const { runningModels, baseUrl } = snapshot;
      if (input.preserveExistingWhenEmpty && runningModels.length === 0) {
        // Router health can precede automatic model loading; do not erase bindings during that gap.
        return { changed: false, hasRunningModels: false };
      }
      await hydrateLocalModelMeta(runningModels);
      if (closing || bindingRefreshSuppressed || refreshGeneration !== bindingRefreshGeneration) {
        return { changed: false, hasRunningModels: false };
      }
      for (const model of runningModels) {
        const modelName = (model.name || model.model || model.id || '').trim();
        const residencySnapshot = modelName ? residency.getSnapshot(modelName) : undefined;
        if (
          modelName &&
          (!residencySnapshot || residencySnapshot.state === LlamaCppModelResidencyState.Unloaded)
        ) {
          residency.markReady(modelName);
        }
      }
      return {
        changed: await updateRunningModelBindings(runningModels, baseUrl),
        hasRunningModels: runningModels.length > 0,
      };
    } catch (error) {
      if (closing || bindingRefreshSuppressed || refreshGeneration !== bindingRefreshGeneration) {
        return { changed: false, hasRunningModels: false };
      }
      // Fail closed in the unified catalog while the local runtime cannot be reached.
      await options.onModelBindingsChanged?.(null, []);
      console.warn(
        '[LlamaCpp] skipped model binding refresh because running models could not be read:',
        error,
      );
      return { changed: false, hasRunningModels: false };
    }
  };

  const sendProgress = (progress: LlamaCppInstallProgress) =>
    broadcast(LlamaCppIpcChannel.InstallProgress, progress);
  const { sendModelLaunchLog } = registerLlamaCppModelLaunchLogIpcHandlers({
    broadcast,
  });
  const resolveServiceConfig = () => {
    const config = getLlamaCppServiceConfig(options.getStore());
    return {
      ...config,
      modelsDir: config.modelsDir?.trim() || manager.getModelsDir(),
    };
  };
  const createDaemonOrchestrator = (): LlamaCppModelOrchestrator =>
    new LlamaCppModelDaemonController({
      userDataPath: app.getPath('userData'),
      getStore: options.getStore,
      getServiceConfig: resolveServiceConfig,
    });
  let loadModelOnDemandImpl = async (_modelName: string): Promise<void> => {
    throw new Error(t('llamacppLoadModelServiceUnavailable'));
  };
  const createRouterOrchestrator = (): LlamaCppRouterOrchestrator =>
    new LlamaCppRouterOrchestrator({
      userDataPath: app.getPath('userData'),
      getStore: options.getStore,
      getServiceConfig: resolveServiceConfig,
      getModelsDir: () => manager.getModelsDir(),
      stopPreviousDaemon: async () => {
        const leftover = createDaemonOrchestrator();
        if (await leftover.reconnect({ requireResponsive: true })) await leftover.stopService();
      },
      acquireModelLease: (modelName, load) => {
        if (closing || serviceTransitionLock.isActive())
          throw new Error(t('llamacppLoadModelServiceUnavailable'));
        lastUsedAtByModel.set(modelName.trim(), Date.now());
        return runWhileOpen(() => residency.acquire(modelName, load));
      },
      loadModelOnDemand: async modelName => {
        await loadModelOnDemandImpl(modelName);
      },
      resolveServiceConfigDefaults: resolveLlamaCppHostServiceDefaults,
      onModelEvicted: modelName => residency.markUnloaded(modelName),
      onRouterExited: () => {
        if (closing) return;
        residency.reset();
        void refreshRunningModelBindings().catch(error => {
          console.warn('[LlamaCpp] failed to refresh bindings after router exit:', error);
        });
      },
    });
  // The implementation is chosen once, at registration, from the config's
  // `orchestrator` field (default router); a switch takes effect on the next
  // app start. `daemon` keeps its name so call sites stay unchanged.
  const useRouterOrchestrator = resolveServiceConfig().orchestrator !== LlamaCppOrchestrator.Daemon;
  const routerOrchestrator = useRouterOrchestrator ? createRouterOrchestrator() : null;
  const daemon: LlamaCppModelOrchestrator = routerOrchestrator ?? createDaemonOrchestrator();
  const readRunningModels = async () => (await daemon.reconnect())?.runningModels ?? [];
  const residency = new LlamaCppModelResidencyManager({
    getPolicy: modelName =>
      closing ? undefined : getLlamaCppModelPreferences(options.getStore())[modelName]?.residency,
    isModelActuallyLoaded: async modelName => {
      if (closing) return false;
      const running = await readRunningModels().catch((): null => null);
      if (!running) return false;
      return running.some(
        (model: Awaited<ReturnType<typeof readRunningModels>>[number]) =>
          (model.name || model.model || model.id || '').trim() === modelName,
      );
    },
    unload: modelName =>
      runWhileOpen(async () => {
        await daemon.stopModel(modelName);
        const confirmation = await waitForLlamaCppModelUnloadConfirmation({
          modelName,
          listRunningModels: readRunningModels,
        });
        await updateRunningModelBindings(confirmation.runningModels);
      }),
    onStateChanged: snapshot => broadcastLlamaCppModelResidencyState(broadcast, snapshot),
  });
  const serviceTransitionLock = new LlamaCppServiceTransitionLock();
  const runServiceTransition = async <T>(action: () => Promise<T>): Promise<T> =>
    await serviceTransitionLock.runExclusive(
      action,
      () => new Error(t('llamacppLoadModelServiceUnavailable')),
    );
  let bindingRefreshSuppressed = false;
  let bindingRefreshGeneration = 0;
  let startupBindingSyncGeneration = 0;

  const suspendBindingReads = async <T>(run: () => Promise<T>): Promise<T> => {
    bindingRefreshSuppressed = true;
    bindingRefreshGeneration += 1;
    startupBindingSyncGeneration += 1;
    try {
      return await run();
    } finally {
      bindingRefreshSuppressed = false;
    }
  };

  const scheduleStartupModelBindingSync = (): void => {
    if (closing) return;
    const syncGeneration = ++startupBindingSyncGeneration;
    void waitForLlamaCppStartupModelBindings({
      refresh: () =>
        runWhileOpen(
          async () =>
            (await refreshRunningModelBindings({ preserveExistingWhenEmpty: true }))
              .hasRunningModels,
        ),
      isCurrent: () => syncGeneration === startupBindingSyncGeneration,
    });
  };

  let hasActiveModelLoad = () => false;

  const changeModelsDir = async (
    store: SqliteStore,
    previous: LlamaCppServiceConfig | undefined,
    next: LlamaCppServiceConfig,
  ): Promise<void> => {
    if (hasActiveModelLoad()) throw new Error(t('llamacppLoadModelInProgress'));
    if (next.modelsDir) await fs.promises.mkdir(next.modelsDir, { recursive: true });
    try {
      await suspendBindingReads(async () => {
        const runtime = await daemon.reconnect({ requireResponsive: true }).catch(error => {
          throw new Error(t('llamacppLoadModelServiceUnavailable'), { cause: error });
        });
        store.set(LLAMACPP_SERVICE_CONFIG_KEY, next);
        if (runtime?.status.status !== LlamaCppServiceStatus.Running) return;
        residency.reset();
        try {
          const status = await daemon.restart(resolveServiceConfig());
          if (status.status !== LlamaCppServiceStatus.Running) {
            throw new Error(status.error || t('llamacppServiceStartupUnknown'));
          }
        } catch (error) {
          if (previous) store.set(LLAMACPP_SERVICE_CONFIG_KEY, previous);
          else store.delete(LLAMACPP_SERVICE_CONFIG_KEY);
          throw error;
        }
      });
    } finally {
      await refreshRunningModelBindings();
    }
  };

  const runtimeInstallState = createLlamaCppRuntimeInstallState();
  manager.on('install-progress', progress => {
    if (progress.modelId === LLAMACPP_RUNTIME_INSTALL_PROGRESS_ID) {
      runtimeInstallState.update(progress);
    }
    sendProgress(progress);
  });

  const stopRuntime = async (requireIdle = false) => {
    await suspendBindingReads(() => daemon.stopService({ requireIdle }));
    residency.reset();
    await updateRunningModelBindings([], null);
  };
  const hasModelWork = () => hasActiveModelLoad() || residency.hasActiveWork();

  const impls: Record<string, unknown> = {};
  const registerImpl = (method: string, fn: (...args: never[]) => unknown): void => {
    impls[method] = (...args: never[]) => runWhileOpen(() => fn(...args));
  };

  const runtimeControl = registerLlamaCppRuntimeHandlers({
    manager,
    daemon,
    residency,
    serviceTransitionLock,
    runtimeInstallState,
    getStore: options.getStore,
    resolveServiceConfig,
    runServiceTransition,
    suspendBindingReads,
    refreshRunningModelBindings,
    scheduleStartupModelBindingSync,
    changeModelsDir,
    stopRuntime,
    hasModelWork,
    onLanAccessChanged: options.onLanAccessChanged,
    onLanAccessTokenRegenerated: options.onLanAccessTokenRegenerated,
    registerImpl,
  });

  const modelControl = registerLlamaCppModelHandlers({
    manager,
    daemon,
    routerOrchestrator,
    residency,
    serviceTransitionLock,
    localModelMetaByName,
    lastUsedAtByModel,
    getStore: options.getStore,
    runServiceTransition,
    readRunningModels,
    updateRunningModelBindings,
    refreshRunningModelBindings,
    sendProgress,
    sendModelLaunchLog,
    registerImpl,
  });
  hasActiveModelLoad = modelControl.hasActiveModelLoad;
  loadModelOnDemandImpl = async modelName => {
    await modelControl.loadModelCore({ model: modelName });
  };
  const initializeBindings = async () => {
    await routerOrchestrator?.finishDaemonHandoff();
    await refreshRunningModelBindings();
  };
  void runWhileOpen(initializeBindings).catch(error => {
    console.error('[LlamaCpp] Failed to initialize local inference bindings:', error);
  });

  handleIpcContractSubset(
    llamacppContract,
    impls as Parameters<typeof handleIpcContract<typeof llamacppContract>>[1],
  );

  return {
    readModelBindings: (): Promise<LocalGpuSnapshot> =>
      runWhileOpen(async () => {
        const running = await readCurrentBindingState();
        if (running) await hydrateLocalModelMeta(running.runningModels);
        return {
          baseUrl: running?.baseUrl ?? null,
          models: running ? projectBindings(running.runningModels) : [],
        };
      }),
    retainModel: (modelName: string): (() => void) => residency.retainModel(modelName),
    shutdownForQuit(readyToStop?: Promise<void>) {
      closing = true;
      bindingRefreshGeneration += 1;
      startupBindingSyncGeneration += 1;
      modelControl.abortAll();
      runtimeControl.abortRuntimeInstall();
      residency.dispose();
      const issued = Promise.withResolvers<void>();
      const stopped = (async () => {
        try {
          await readyToStop;
          return daemon.shutdownForQuit();
        } finally {
          // The orchestrator reads its shutdown settings before returning its promise.
          issued.resolve();
        }
      })();
      const drained = Promise.allSettled([issued.promise, ...pending]).then(() => {
        residency.dispose();
      });
      return { drained, stopped };
    },
  };
}

export {
  enforceLlamaCppParallelTwo,
  getLlamaCppModelPreferences,
  getLlamaCppServiceConfig,
  sanitizeLlamaCppModelPreference,
  sanitizeLlamaCppServiceConfig,
  shouldRefreshLlamaCppModelBindings,
} from './config';
