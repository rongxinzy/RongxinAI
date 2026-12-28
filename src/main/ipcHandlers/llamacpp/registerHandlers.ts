// ipcMain handler registration for llama.cpp (#1069).
import { addAbortListener } from 'node:events';
import { app, BrowserWindow } from 'electron';
import fs from 'fs';
import path from 'node:path';
import { isPathInside } from '../../pathContainment';

import type { LlamaCppInstallProgress, LlamaCppServiceConfig } from '../../../shared/llamacpp';
import {
  LLAMACPP_RUNTIME_INSTALL_PROGRESS_ID,
  LlamaCppIpcChannel,
  LlamaCppModelResidencyMode,
} from '../../../shared/llamacpp';
import { llamacppContract } from '../../../shared/ipc/llamacppContract';
import { t } from '../../i18n';
import { handleIpcContract, handleIpcContractSubset } from '../../ipc/handleIpcContract';
import {
  buildLlamaCppRunningModelBindings,
  type LocalGpuSnapshot,
} from '../../libs/llamacppAgentBinding';
import { LlamaCppManager } from '../../libs/llamacppManager';
import {
  LlamaCppModelResidencyManager,
  LlamaCppModelResidencyState,
} from '../../libs/llamacppModelResidencyManager';
import { LlamaCppRouterOrchestrator } from '../../libs/llamacppRouterOrchestrator';
import { createLlamaCppRuntimeInstallState } from '../../libs/llamacppRuntimeInstallState';
import { findLlamaCppExecutable } from '../../libs/llamacppRuntimePaths';
import { LlamaCppServiceTransitionLock } from '../../libs/llamacppServiceTransitionLock';
import { resolveLlamaCppHostServiceDefaults } from '../../libs/llamacppNvidiaEnvironment';
import type { SqliteStore } from '../../sqliteStore';
import { registerLlamaCppModelLaunchLogIpcHandlers } from '../llamacppModelLaunchLogs';
import { getLlamaCppModelPreferences, getLlamaCppServiceConfig } from './config';
import {
  broadcastLlamaCppModelResidencyState,
  enrichRunningModelsWithLocalMeta,
  parsePositiveConfigInt,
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
    runningModels: Awaited<ReturnType<LlamaCppRouterOrchestrator['listRunningModels']>>,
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
    runningModels: Awaited<ReturnType<LlamaCppRouterOrchestrator['listRunningModels']>>,
  ) =>
    buildLlamaCppRunningModelBindings(
      enrichRunningModelsWithLocalMeta(runningModels, localModelMetaByName),
      getLlamaCppModelPreferences(options.getStore()),
    );
  const updateRunningModelBindings = async (
    runningModels: Parameters<typeof projectBindings>[0],
    baseUrl = router.gatewayBaseUrl(),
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
      const snapshot = await router.reconnect();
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
  const { clearModelLaunchLog, sendModelLaunchLog, createRouterLogWriter } =
    registerLlamaCppModelLaunchLogIpcHandlers({
      broadcast,
    });
  const resolveServiceConfig = () => {
    const config = getLlamaCppServiceConfig(options.getStore());
    return {
      ...config,
      modelsDir: config.modelsDir?.trim() || manager.getModelsDir(),
    };
  };
  let loadModelOnDemandImpl = async (_modelName: string, _signal?: AbortSignal): Promise<void> => {
    throw new Error(t('llamacppLoadModelServiceUnavailable'));
  };
  const router = new LlamaCppRouterOrchestrator({
    userDataPath: app.getPath('userData'),
    getStore: options.getStore,
    getServiceConfig: resolveServiceConfig,
    getModelsDir: () => manager.getModelsDir(),
    createModelLogWriter: createRouterLogWriter,
    acquireModelLease: (modelName, load, signal) => {
      if (closing || serviceTransitionLock.isActive())
        throw new Error(t('llamacppLoadModelServiceUnavailable'));
      lastUsedAtByModel.set(modelName.trim(), Date.now());
      return runWhileOpen(() => residency.acquire(modelName, load, { signal }));
    },
    loadModelOnDemand: async (modelName, signal) => {
      await loadModelOnDemandImpl(modelName, signal);
    },
    resolveServiceConfigDefaults: resolveLlamaCppHostServiceDefaults,
    onRouterExited: () => {
      if (closing) return;
      residency.reset();
      void refreshRunningModelBindings().catch(error => {
        console.warn('[LlamaCpp] failed to refresh bindings after router exit:', error);
      });
    },
  });
  const readRunningModels = async () => (await router.reconnect())?.runningModels ?? [];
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
        await router.stopModel(modelName);
        const confirmation = await waitForLlamaCppModelUnloadConfirmation({
          modelName,
          listRunningModels: readRunningModels,
        });
        await updateRunningModelBindings(confirmation.runningModels);
        if (!confirmation.confirmed) {
          throw new Error(`Unload confirmation pending for ${modelName}`);
        }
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
  let abortActiveModelLoad = () => {};
  let serviceGeneration = 0;
  const getServiceGeneration = () => serviceGeneration;
  const bumpServiceGeneration = () => {
    serviceGeneration += 1;
  };

  const changeModelsDir = async (
    store: SqliteStore,
    previous: LlamaCppServiceConfig | undefined,
    next: LlamaCppServiceConfig,
  ): Promise<void> => {
    if (hasActiveModelLoad()) throw new Error(t('llamacppModelLoadInProgress'));
    if (residency.hasActiveWork()) {
      throw new Error(t('llamacppModelsDirChangeBusy'));
    }
    if (next.modelsDir) {
      if (app.isPackaged && process.platform === 'win32') {
        const root = path.dirname(path.dirname(process.execPath));
        const target = await fs.promises.realpath(next.modelsDir).catch(() => next.modelsDir!);
        if (isPathInside(target, root) || isPathInside(root, target)) {
          throw new Error(t('llamacppModelsDirInsideInstall'));
        }
      }
      await fs.promises.mkdir(next.modelsDir, { recursive: true });
    }
    try {
      await suspendBindingReads(async () => {
        const runtime = await router.reconnect({ requireResponsive: true }).catch(error => {
          throw new Error(t('llamacppLoadModelServiceUnavailable'), { cause: error });
        });
        store.set(LLAMACPP_SERVICE_CONFIG_KEY, next);
        if (runtime?.status.status !== LlamaCppServiceStatus.Running) return;
        residency.reset();
        try {
          const status = await router.restart(resolveServiceConfig());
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

  let startupRestoreController: AbortController | null = null;
  let startupRestorePromise: Promise<void> | null = null;
  const abortStartupRestore = () => {
    startupRestoreController?.abort();
  };
  const stopRuntime = async () => {
    bumpServiceGeneration();
    abortStartupRestore();
    abortActiveModelLoad();
    await suspendBindingReads(() => router.stopService());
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
    router,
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
    abortStartupRestore,
    abortActiveModelLoad: () => abortActiveModelLoad(),
    bumpServiceGeneration,
    hasModelWork,
    onLanAccessChanged: options.onLanAccessChanged,
    onLanAccessTokenRegenerated: options.onLanAccessTokenRegenerated,
    registerImpl,
  });

  const modelControl = registerLlamaCppModelHandlers({
    manager,
    router,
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
    clearModelLaunchLog,
    getServiceGeneration,
    isClosing: () => closing,
    registerImpl,
  });
  hasActiveModelLoad = modelControl.hasActiveModelLoad;
  abortActiveModelLoad = modelControl.abortActiveModelLoad;
  loadModelOnDemandImpl = async (modelName, signal) => {
    await modelControl.loadModelCore({ model: modelName }, signal);
  };
  void runWhileOpen(() => refreshRunningModelBindings()).catch(error => {
    console.error('[LlamaCpp] Failed to initialize local inference bindings:', error);
  });

  handleIpcContractSubset(
    llamacppContract,
    impls as Parameters<typeof handleIpcContract<typeof llamacppContract>>[1],
  );

  const restorePinnedModelsOnStartup = (): Promise<void> => {
    if (closing) return Promise.resolve();
    if (startupRestorePromise) return startupRestorePromise;

    const preferences = getLlamaCppModelPreferences(options.getStore());
    const pinnedNames = Object.entries(preferences)
      .filter(
        ([, preference]) => preference?.residency?.mode === LlamaCppModelResidencyMode.Forever,
      )
      .map(([modelName]) => modelName.trim())
      .filter(Boolean)
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    if (pinnedNames.length === 0) return Promise.resolve();

    const controller = new AbortController();
    startupRestoreController = controller;
    const { signal } = controller;

    const task = runWhileOpen(async () => {
      const serviceConfig = resolveServiceConfig();
      let executablePath: string | null = null;
      try {
        const executablePromise = findLlamaCppExecutable(serviceConfig);
        void executablePromise.catch((): undefined => undefined);
        const aborted = Promise.withResolvers<never>();
        const listener = addAbortListener(signal, () => {
          aborted.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        });
        try {
          executablePath = await Promise.race([executablePromise, aborted.promise]);
        } finally {
          listener[Symbol.dispose]();
        }
      } catch (error) {
        if (closing || signal.aborted) return;
        console.warn(
          '[LlamaCppStartup] Skipping pinned model auto-load because runtime availability could not be verified:',
          error,
        );
        return;
      }
      if (closing || signal.aborted) return;
      if (!executablePath) {
        console.log(
          '[LlamaCppStartup] Skipping pinned model auto-load because the local inference runtime is not installed.',
        );
        return;
      }

      let localModels: Awaited<ReturnType<LlamaCppManager['listLocalModels']>>;
      try {
        localModels = await manager.listLocalModels(signal);
      } catch (error) {
        if (closing || signal.aborted) return;
        console.warn(
          '[LlamaCppStartup] Skipping pinned model auto-load because local models could not be listed:',
          error,
        );
        return;
      }
      if (closing || signal.aborted) return;
      recordLocalModelMeta(localModels, localModelMetaByName);

      const installedPinnedNames: string[] = [];
      const seenCanonicalNames = new Set<string>();
      for (const pinnedName of pinnedNames) {
        const matched = localModels.find(
          model =>
            (model.name === pinnedName || model.id === pinnedName || model.model === pinnedName) &&
            Boolean(model.path),
        );
        if (!matched) continue;
        const canonicalName = (matched.name || matched.id || matched.model || pinnedName).trim();
        if (!canonicalName || seenCanonicalNames.has(canonicalName)) continue;
        seenCanonicalNames.add(canonicalName);
        installedPinnedNames.push(pinnedName);
      }

      const modelsMax = parsePositiveConfigInt(serviceConfig.modelsMax);
      const candidates =
        modelsMax !== undefined ? installedPinnedNames.slice(0, modelsMax) : installedPinnedNames;
      if (candidates.length === 0) return;

      for (const modelName of candidates) {
        if (closing || signal.aborted) break;
        const latestPolicy = getLlamaCppModelPreferences(options.getStore())[modelName]?.residency;
        if (latestPolicy?.mode !== LlamaCppModelResidencyMode.Forever) continue;

        const snapshot = residency.getSnapshot(modelName);
        const alreadyTracked =
          snapshot !== undefined &&
          (snapshot.state === LlamaCppModelResidencyState.Ready ||
            snapshot.state === LlamaCppModelResidencyState.InUse ||
            snapshot.state === LlamaCppModelResidencyState.Loading);
        const alreadyRunning = router
          .getCachedRunningModels()
          .some(model => (model.name || model.model || model.id || '').trim() === modelName);
        if (alreadyTracked || alreadyRunning) continue;

        try {
          await residency.ensureReady(modelName, async () => {
            if (closing || signal.aborted) {
              throw new DOMException('Startup restore cancelled', 'AbortError');
            }
            await modelControl.loadModelCore({ model: modelName }, signal);
          });
        } catch (error) {
          if (closing || signal.aborted) break;
          console.warn(`[LlamaCppStartup] Failed to auto-load pinned model ${modelName}:`, error);
        }
      }
    })
      .catch(error => {
        if (!closing && !signal.aborted) {
          console.warn(
            '[LlamaCppStartup] Unexpected failure during pinned model auto-load:',
            error,
          );
        }
      })
      .finally(() => {
        if (startupRestoreController === controller) startupRestoreController = null;
        if (startupRestorePromise === task) startupRestorePromise = null;
      });

    startupRestorePromise = task;
    return task;
  };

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
    restorePinnedModelsOnStartup,
    shutdownForQuit(readyToStop?: Promise<void>) {
      closing = true;
      bumpServiceGeneration();
      bindingRefreshGeneration += 1;
      startupBindingSyncGeneration += 1;
      abortStartupRestore();
      modelControl.abortAll();
      runtimeControl.abortRuntimeInstall();
      residency.dispose();
      const issued = Promise.withResolvers<void>();
      const stopped = (async () => {
        try {
          await readyToStop;
          return router.shutdownForQuit();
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
