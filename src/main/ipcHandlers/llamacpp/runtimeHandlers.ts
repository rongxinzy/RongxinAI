import { BrowserWindow, dialog } from 'electron';

import type {
  LlamaCppBackendRef,
  LlamaCppRuntimeInstallSnapshot,
  LlamaCppServiceConfig,
  LlamaCppStatusSnapshot,
} from '../../../shared/llamacpp';
import { LlamaCppBackendError } from '../../../shared/llamacpp';
import { t } from '../../i18n';
import { readCurrentBackendRef, syncCurrentBackend } from '../../libs/llamacppBackendManager';
import { removeCurrentBackendLink } from '../../libs/llamacppBackendManager/paths';
import { switchLlamaCppBackend } from '../../libs/llamacppBackendVersionSwitch';
import type { LlamaCppManager } from '../../libs/llamacppManager';
import { resolveLlamaCppGatewayPort } from '../../libs/llamacppModelGateway';
import type { LlamaCppModelResidencyManager } from '../../libs/llamacppModelResidencyManager';
import type { LlamaCppRouterOrchestrator } from '../../libs/llamacppRouterOrchestrator';
import type { createLlamaCppRuntimeInstallState } from '../../libs/llamacppRuntimeInstallState';
import { getUserLlamaCppRuntimeRoot } from '../../libs/llamacppRuntimePaths';
import type { LlamaCppServiceTransitionLock } from '../../libs/llamacppServiceTransitionLock';
import { isLlamaCppLanAccessEnabled } from '../../magpie/lanAccess';
import type { SqliteStore } from '../../sqliteStore';
import {
  getLlamaCppServiceConfig,
  sanitizeLlamaCppBackendRef,
  sanitizeLlamaCppServiceConfig,
} from './config';
import type { LlamaCppModelBindingRefreshResult } from './helpers';

export const LLAMACPP_SERVICE_CONFIG_KEY = 'llamacpp_service_config';

export const LlamaCppServiceStatus = {
  Running: 'running',
  Stopped: 'stopped',
} as const;

export interface LlamaCppRuntimeHandlerContext {
  manager: LlamaCppManager;
  router: LlamaCppRouterOrchestrator;
  residency: LlamaCppModelResidencyManager;
  serviceTransitionLock: LlamaCppServiceTransitionLock;
  runtimeInstallState: ReturnType<typeof createLlamaCppRuntimeInstallState>;
  getStore: () => SqliteStore;
  resolveServiceConfig: () => LlamaCppServiceConfig;
  runServiceTransition: <T>(action: () => Promise<T>) => Promise<T>;
  suspendBindingReads: <T>(run: () => Promise<T>) => Promise<T>;
  refreshRunningModelBindings: (input?: {
    preserveExistingWhenEmpty?: boolean;
  }) => Promise<LlamaCppModelBindingRefreshResult>;
  scheduleStartupModelBindingSync: () => void;
  changeModelsDir: (
    store: SqliteStore,
    previous: LlamaCppServiceConfig | undefined,
    next: LlamaCppServiceConfig,
  ) => Promise<void>;
  stopRuntime: () => Promise<void>;
  abortStartupRestore: () => void;
  abortActiveModelLoad?: () => void;
  bumpServiceGeneration?: () => void;
  hasModelWork: () => boolean;
  onLanAccessChanged?: () => void | Promise<void>;
  onLanAccessTokenRegenerated?: () => void | Promise<void>;
  registerImpl: (method: string, fn: (...args: never[]) => unknown) => void;
}

export function registerLlamaCppRuntimeHandlers(ctx: LlamaCppRuntimeHandlerContext): {
  abortRuntimeInstall: () => void;
} {
  type RuntimeInstallResult = Awaited<ReturnType<LlamaCppManager['installRuntime']>>;
  let runtimeInstallController: AbortController | null = null;
  let activeRuntimeInstall: Promise<RuntimeInstallResult> | null = null;

  const readServiceStatus = async (): Promise<LlamaCppStatusSnapshot> => {
    return (
      (await ctx.router.reconnect())?.status ?? {
        status: LlamaCppServiceStatus.Stopped,
        managedByApp: true,
        checkedAt: new Date().toISOString(),
      }
    );
  };

  const runRuntimeInstall = (
    install: (signal: AbortSignal) => Promise<RuntimeInstallResult>,
  ): Promise<RuntimeInstallResult> => {
    if (activeRuntimeInstall) return activeRuntimeInstall;
    if (ctx.serviceTransitionLock.isActive()) {
      const error = LlamaCppBackendError.SwitchRequiresStoppedService;
      return Promise.resolve({
        success: false,
        error,
        plan: { kind: 'needs-manual', message: error },
      });
    }
    const controller = new AbortController();
    ctx.runtimeInstallState.start();
    runtimeInstallController = controller;
    const installPromise = install(controller.signal).finally(() => {
      ctx.runtimeInstallState.finish();
      if (activeRuntimeInstall === installPromise) activeRuntimeInstall = null;
      if (runtimeInstallController === controller) runtimeInstallController = null;
    });
    activeRuntimeInstall = installPromise;
    return installPromise;
  };

  const activateBackend = (ref: LlamaCppBackendRef, signal: AbortSignal) =>
    ctx.runServiceTransition(async () => {
      signal.throwIfAborted();
      const root = getUserLlamaCppRuntimeRoot();
      const previous = readCurrentBackendRef(root);
      if (previous?.versionBackend === ref.versionBackend) return;
      try {
        await ctx.suspendBindingReads(() =>
          switchLlamaCppBackend({
            runtime: ctx.router,
            busy: ctx.hasModelWork,
            activate: () => {
              signal.throwIfAborted();
              syncCurrentBackend(root, ref);
              ctx.residency.reset();
            },
            restore: () =>
              previous ? syncCurrentBackend(root, previous) : removeCurrentBackendLink(root),
          }),
        );
      } finally {
        await ctx.refreshRunningModelBindings();
      }
    });

  const installRuntime = (ref?: LlamaCppBackendRef) =>
    runRuntimeInstall(signal => {
      const installOptions = {
        signal,
        activate: (backend: LlamaCppBackendRef) => activateBackend(backend, signal),
      };
      return ref
        ? ctx.manager.setBackendSelection(ref, installOptions)
        : ctx.manager.installRuntime(installOptions);
    });

  const uninstallRuntime = (ref?: LlamaCppBackendRef) =>
    ctx.runServiceTransition(async () => {
      if (activeRuntimeInstall) throw new Error(LlamaCppBackendError.SwitchRequiresStoppedService);
      await ctx.router.reconnect({ requireResponsive: true });
      await ctx.stopRuntime();
      return ctx.manager.uninstallRuntime(ref);
    });

  ctx.registerImpl('status', readServiceStatus);
  ctx.registerImpl('install', () => installRuntime());
  ctx.registerImpl('getRuntimeInstallSnapshot', (): LlamaCppRuntimeInstallSnapshot =>
    ctx.runtimeInstallState.snapshot(),
  );
  ctx.registerImpl('cancelRuntimeInstall', async () => {
    const controller = runtimeInstallController;
    const install = activeRuntimeInstall;
    if (!controller || controller.signal.aborted || !install) {
      return { success: true as const, cancelled: false };
    }

    controller.abort();
    const result = await install.catch((): RuntimeInstallResult | undefined => undefined);
    return { success: true as const, cancelled: Boolean(result?.cancelled) };
  });
  ctx.registerImpl('uninstallRuntime', () => uninstallRuntime());
  ctx.registerImpl('listBackends', async () => ctx.manager.listBackends());
  ctx.registerImpl('installBackend', async (_event: unknown, input: unknown) => {
    const ref = sanitizeLlamaCppBackendRef(input);
    return await installRuntime(ref ?? undefined);
  });
  ctx.registerImpl('uninstallBackend', (_event: unknown, input: unknown) =>
    uninstallRuntime(sanitizeLlamaCppBackendRef(input) ?? undefined),
  );
  ctx.registerImpl('importRuntime', async () => {
    const win = BrowserWindow.getFocusedWindow();
    if (!win) {
      return { success: false, error: '没有活动窗口' };
    }

    const result = await dialog.showOpenDialog(win, {
      title: t('localInferenceImportRuntimeDialogTitle'),
      message: t('localInferenceImportRuntimeDialogMessage'),
      properties: ['openFile'],
      filters: [
        { name: 'llama.cpp backend archives', extensions: ['zip', 'gz'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, error: '已取消' };
    }

    return await ctx.runServiceTransition(async () => {
      if (activeRuntimeInstall) throw new Error(LlamaCppBackendError.SwitchRequiresStoppedService);
      return ctx.manager.importRuntime(result.filePaths[0], async () => {
        const current = await ctx.router.reconnect({ requireResponsive: true });
        if (current?.runningModels.length || current?.modelProcesses.length || ctx.hasModelWork()) {
          throw new Error(LlamaCppBackendError.SwitchRequiresStoppedService);
        }
        if (current) await ctx.stopRuntime();
      });
    });
  });
  ctx.registerImpl('start', () =>
    ctx.runServiceTransition(async () => {
      const status = await ctx.router.start();
      if (status.status === LlamaCppServiceStatus.Running) {
        const bindingRefresh = await ctx.refreshRunningModelBindings({
          preserveExistingWhenEmpty: true,
        });
        if (!bindingRefresh.hasRunningModels) ctx.scheduleStartupModelBindingSync();
      }
      return status;
    }),
  );
  ctx.registerImpl('stop', () =>
    ctx.runServiceTransition(async () => {
      await ctx.stopRuntime();
      return {
        status: LlamaCppServiceStatus.Stopped,
        managedByApp: true,
        checkedAt: new Date().toISOString(),
      };
    }),
  );
  ctx.registerImpl(
    'restart',
    async () =>
      await ctx.runServiceTransition(async () => {
        ctx.bumpServiceGeneration?.();
        ctx.abortStartupRestore();
        ctx.abortActiveModelLoad?.();
        const status = await ctx.suspendBindingReads(() => {
          ctx.residency.reset();
          return ctx.router.restart(ctx.resolveServiceConfig());
        });
        await ctx.refreshRunningModelBindings();
        return status;
      }),
  );
  ctx.registerImpl('getServiceConfig', async () => getLlamaCppServiceConfig(ctx.getStore()));
  ctx.registerImpl('setServiceConfig', (_event: unknown, config: LlamaCppServiceConfig) =>
    ctx.runServiceTransition(async () => {
      const store = ctx.getStore();
      const previous = store.get<LlamaCppServiceConfig>(LLAMACPP_SERVICE_CONFIG_KEY);
      const sanitized = sanitizeLlamaCppServiceConfig(config);
      const lanAccessChanged =
        isLlamaCppLanAccessEnabled(previous ?? {}) !== isLlamaCppLanAccessEnabled(sanitized);
      if (lanAccessChanged && ctx.hasModelWork()) {
        throw new Error(t('llamacppLanAccessChangeBusy'));
      }
      const portChanged =
        resolveLlamaCppGatewayPort(previous?.port) !== resolveLlamaCppGatewayPort(sanitized.port);
      if ((previous?.modelsDir?.trim() || '') !== (sanitized.modelsDir || '')) {
        await ctx.changeModelsDir(store, previous, sanitized);
      } else {
        store.set(LLAMACPP_SERVICE_CONFIG_KEY, sanitized);
        try {
          await ctx.router.applyConfigIfRunning(sanitized);
        } finally {
          if (portChanged) {
            await ctx.refreshRunningModelBindings();
          }
        }
      }
      if (lanAccessChanged) {
        // The model gateway reads MAGPIE_ADDR only at process start.
        await ctx.onLanAccessChanged?.();
      }
      return sanitized;
    }),
  );
  ctx.registerImpl('getGatewayLanToken', async () => ({
    token: ctx.router.getLanToken(),
  }));
  ctx.registerImpl('regenerateGatewayLanToken', () =>
    ctx.runServiceTransition(async () => {
      const token = await ctx.router.regenerateLanToken();
      let lanAccessSynced = false;
      if (isLlamaCppLanAccessEnabled(getLlamaCppServiceConfig(ctx.getStore()))) {
        try {
          await ctx.onLanAccessTokenRegenerated?.();
          lanAccessSynced = true;
        } catch (error) {
          console.warn('[LlamaCpp] failed to update the LAN gateway key:', error);
        }
      }
      return { token, lanAccessSynced };
    }),
  );
  ctx.registerImpl('modelsDir', async () => ctx.manager.getModelsDir());
  ctx.registerImpl(
    'setModelsDir',
    async (_event: unknown, modelsDir: unknown) =>
      await ctx.runServiceTransition(async () => {
        const store = ctx.getStore();
        const currentConfig = store.get<LlamaCppServiceConfig>(LLAMACPP_SERVICE_CONFIG_KEY);
        const trimmedModelsDir = typeof modelsDir === 'string' ? modelsDir.trim() : '';
        const nextConfig = sanitizeLlamaCppServiceConfig({
          ...currentConfig,
          modelsDir: trimmedModelsDir || undefined,
        });
        const modelsDirChanged =
          (currentConfig?.modelsDir?.trim() || '') !== (nextConfig.modelsDir || '');
        if (!modelsDirChanged) return ctx.manager.getModelsDir();

        await ctx.changeModelsDir(store, currentConfig, nextConfig);
        return ctx.manager.getModelsDir();
      }),
  );

  return {
    abortRuntimeInstall: () => {
      runtimeInstallController?.abort();
    },
  };
}
