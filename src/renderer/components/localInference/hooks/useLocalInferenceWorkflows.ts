import { useCallback, useEffect, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';

import type {
  LlamaCppInstallProgress,
  LlamaCppModel,
  LlamaCppModelPreferences,
  LlamaCppRunningModel,
  LlamaCppStatusSnapshot,
} from '../../../../shared/llamacpp';
import { LOCAL_GPU_MAGPIE_PROVIDER_ID } from '../../../../shared/magpie/constants';
import type { MarketplaceModel, MarketplaceSearchParams } from '../../../../shared/marketplace';
import { refreshMagpieModels, selectMagpieDefaultModel } from '../../../services/availableModels';
import { i18nService } from '../../../services/i18n';
import { getPreferredContext } from '../components/ModelRackRow';
import { getNextLowerContextPreset } from '../components/modelInspectorViewModel';
import {
  LocalInferenceToastKind,
  type InstallProgressState,
  type LocalInferenceTab,
  type LocalInferenceToastKind as ToastKind,
} from '../types';
import { buildMarketplaceSearchParams } from '../utils/marketplace';
import { isInstallTerminalPhase, isSuccessfulMarketplaceInstallProgress } from '../utils/progress';

type UseLocalInferenceWorkflowsInput = {
  isRunning: boolean;
  localModels: LlamaCppModel[];
  modelsDir: string;
  modelPreferences: LlamaCppModelPreferences;
  marketplaceDownloadPanelProgress: LlamaCppInstallProgress | undefined;
  marketplaceQueryRef: RefObject<string>;
  marketplaceHasSearchedRef: RefObject<boolean>;
  setStatus: (status: LlamaCppStatusSnapshot) => void;
  setModelsDir: (dir: string) => void;
  setRunningModels: Dispatch<SetStateAction<LlamaCppRunningModel[]>>;
  setPullProgress: Dispatch<SetStateAction<InstallProgressState>>;
  setMarketplaceDownloadPanelVisible: (visible: boolean) => void;
  setActiveTab: (tab: LocalInferenceTab) => void;
  clearInstallProgressDismissTimer: (name: string) => void;
  scheduleInstallProgressDismiss: (name: string, phase: LlamaCppInstallProgress['phase']) => void;
  refreshLocalModels: () => Promise<LlamaCppModel[]>;
  searchMarketplace: (params: MarketplaceSearchParams) => Promise<void>;
  markMarketplaceInstalled: (name: string) => void;
  handleLoadModel: (model: LlamaCppModel) => Promise<boolean>;
  saveModelPreferences: (modelName: string, input: { ctxSize?: number }) => Promise<boolean>;
  runAction: (action: () => Promise<void>) => Promise<void>;
  showToast: (message: string, kind?: ToastKind) => void;
  onNewChat?: () => void;
};

export function useLocalInferenceWorkflows(input: UseLocalInferenceWorkflowsInput) {
  const {
    isRunning,
    localModels,
    modelsDir,
    modelPreferences,
    marketplaceDownloadPanelProgress,
    marketplaceQueryRef,
    marketplaceHasSearchedRef,
    setStatus,
    setModelsDir,
    setRunningModels,
    setPullProgress,
    setMarketplaceDownloadPanelVisible,
    setActiveTab,
    clearInstallProgressDismissTimer,
    scheduleInstallProgressDismiss,
    refreshLocalModels,
    searchMarketplace,
    markMarketplaceInstalled,
    handleLoadModel,
    saveModelPreferences,
    runAction,
    showToast,
    onNewChat,
  } = input;

  const [importingModels, setImportingModels] = useState(false);

  useEffect(() => {
    const unsubscribers = [
      window.electron.llamacpp.onStatusChanged(nextStatus => {
        setStatus(nextStatus);
        if (nextStatus.status !== 'running') {
          setRunningModels([]);
        }
      }),
      window.electron.llamacpp.onInstallProgress(progress => {
        const name = progress.modelName ?? progress.modelId ?? '';
        if (!name) return;
        if (!isInstallTerminalPhase(progress.phase)) {
          clearInstallProgressDismissTimer(name);
        }
        setPullProgress(current => ({ ...current, [name]: progress }));
        if (isInstallTerminalPhase(progress.phase)) {
          scheduleInstallProgressDismiss(name, progress.phase);
          void refreshLocalModels()
            .then(models => {
              if (
                progress.phase === 'done' &&
                !isSuccessfulMarketplaceInstallProgress(progress, models)
              ) {
                setPullProgress(current => ({
                  ...current,
                  [name]: {
                    ...progress,
                    phase: 'failed',
                    error: i18nService.t('marketplaceInstallFailed'),
                  },
                }));
                return;
              }
              if (progress.phase === 'done') {
                const params = buildMarketplaceSearchParams({ query: marketplaceQueryRef.current });
                if (marketplaceHasSearchedRef.current && params) {
                  void searchMarketplace(params).catch(() => undefined);
                }
                markMarketplaceInstalled(name);
              }
            })
            .catch(() => undefined);
        }
      }),
    ];
    return () => {
      unsubscribers.forEach(unsubscribe => unsubscribe());
    };
  }, [
    clearInstallProgressDismissTimer,
    markMarketplaceInstalled,
    marketplaceHasSearchedRef,
    marketplaceQueryRef,
    refreshLocalModels,
    scheduleInstallProgressDismiss,
    searchMarketplace,
    setPullProgress,
    setRunningModels,
    setStatus,
  ]);

  const handleImportModelFiles = useCallback(async () => {
    const picked = await window.electron.dialog.selectFiles({
      multiple: true,
      title: i18nService.t('localInferenceImportModelsTitle'),
      filters: [{ name: 'GGUF', extensions: ['gguf'] }],
    });
    if (!picked.success || picked.paths.length === 0) return;
    setImportingModels(true);
    try {
      await runAction(async () => {
        const result = await window.electron.llamacpp.importModelFiles(picked.paths);
        if (!result.success) {
          throw new Error(result.error || i18nService.t('localInferenceImportModelsFailed'));
        }
        await refreshLocalModels();
        const importedCount = result.importedModels.length;
        if (importedCount > 0) {
          showToast(
            i18nService
              .t('localInferenceImportModelsSuccess')
              .replace('{count}', String(importedCount)),
            LocalInferenceToastKind.Success,
          );
        } else {
          showToast(i18nService.t('localInferenceImportModelsEmpty'), LocalInferenceToastKind.Info);
        }
      });
    } finally {
      setImportingModels(false);
    }
  }, [refreshLocalModels, runAction, showToast]);

  const handleChatWithModel = useCallback(
    (model: LlamaCppModel) => {
      void (async () => {
        try {
          const catalog = await refreshMagpieModels();
          const matched = catalog.models.find(
            candidate =>
              candidate.owned_by === LOCAL_GPU_MAGPIE_PROVIDER_ID &&
              (candidate.id === model.name ||
                candidate.id === `${LOCAL_GPU_MAGPIE_PROVIDER_ID}/${model.name}` ||
                candidate.id.endsWith(`/${model.name}`) ||
                candidate.display_name === model.name),
          );
          if (matched) {
            await selectMagpieDefaultModel(matched.id);
          }
        } catch {
          // Proceed to Cowork even if catalog sync is temporarily unavailable.
        }
        onNewChat?.();
      })();
    },
    [onNewChat],
  );

  const findInstalledMarketplaceModel = useCallback(
    async (model: MarketplaceModel): Promise<LlamaCppModel | undefined> => {
      const targetPath = marketplaceDownloadPanelProgress?.targetPath?.trim().toLowerCase();
      const repoSuffix = model.repoId.split('/').at(-1)?.toLowerCase();
      const matchCandidate = (models: LlamaCppModel[]) =>
        models.find(candidate => {
          const candidatePath = candidate.path?.trim().toLowerCase();
          if (targetPath && candidatePath === targetPath) return true;
          const candidateName = candidate.name.toLowerCase();
          return (
            candidateName === model.repoId.toLowerCase() ||
            (repoSuffix ? candidateName.includes(repoSuffix) : false)
          );
        });
      const existing = matchCandidate(localModels);
      if (existing) return existing;
      const refreshed = await refreshLocalModels();
      return matchCandidate(refreshed);
    },
    [localModels, marketplaceDownloadPanelProgress?.targetPath, refreshLocalModels],
  );

  const handleLoadInstalledMarketplaceModel = useCallback(
    (model: MarketplaceModel) => {
      void (async () => {
        const matched = await findInstalledMarketplaceModel(model);
        setMarketplaceDownloadPanelVisible(false);
        setActiveTab('models');
        if (matched) {
          void handleLoadModel(matched);
        }
      })();
    },
    [
      findInstalledMarketplaceModel,
      handleLoadModel,
      setActiveTab,
      setMarketplaceDownloadPanelVisible,
    ],
  );

  const handleLoadAndChatMarketplaceModel = useCallback(
    (model: MarketplaceModel) => {
      void (async () => {
        const matched = await findInstalledMarketplaceModel(model);
        setMarketplaceDownloadPanelVisible(false);
        setActiveTab('models');
        if (!matched) return;
        const loaded = await handleLoadModel(matched);
        if (loaded) {
          handleChatWithModel(matched);
        }
      })();
    },
    [
      findInstalledMarketplaceModel,
      handleChatWithModel,
      handleLoadModel,
      setActiveTab,
      setMarketplaceDownloadPanelVisible,
    ],
  );

  const handleRetryLowerContext = useCallback(
    (model: LlamaCppModel) => {
      const currentContext = getPreferredContext(model, undefined, modelPreferences[model.name]);
      const trainedLimit = model.trained_context_length ?? model.details?.context_length;
      const nextContext = getNextLowerContextPreset(currentContext, trainedLimit);
      if (!nextContext) return;
      void saveModelPreferences(model.name, { ctxSize: nextContext }).then(saved => {
        if (saved) void handleLoadModel(model);
      });
    },
    [handleLoadModel, modelPreferences, saveModelPreferences],
  );

  const handlePickModelsDir = useCallback(async () => {
    const result = await window.electron.dialog.selectDirectory();
    if (!result.success || !result.path) return;
    const targetPath = result.path;
    await runAction(async () => {
      const nextModelsDir = await window.electron.llamacpp.setModelsDir(targetPath);
      setModelsDir(nextModelsDir);
      await refreshLocalModels();
      setRunningModels([]);
      const params = buildMarketplaceSearchParams({ query: marketplaceQueryRef.current });
      if (marketplaceHasSearchedRef.current && params) {
        await searchMarketplace(params);
      }
      showToast(
        isRunning
          ? i18nService.t('localInferenceLibrarySavedRestarted')
          : i18nService.t('localInferenceLibrarySaved'),
        LocalInferenceToastKind.Success,
      );
    });
  }, [
    isRunning,
    marketplaceHasSearchedRef,
    marketplaceQueryRef,
    refreshLocalModels,
    runAction,
    searchMarketplace,
    setModelsDir,
    setRunningModels,
    showToast,
  ]);

  const handleOpenModelsDir = useCallback(() => {
    if (!modelsDir.trim()) return;
    void window.electron.shell.openPath(modelsDir.trim());
  }, [modelsDir]);

  return {
    importingModels,
    handleImportModelFiles,
    handleChatWithModel,
    handleLoadInstalledMarketplaceModel,
    handleLoadAndChatMarketplaceModel,
    handleRetryLowerContext,
    handlePickModelsDir,
    handleOpenModelsDir,
  };
}
