import path from 'node:path';
import { app } from 'electron';

import { LOCAL_GPU_MAGPIE_PROVIDER_ID } from '../../shared/magpie/constants';
import { getLlamaCppServiceConfig, registerLlamaCppIpcHandlers } from '../ipcHandlers/llamacpp';
import { registerMarketplaceIpcHandlers } from '../ipcHandlers/marketplace';
import type { LocalGpuSnapshot } from '../libs/llamacppAgentBinding';
import { LlamaCppManager } from '../libs/llamacppManager';
import { resolveLlamaCppModelsDir } from '../libs/llamacppModelLibraryPath';
import { LOCAL_MODEL_CATALOG_FILE, LocalModelCatalog } from '../libs/localModelCatalog';
import { MarketplaceService } from '../libs/marketplaceService';
import type { SqliteStore } from '../sqliteStore';
import type { MagpieRuntime } from './magpieRuntime';

type ActiveLocalInferenceRuntime = ReturnType<typeof registerLlamaCppIpcHandlers> & {
  retainModel?: (modelName: string) => () => void;
};

const LOCAL_GPU_MODEL_PREFIX = `${LOCAL_GPU_MAGPIE_PROVIDER_ID}/`;

let activeLocalInferenceRuntime: ActiveLocalInferenceRuntime | undefined;

export function extractLocalInferenceModelName(modelNameOrId: string): string | null {
  const trimmed = modelNameOrId.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(LOCAL_GPU_MODEL_PREFIX)) {
    const name = trimmed.slice(LOCAL_GPU_MODEL_PREFIX.length).trim();
    return name || null;
  }
  return trimmed;
}

/**
 * Retains a running local inference model across an active Pi Agent run so idle
 * residency timers cannot evict it during tool execution or approval waits.
 * Safely returns a no-op if the local runtime is not initialized or the model
 * is not tracked/loaded.
 */
export function retainLocalInferenceModelForRun(modelNameOrId: string): () => void {
  const modelName = extractLocalInferenceModelName(modelNameOrId);
  if (!modelName || !activeLocalInferenceRuntime?.retainModel) {
    return () => undefined;
  }
  return activeLocalInferenceRuntime.retainModel(modelName);
}

export function createLocalInferenceRuntime(getStore: () => SqliteStore, isEnterprise = false) {
  let runtime: ActiveLocalInferenceRuntime | undefined;

  return {
    start(
      magpie: Pick<
        MagpieRuntime,
        'onLocalModelBindingsChanged' | 'onLanAccessChanged' | 'onLanAccessTokenRegenerated'
      >,
    ): void {
      if (runtime) return;
      const resources = app.isPackaged
        ? process.resourcesPath
        : path.join(app.getAppPath(), 'resources');
      const catalog = new LocalModelCatalog(
        path.join(resources, LOCAL_MODEL_CATALOG_FILE),
        app.getPath('userData'),
      );
      const readConfig = () => {
        const config = getLlamaCppServiceConfig(getStore());
        return { ...config, modelsDir: resolveLlamaCppModelsDir(config, isEnterprise) };
      };
      const marketplace = new MarketplaceService(() => readConfig().modelsDir, catalog);
      const manager = new LlamaCppManager(readConfig, marketplace);
      manager.initializeModelsDir();
      runtime = registerLlamaCppIpcHandlers(manager, {
        getStore,
        onModelBindingsChanged: magpie.onLocalModelBindingsChanged,
        onLanAccessChanged: magpie.onLanAccessChanged,
        onLanAccessTokenRegenerated: magpie.onLanAccessTokenRegenerated,
      });
      activeLocalInferenceRuntime = runtime;
      registerMarketplaceIpcHandlers(marketplace, catalog);
      void runtime.restorePinnedModelsOnStartup();
      // Warm the short-lived backend cache.
      void manager.listBackends();
    },
    async readModelBindings(): Promise<LocalGpuSnapshot> {
      return runtime?.readModelBindings() ?? { baseUrl: null, models: [] };
    },
    retainModel(modelNameOrId: string): () => void {
      const modelName = extractLocalInferenceModelName(modelNameOrId);
      if (!modelName || !runtime?.retainModel) return () => undefined;
      return runtime.retainModel(modelName);
    },
    stop(readyToStop: Promise<void>) {
      if (activeLocalInferenceRuntime === runtime) {
        activeLocalInferenceRuntime = undefined;
      }
      return runtime?.shutdownForQuit(readyToStop);
    },
  };
}

export type LocalInferenceRuntime = ReturnType<typeof createLocalInferenceRuntime>;
