import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';

import type {
  LlamaCppInstallProgress,
  LlamaCppModel,
  LlamaCppModelInstallSnapshot,
} from '../../../../shared/llamacpp';
import { MarketplaceCapability, type MarketplaceModel } from '../../../../shared/marketplace';
import { i18nService } from '../../../services/i18n';
import { LOCAL_INFERENCE_PROGRESS_DISMISS_MS } from '../constants';
import {
  LocalInferenceToastKind,
  type LocalInferenceToastKind as LocalInferenceToastKindType,
  type InstallProgressState,
} from '../types';
import { getLocalInferenceUserFacingErrorMessage } from '../utils/errors';
import { groupMarketplaceVariants } from '../utils/marketplace';
import { formatBytes, isInstallTerminalPhase, isPullInProgress } from '../utils/progress';

const RECENT_TERMINAL_SNAPSHOT_MS = 30 * 60 * 1000;

function shouldHydrateModelInstallSnapshot(snapshot: LlamaCppModelInstallSnapshot): boolean {
  const repoId = snapshot.repoId?.trim() || snapshot.progress?.modelId?.trim() || '';
  if (!repoId) return false;
  if (snapshot.active) return true;
  if (snapshot.phase !== 'done' && snapshot.phase !== 'failed') return false;
  return (
    snapshot.updatedAt === undefined ||
    Date.now() - snapshot.updatedAt <= RECENT_TERMINAL_SNAPSHOT_MS
  );
}

function buildMarketplaceModelFromSnapshot(
  snapshot: LlamaCppModelInstallSnapshot,
): MarketplaceModel | null {
  const repoId = snapshot.repoId?.trim() || snapshot.progress?.modelId?.trim() || '';
  if (!repoId) return null;
  const displayName = snapshot.displayName?.trim() || snapshot.modelName?.trim() || repoId;
  const filePath = snapshot.filePath?.trim() || undefined;
  const sizeBytes =
    snapshot.sizeBytes && snapshot.sizeBytes > 0 ? snapshot.sizeBytes : snapshot.progress?.total;
  const files = filePath
    ? [
        {
          path: filePath,
          ...(sizeBytes && sizeBytes > 0 ? { sizeBytes } : {}),
          ...(snapshot.quantization ? { quantization: snapshot.quantization } : {}),
          isRecommended: true,
        },
      ]
    : undefined;
  return {
    source: 'modelscope-gguf',
    id: repoId,
    repoId,
    name: displayName,
    description: '',
    tags: [],
    sizes: sizeBytes && sizeBytes > 0 ? [formatBytes(sizeBytes)] : [],
    recommendedTag: snapshot.quantization ?? '',
    capability: MarketplaceCapability.Chat,
    ...(filePath ? { filePath } : {}),
    ...(files ? { files } : {}),
    installed: snapshot.phase === 'done',
  };
}

type UseMarketplaceInstallInput = {
  showToast: (message: string, kind?: LocalInferenceToastKindType) => void;
  refreshLocalModels: () => Promise<LlamaCppModel[]>;
  markMarketplaceInstalled: (name: string) => void;
};

type UseMarketplaceInstallResult = {
  /** True while a marketplace install is requested or bytes are still moving. */
  pulling: boolean;
  activePullName: string | null;
  setPullProgress: Dispatch<SetStateAction<InstallProgressState>>;
  clearInstallProgressDismissTimer: (name: string) => void;
  scheduleInstallProgressDismiss: (name: string, phase: LlamaCppInstallProgress['phase']) => void;
  handleMarketplaceInstall: (model: MarketplaceModel) => Promise<void>;
  openMarketplaceDownloadPanel: () => void;
  marketplaceDownloadModel: MarketplaceModel | null;
  marketplaceDownloadPanelProgress: LlamaCppInstallProgress | undefined;
  marketplaceDownloadPanelVisible: boolean;
  setMarketplaceDownloadPanelVisible: (visible: boolean) => void;
};

/**
 * Owns the marketplace model install flow: pull progress tracking with
 * auto-dismissing terminal notices, the download side panel state, and the
 * install request itself (variant files, mmproj, split-GGUF parts).
 */
export function useMarketplaceInstall(
  input: UseMarketplaceInstallInput,
): UseMarketplaceInstallResult {
  const { showToast, refreshLocalModels, markMarketplaceInstalled } = input;
  const [activePullName, setActivePullName] = useState<string | null>(null);
  const [isMarketplaceInstallPending, setIsMarketplaceInstallPending] = useState(false);
  const [pullProgress, setPullProgress] = useState<InstallProgressState>({});
  const [marketplaceDownloadModel, setMarketplaceDownloadModel] = useState<MarketplaceModel | null>(
    null,
  );
  const [marketplaceDownloadPanelProgress, setMarketplaceDownloadPanelProgress] =
    useState<LlamaCppInstallProgress>();
  const [marketplaceDownloadPanelVisible, setMarketplaceDownloadPanelVisible] = useState(false);
  const installProgressDismissTimersRef = useRef<Record<string, number>>({});
  const hasStartedInstallRef = useRef(false);
  const activePullProgress = activePullName ? pullProgress[activePullName] : undefined;
  const pulling = isMarketplaceInstallPending || isPullInProgress(activePullProgress);

  const openMarketplaceDownloadPanel = useCallback(() => {
    setMarketplaceDownloadPanelVisible(true);
  }, []);

  useEffect(() => {
    if (!activePullProgress) return;
    setMarketplaceDownloadPanelProgress(activePullProgress);
    if (isInstallTerminalPhase(activePullProgress.phase)) {
      setIsMarketplaceInstallPending(false);
    }
  }, [activePullProgress]);

  useEffect(() => {
    let disposed = false;
    const getSnapshot = window.electron?.llamacpp?.getModelInstallSnapshot;
    if (!getSnapshot) return;
    void getSnapshot()
      .then(snapshot => {
        if (disposed || hasStartedInstallRef.current || !snapshot) return;
        if (!shouldHydrateModelInstallSnapshot(snapshot)) return;
        const hydratedModel = buildMarketplaceModelFromSnapshot(snapshot);
        if (!hydratedModel) return;
        const phase =
          snapshot.progress?.phase ??
          snapshot.phase ??
          (snapshot.active ? 'downloading' : 'failed');
        const progress: LlamaCppInstallProgress = snapshot.progress ?? {
          modelId: hydratedModel.repoId,
          modelName: hydratedModel.name,
          phase,
          ...(snapshot.error ? { error: snapshot.error } : {}),
        };
        const pullKey = progress.modelName?.trim() || hydratedModel.repoId;
        setMarketplaceDownloadModel(hydratedModel);
        setActivePullName(pullKey);
        setIsMarketplaceInstallPending(snapshot.active);
        setMarketplaceDownloadPanelProgress(current => current ?? progress);
        // Preserve any fresher live progress event that arrived while the IPC read was in flight.
        setPullProgress(current =>
          current[pullKey] ? current : { ...current, [pullKey]: progress },
        );
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, []);

  const clearInstallProgressDismissTimer = useCallback((name: string) => {
    const timer = installProgressDismissTimersRef.current[name];
    if (!timer) return;
    window.clearTimeout(timer);
    delete installProgressDismissTimersRef.current[name];
  }, []);

  const scheduleInstallProgressDismiss = useCallback(
    (name: string, phase: LlamaCppInstallProgress['phase']) => {
      clearInstallProgressDismissTimer(name);
      installProgressDismissTimersRef.current[name] = window.setTimeout(() => {
        setPullProgress(current => {
          if (current[name]?.phase !== phase) return current;
          const { [name]: _completedProgress, ...nextProgress } = current;
          return nextProgress;
        });
        delete installProgressDismissTimersRef.current[name];
      }, LOCAL_INFERENCE_PROGRESS_DISMISS_MS);
    },
    [clearInstallProgressDismissTimer],
  );

  const handleMarketplaceInstall = useCallback(
    async (model: MarketplaceModel) => {
      if (pulling) {
        openMarketplaceDownloadPanel();
        showToast(
          i18nService.t('marketplaceInstallAlreadyInProgress'),
          LocalInferenceToastKind.Info,
        );
        return;
      }
      const name = model.repoId;
      hasStartedInstallRef.current = true;
      setMarketplaceDownloadModel(model);
      setMarketplaceDownloadPanelProgress(undefined);
      openMarketplaceDownloadPanel();
      clearInstallProgressDismissTimer(name);
      setActivePullName(name);
      setIsMarketplaceInstallPending(true);
      const markInstallFailed = (error: string) => {
        const nextFailed: LlamaCppInstallProgress = {
          modelId: name,
          modelName: name,
          phase: 'failed',
          error,
        };
        setPullProgress(current => {
          const existing = current[name];
          if (existing?.phase === 'failed' || existing?.phase === 'cancelled') return current;
          return { ...current, [name]: { ...existing, ...nextFailed } };
        });
        setMarketplaceDownloadPanelProgress(current =>
          current?.phase === 'failed' || current?.phase === 'cancelled' ? current : nextFailed,
        );
      };
      try {
        const selectedFile =
          model.files?.find(file => file.path === model.filePath) ??
          model.files?.find(file => file.isRecommended);
        const mmprojFile = model.files?.find(file => file.path === model.mmprojFilePath);
        // Split-GGUF variants: the card pins filePath to the first part; the
        // remaining sibling parts must travel with the install request because
        // prefill short-circuits when downloadUrl+sha256 are already present.
        const selectedVariant =
          groupMarketplaceVariants(model.files).find(variant =>
            variant.files.some(file => file.path === model.filePath),
          ) ?? groupMarketplaceVariants(model.files)[0];
        const extraFiles = (selectedVariant?.files ?? [])
          .filter(file => file.path !== selectedFile?.path)
          .map(file => ({
            path: file.path,
            downloadUrl: file.downloadUrl,
            revision: file.revision,
            sha256: file.sha256,
            sizeBytes: file.sizeBytes,
          }));
        const result = await window.electron.llamacpp.installModel({
          modelId: model.repoId,
          filePath: selectedFile?.path,
          displayName: model.repoId,
          downloadUrl: selectedFile?.downloadUrl,
          revision: selectedFile?.revision ?? model.runtime?.revision,
          sha256: selectedFile?.sha256,
          fileSizeBytes: selectedFile?.sizeBytes,
          extraFiles,
          mmprojFilePath: mmprojFile?.path,
          mmprojDownloadUrl: mmprojFile?.downloadUrl,
          mmprojSha256: mmprojFile?.sha256,
          mmprojSizeBytes: mmprojFile?.sizeBytes,
        });
        if (!result.success) {
          if (!result.cancelled) {
            markInstallFailed(i18nService.t('marketplaceInstallFailed'));
          }
          return;
        }
        await refreshLocalModels();
        markMarketplaceInstalled(name);
        showToast(
          i18nService.t('marketplacePullDone').replace('{name}', name),
          LocalInferenceToastKind.Success,
        );
      } catch (installError) {
        const errorMessage = getLocalInferenceUserFacingErrorMessage(installError);
        markInstallFailed(errorMessage);
        showToast(errorMessage, LocalInferenceToastKind.Error);
      } finally {
        setIsMarketplaceInstallPending(false);
      }
    },
    [
      clearInstallProgressDismissTimer,
      markMarketplaceInstalled,
      openMarketplaceDownloadPanel,
      pulling,
      refreshLocalModels,
      showToast,
    ],
  );

  useEffect(() => {
    return () => {
      Object.values(installProgressDismissTimersRef.current).forEach(timer => {
        window.clearTimeout(timer);
      });
      installProgressDismissTimersRef.current = {};
    };
  }, []);

  return {
    pulling,
    activePullName,
    setPullProgress,
    clearInstallProgressDismissTimer,
    scheduleInstallProgressDismiss,
    handleMarketplaceInstall,
    openMarketplaceDownloadPanel,
    marketplaceDownloadModel,
    marketplaceDownloadPanelProgress,
    marketplaceDownloadPanelVisible,
    setMarketplaceDownloadPanelVisible,
  };
}
