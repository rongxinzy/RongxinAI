import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';

import type {
  LlamaCppModel,
  LlamaCppModelLaunchInput,
  LlamaCppModelPreferences,
  LlamaCppRunningModel,
  LlamaCppStatusSnapshot,
} from '../../../../shared/llamacpp';
import { notifyLlamaCppRunningModelsChanged } from '../../../services/availableModels';
import {
  LOCAL_INFERENCE_UNLOAD_MIN_BUSY_MS,
  LOCAL_INFERENCE_UNLOAD_SETTLE_POLL_INTERVAL_MS,
  LOCAL_INFERENCE_UNLOAD_SETTLE_TIMEOUT_MS,
} from '../constants';
import {
  LocalInferenceToastKind,
  type LocalInferenceToastKind as LocalInferenceToastKindType,
  type ModelLoadFailure,
} from '../types';
import { getLocalInferenceUserFacingErrorMessage } from '../utils/errors';
import { getRemainingBusyMs, shouldBlockModelAction } from '../utils/modelActions';

type UseLocalModelActionsInput = {
  runAction: (action: () => Promise<void>) => Promise<void>;
  showToast: (message: string, kind?: LocalInferenceToastKindType) => void;
  setRunningModels: Dispatch<SetStateAction<LlamaCppRunningModel[]>>;
  refreshStatus: () => Promise<LlamaCppStatusSnapshot>;
  refreshRunningModels: () => Promise<LlamaCppRunningModel[]>;
  refreshLocalModels: () => Promise<LlamaCppModel[]>;
  refreshModelPreferences: () => Promise<LlamaCppModelPreferences>;
  markMarketplaceUninstalled: (modelName: string) => void;
  canLowerContextForModel?: (model: LlamaCppModel) => boolean;
  isVisible?: boolean;
};

type UseLocalModelActionsResult = {
  loadingModelName: string | null;
  cancellingModelLoad: boolean;
  unloadingModelName: string | null;
  loadFailures: Record<string, ModelLoadFailure>;
  dismissLoadFailure: (modelName: string) => void;
  handleLoadModel: (model: LlamaCppModel) => Promise<boolean>;
  handleCancelModelLoad: () => void;
  handleUnload: (modelName: string) => void;
  handleDelete: (modelName: string) => void;
  handleUnloadAndDelete: (modelName: string) => void;
};

/**
 * Owns local model lifecycle actions: load (with cancellation and persistent
 * inline failure state), unload (with a minimum busy duration and settle
 * polling), and delete / unload-and-delete.
 */
export function useLocalModelActions(input: UseLocalModelActionsInput): UseLocalModelActionsResult {
  const {
    runAction,
    showToast,
    setRunningModels,
    refreshStatus,
    refreshRunningModels,
    refreshLocalModels,
    refreshModelPreferences,
    markMarketplaceUninstalled,
    canLowerContextForModel,
    isVisible = true,
  } = input;
  const [loadingModelName, setLoadingModelName] = useState<string | null>(null);
  const [cancellingModelLoad, setCancellingModelLoad] = useState(false);
  const cancelledModelLoadRef = useRef(false);
  const [unloadingModelName, setUnloadingModelName] = useState<string | null>(null);
  const [loadFailures, setLoadFailures] = useState<Record<string, ModelLoadFailure>>({});
  const loadingModelNameRef = useRef<string | null>(null);
  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;

  useEffect(() => {
    return () => {
      isVisibleRef.current = false;
    };
  }, []);

  const dismissLoadFailure = useCallback((modelName: string) => {
    setLoadFailures(current => {
      if (!(modelName in current)) return current;
      const { [modelName]: _removed, ...rest } = current;
      return rest;
    });
  }, []);

  const waitForUnloadSettle = useCallback(
    async (modelName: string) => {
      const deadline = Date.now() + LOCAL_INFERENCE_UNLOAD_SETTLE_TIMEOUT_MS;
      let latestModels = await refreshRunningModels();
      while (
        latestModels.some(model => model.name === modelName || model.model === modelName) &&
        Date.now() < deadline
      ) {
        await new Promise<void>(resolve => {
          window.setTimeout(resolve, LOCAL_INFERENCE_UNLOAD_SETTLE_POLL_INTERVAL_MS);
        });
        latestModels = await refreshRunningModels();
      }
      return latestModels;
    },
    [refreshRunningModels],
  );

  const handleLoadModel = useCallback(
    async (model: LlamaCppModel): Promise<boolean> => {
      const modelName = model.name;
      if (loadingModelNameRef.current) return false;
      loadingModelNameRef.current = modelName;
      cancelledModelLoadRef.current = false;
      setLoadingModelName(modelName);
      dismissLoadFailure(modelName);
      let loaded = false;
      await runAction(async () => {
        try {
          const launchInput: LlamaCppModelLaunchInput = {
            model: modelName,
            ...(model.path ? { modelPath: model.path } : {}),
          };
          const result = await window.electron.llamacpp.loadModel(launchInput);
          setRunningModels(result.runningModels);
          notifyLlamaCppRunningModelsChanged();
          loaded = true;
          if (result.warning) {
            showToast(result.warning, LocalInferenceToastKind.Info);
          }
        } catch (loadError) {
          if (cancelledModelLoadRef.current) {
            await refreshRunningModels();
            notifyLlamaCppRunningModelsChanged();
            return;
          }
          const message = getLocalInferenceUserFacingErrorMessage(loadError);
          setLoadFailures(current => ({
            ...current,
            [modelName]: {
              modelName,
              message,
              canLowerContext: canLowerContextForModel ? canLowerContextForModel(model) : false,
            },
          }));
          // Surface a global toast when the user left Local Inference; inline banner covers visible state.
          if (!isVisibleRef.current) {
            showToast(message, LocalInferenceToastKind.Error);
          }
        } finally {
          await refreshStatus().catch(() => undefined);
          loadingModelNameRef.current = null;
          setLoadingModelName(current => (current === modelName ? null : current));
          setCancellingModelLoad(false);
          cancelledModelLoadRef.current = false;
        }
      });
      return loaded;
    },
    [
      canLowerContextForModel,
      dismissLoadFailure,
      refreshRunningModels,
      refreshStatus,
      runAction,
      setRunningModels,
      showToast,
    ],
  );

  const handleCancelModelLoad = useCallback(() => {
    const modelName = loadingModelNameRef.current;
    if (!modelName || cancellingModelLoad) return;
    cancelledModelLoadRef.current = true;
    setCancellingModelLoad(true);
    void runAction(async () => {
      try {
        const result = await window.electron.llamacpp.cancelModelLoad(modelName);
        if (!result.cancelled) {
          cancelledModelLoadRef.current = false;
          setCancellingModelLoad(false);
          return;
        }
      } catch (error) {
        cancelledModelLoadRef.current = false;
        setCancellingModelLoad(false);
        throw error;
      }
    });
  }, [cancellingModelLoad, runAction]);

  const handleUnload = useCallback(
    (modelName: string) => {
      if (shouldBlockModelAction({ modelName, unloadingModelName })) return;
      const unloadStartedAtMs = Date.now();
      setUnloadingModelName(modelName);
      void runAction(async () => {
        try {
          const result = await window.electron.llamacpp.unloadModel(modelName);
          let latestRunningModels = result.runningModels;
          setRunningModels(latestRunningModels);
          if (!result.confirmed) {
            latestRunningModels = await waitForUnloadSettle(modelName);
          }
          notifyLlamaCppRunningModelsChanged();
          if (result.warning) {
            const stillVisible = latestRunningModels.some(
              model => model.name === modelName || model.model === modelName,
            );
            if (result.confirmed || stillVisible) {
              showToast(result.warning, LocalInferenceToastKind.Info);
            }
          }
        } finally {
          const remainingBusyMs = getRemainingBusyMs({
            startedAtMs: unloadStartedAtMs,
            nowMs: Date.now(),
            minimumBusyMs: LOCAL_INFERENCE_UNLOAD_MIN_BUSY_MS,
          });
          if (remainingBusyMs > 0) {
            await new Promise<void>(resolve => {
              window.setTimeout(resolve, remainingBusyMs);
            });
          }
          setUnloadingModelName(current => (current === modelName ? null : current));
        }
      });
    },
    [runAction, setRunningModels, showToast, unloadingModelName, waitForUnloadSettle],
  );

  const handleDelete = useCallback(
    (modelName: string) => {
      if (shouldBlockModelAction({ modelName, unloadingModelName })) return;
      dismissLoadFailure(modelName);
      void runAction(async () => {
        await window.electron.llamacpp.deleteModel(modelName);
        await refreshLocalModels();
        await refreshRunningModels();
        await refreshModelPreferences();
        markMarketplaceUninstalled(modelName);
        notifyLlamaCppRunningModelsChanged();
      });
    },
    [
      dismissLoadFailure,
      markMarketplaceUninstalled,
      refreshLocalModels,
      refreshModelPreferences,
      refreshRunningModels,
      runAction,
      unloadingModelName,
    ],
  );

  const handleUnloadAndDelete = useCallback(
    (modelName: string) => {
      if (shouldBlockModelAction({ modelName, unloadingModelName })) return;
      dismissLoadFailure(modelName);
      setUnloadingModelName(modelName);
      void runAction(async () => {
        try {
          const unloadResult = await window.electron.llamacpp.unloadModel(modelName);
          setRunningModels(unloadResult.runningModels);
          if (!unloadResult.confirmed) {
            await waitForUnloadSettle(modelName);
          }
          await window.electron.llamacpp.deleteModel(modelName);
          await refreshLocalModels();
          await refreshRunningModels();
          await refreshModelPreferences();
          markMarketplaceUninstalled(modelName);
          notifyLlamaCppRunningModelsChanged();
        } finally {
          setUnloadingModelName(current => (current === modelName ? null : current));
        }
      });
    },
    [
      dismissLoadFailure,
      markMarketplaceUninstalled,
      refreshLocalModels,
      refreshModelPreferences,
      refreshRunningModels,
      runAction,
      setRunningModels,
      unloadingModelName,
      waitForUnloadSettle,
    ],
  );

  return {
    loadingModelName,
    cancellingModelLoad,
    unloadingModelName,
    loadFailures,
    dismissLoadFailure,
    handleLoadModel,
    handleCancelModelLoad,
    handleUnload,
    handleDelete,
    handleUnloadAndDelete,
  };
}
