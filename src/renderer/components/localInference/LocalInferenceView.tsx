import { Button } from '@shared/components/ui/button';
import { PageTabs } from '@shared/components/ui/page-tabs';
import { Tabs, TabsContent } from '@shared/components/ui/tabs';
import { AlertCircle, Check, Download, SlidersHorizontal } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  LlamaCppModel,
  LlamaCppRunningModel,
  LlamaCppStatusSnapshot,
} from '../../../shared/llamacpp';
import type { MarketplaceModel, MarketplaceSearchParams } from '../../../shared/marketplace';
import {
  parseLlamaCppBuildNumber,
  toMarketplaceSearchHardware,
  withMarketplaceScore,
} from '../../../shared/marketplace/scoring';
import { i18nService } from '../../services/i18n';
import {
  showAppErrorToast,
  showAppInfoToast,
  showAppSuccessToast,
} from '../../services/toastNotification';
import PageHeader from '../PageHeader';
import { LocalInferenceSettingsSheet } from './components/LocalInferenceSettingsSheet';
import { MarketplaceDownloadSidebar } from './components/MarketplaceDownloadSidebar';
import {
  ModelInspectorSheet,
  ModelInspectorTab,
  type ModelInspectorSaveInput,
} from './components/ModelInspectorSheet';
import { getPreferredContext } from './components/ModelRackRow';
import { getNextLowerContextPreset } from './components/modelInspectorViewModel';
import {
  LocalInferenceSettingsSection,
  type LocalInferenceSettingsSection as SettingsSection,
} from './constants';
import { useI18nLanguage } from './hooks/useI18nLanguage';
import { useLocalInferenceAccessSettings } from './hooks/useLocalInferenceAccessSettings';
import { useLocalInferenceMemorySettings } from './hooks/useLocalInferenceMemorySettings';
import { useLocalInferenceWorkflows } from './hooks/useLocalInferenceWorkflows';
import { useLocalModelActions } from './hooks/useLocalModelActions';
import { useMarketplaceHardware } from './hooks/useMarketplaceHardware';
import { useMarketplaceInstall } from './hooks/useMarketplaceInstall';
import { useMarketplaceRecommendations } from './hooks/useMarketplaceRecommendations';
import { useMarketplaceSearch } from './hooks/useMarketplaceSearch';
import { useModelPreferences } from './hooks/useModelPreferences';
import { useRuntimeInstallBackgroundNotifications } from './hooks/useRuntimeInstallBackgroundNotifications';
import { useRuntimeInstallProgress } from './hooks/useRuntimeInstallProgress';
import { MarketplacePanel } from './panels/MarketplacePanel';
import { ModelsPanel } from './panels/ModelsPanel';
import {
  LocalInferenceToastKind,
  type LocalInferenceSessionState,
  type LocalInferenceTab,
  type LocalInferenceToastKind as LocalInferenceToastKindType,
} from './types';
import { getLocalInferenceUserFacingErrorMessage } from './utils/errors';
import {
  filterMarketplaceModelsForDevice,
  filterMarketplaceModelsForRecommendation,
} from './utils/marketplace';
import { getRemainingBusyMs, shouldBlockModelAction } from './utils/modelActions';
import { sameRunningModelSnapshot } from './utils/runningModels';
import {
  readLocalInferenceSessionState,
  writeLocalInferenceSessionState,
} from './utils/sessionState';

interface LocalInferenceViewProps {
  refreshRequestId?: number;
  isSidebarCollapsed?: boolean;
  isVisible?: boolean;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  onOpenModelSettings?: () => void;
  updateBadge?: React.ReactNode;
}

type MarketplacePanelWithRuntimeProp = React.ComponentProps<typeof MarketplacePanel> & {
  onOpenRuntimeSettings?: () => void;
};
const MarketplacePanelView =
  MarketplacePanel as React.ComponentType<MarketplacePanelWithRuntimeProp>;

type MarketplaceDownloadSidebarWithActions = React.ComponentProps<
  typeof MarketplaceDownloadSidebar
> & {
  onRetry?: (model: MarketplaceModel) => void;
  onLoadAndChat?: (model: MarketplaceModel) => void;
};
const MarketplaceDownloadSidebarView =
  MarketplaceDownloadSidebar as React.ComponentType<MarketplaceDownloadSidebarWithActions>;

let cachedStatus: LlamaCppStatusSnapshot | null = null;

const LocalInferenceView: React.FC<LocalInferenceViewProps> = ({
  refreshRequestId,
  isSidebarCollapsed,
  isVisible = true,
  onToggleSidebar,
  onNewChat,
  onOpenModelSettings,
  updateBadge,
}) => {
  const restoredSessionRef = useRef<LocalInferenceSessionState | null>(null);
  if (restoredSessionRef.current === null) {
    restoredSessionRef.current = readLocalInferenceSessionState();
  }
  const [activeTab, setActiveTab] = useState<LocalInferenceTab>(
    restoredSessionRef.current?.activeTab ?? 'models',
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(
    LocalInferenceSettingsSection.Storage,
  );
  const [status, setStatus] = useState<LlamaCppStatusSnapshot | null>(cachedStatus);
  const [localModels, setLocalModels] = useState<LlamaCppModel[]>([]);
  const [runningModels, setRunningModels] = useState<LlamaCppRunningModel[]>([]);
  const [modelsDir, setModelsDir] = useState('');
  const [inspectorModel, setInspectorModel] = useState<LlamaCppModel | null>(null);
  const [inspectorInitialTab, setInspectorInitialTab] = useState<ModelInspectorTab>(
    ModelInspectorTab.Config,
  );
  const [loading, setLoading] = useState(false);
  const isRunning = status?.status === 'running';
  useI18nLanguage();

  const updateCachedStatus = useCallback((nextStatus: LlamaCppStatusSnapshot) => {
    cachedStatus = nextStatus;
    setStatus(nextStatus);
  }, []);

  const runtimeInstallProgress = useRuntimeInstallProgress();
  const { notifyBackgroundContinuation } = useRuntimeInstallBackgroundNotifications({
    isVisible,
    snapshot: runtimeInstallProgress.snapshot,
    refresh: runtimeInstallProgress.refresh,
  });

  const installedModelPathMap = useMemo(
    () =>
      new Map(
        localModels
          .filter((model): model is LlamaCppModel & { path: string } => Boolean(model.path))
          .map(model => [model.path, model.name]),
      ),
    [localModels],
  );
  const {
    hardware: marketplaceHardware,
    hardwareChecked: marketplaceHardwareChecked,
    refreshHardware,
  } = useMarketplaceHardware();
  const installedRuntimeBuild = useMemo(
    () => parseLlamaCppBuildNumber(status?.version),
    [status?.version],
  );
  const searchHardware = useMemo(
    () => toMarketplaceSearchHardware(marketplaceHardware),
    [marketplaceHardware],
  );
  const {
    marketplaceModels,
    marketplaceLoading,
    marketplaceError,
    marketplaceHasSearched,
    marketplaceTotalCount,
    marketplaceHasNextPage,
    marketplaceSearchParams,
    marketplaceQueryRef,
    marketplaceHasSearchedRef,
    setMarketplaceHasSearched,
    searchMarketplace,
    handleMarketplaceSearch,
    handleMarketplaceQueryChange,
    markMarketplaceInstalled,
    markMarketplaceUninstalled,
  } = useMarketplaceSearch();

  const showToast = useCallback(
    (message: string, kind: LocalInferenceToastKindType = LocalInferenceToastKind.Info) => {
      if (kind === LocalInferenceToastKind.Error) showAppErrorToast(message);
      else if (kind === LocalInferenceToastKind.Success) showAppSuccessToast(message);
      else showAppInfoToast(message);
    },
    [],
  );

  const { modelPreferences, refreshModelPreferences, saveModelPreferences } = useModelPreferences({
    runningModels,
    setLoading,
    showToast,
  });

  const refreshStatus = useCallback(async () => {
    const nextStatus = await window.electron.llamacpp.status();
    updateCachedStatus(nextStatus);
    return nextStatus;
  }, [updateCachedStatus]);

  const refreshLocalModels = useCallback(async () => {
    const models = await window.electron.llamacpp.listLocalModels();
    setLocalModels(models);
    return models;
  }, []);

  const refreshModelsDir = useCallback(async () => {
    const nextModelsDir = await window.electron.llamacpp.modelsDir();
    setModelsDir(nextModelsDir);
    return nextModelsDir;
  }, []);

  const refreshRunningModels = useCallback(async () => {
    const models = await window.electron.llamacpp.listRunningModels();
    setRunningModels(current => (sameRunningModelSnapshot(current, models) ? current : models));
    return models;
  }, []);

  const runAction = useCallback(
    async (action: () => Promise<void>) => {
      setLoading(true);
      try {
        await action();
      } catch (actionError) {
        showToast(
          getLocalInferenceUserFacingErrorMessage(actionError),
          LocalInferenceToastKind.Error,
        );
      } finally {
        setLoading(false);
      }
    },
    [showToast],
  );

  const {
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
  } = useMarketplaceInstall({ showToast, refreshLocalModels, markMarketplaceInstalled });

  const canLowerContextForModel = useCallback(
    (model: LlamaCppModel) => {
      const currentContext = getPreferredContext(model, undefined, modelPreferences[model.name]);
      const trainedLimit = model.trained_context_length ?? model.details?.context_length;
      return getNextLowerContextPreset(currentContext, trainedLimit) !== undefined;
    },
    [modelPreferences],
  );

  const {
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
  } = useLocalModelActions({
    runAction,
    showToast,
    setRunningModels,
    refreshStatus,
    refreshRunningModels,
    refreshLocalModels,
    refreshModelPreferences,
    markMarketplaceUninstalled,
    canLowerContextForModel,
  });

  const {
    importingModels,
    handleImportModelFiles,
    handleChatWithModel,
    handleLoadInstalledMarketplaceModel,
    handleLoadAndChatMarketplaceModel,
    handleRetryLowerContext,
    handlePickModelsDir,
    handleOpenModelsDir,
  } = useLocalInferenceWorkflows({
    isRunning,
    localModels,
    modelsDir,
    modelPreferences,
    marketplaceDownloadPanelProgress,
    marketplaceQueryRef,
    marketplaceHasSearchedRef,
    setStatus: updateCachedStatus,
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
  });

  const visibleMarketplaceModels = useMemo(() => {
    const scored = marketplaceModels.map(model =>
      withMarketplaceScore(model, {
        hardware: marketplaceHardware,
        task: marketplaceSearchParams.task,
        installedLlamaCppBuild: installedRuntimeBuild,
      }),
    );
    const isRecommendationBrowse =
      marketplaceSearchParams.featuredOnly || marketplaceSearchParams.fit === 'recommended';
    return marketplaceSearchParams.fit === 'all'
      ? scored
      : isRecommendationBrowse
        ? filterMarketplaceModelsForRecommendation(scored)
        : filterMarketplaceModelsForDevice(
            scored,
            marketplaceSearchParams.fit,
            marketplaceSearchParams.minStars,
          );
  }, [installedRuntimeBuild, marketplaceHardware, marketplaceModels, marketplaceSearchParams]);

  const handleMarketplaceSearchWithHardware = useCallback(
    (overrides?: MarketplaceSearchParams) => {
      handleMarketplaceSearch({
        ...overrides,
        ...(searchHardware ? { hardware: searchHardware } : {}),
        ...(installedRuntimeBuild !== undefined
          ? { installedLlamaCppBuild: installedRuntimeBuild }
          : {}),
      });
    },
    [handleMarketplaceSearch, installedRuntimeBuild, searchHardware],
  );

  const access = useLocalInferenceAccessSettings({
    isRunning,
    localModels,
    runningModels,
    runAction,
    refreshLocalModels,
    onRestartStatus: updateCachedStatus,
    showToast,
  });
  const { refreshServiceConfig, openAccessSettings } = access;

  const memory = useLocalInferenceMemorySettings({ runAction, showToast });
  const { openMemorySettings } = memory;

  const openSettingsSheet = useCallback(
    (section: SettingsSection = LocalInferenceSettingsSection.Storage) => {
      setSettingsSection(section);
      openAccessSettings();
      openMemorySettings();
      setSettingsOpen(true);
    },
    [openAccessSettings, openMemorySettings],
  );

  const handleSettingsOpenChange = useCallback(
    (open: boolean) => {
      if (!open) void notifyBackgroundContinuation();
      setSettingsOpen(open);
    },
    [notifyBackgroundContinuation],
  );

  useMarketplaceRecommendations({
    activeTab,
    hasSearched: marketplaceHasSearched,
    query: marketplaceQueryRef.current,
    hardware: searchHardware,
    installedLlamaCppBuild: installedRuntimeBuild,
    onHasSearchedChange: setMarketplaceHasSearched,
    onSearch: searchMarketplace,
  });

  useEffect(() => {
    const timer = window.setTimeout(() => writeLocalInferenceSessionState({ activeTab }), 500);
    return () => window.clearTimeout(timer);
  }, [activeTab]);

  useEffect(() => {
    if (!isVisible) return;
    void runAction(async () => {
      const nextStatus = await refreshStatus();
      await refreshLocalModels();
      await refreshModelsDir();
      await refreshServiceConfig();
      await refreshModelPreferences();
      if (nextStatus.status === 'running') {
        await refreshRunningModels();
      }
    });
  }, [
    isVisible,
    refreshLocalModels,
    refreshModelPreferences,
    refreshModelsDir,
    refreshRequestId,
    refreshRunningModels,
    refreshServiceConfig,
    refreshStatus,
    runAction,
  ]);

  const runningModelSignature = runningModels.map(model => model.name || model.model).join('|');
  useEffect(() => {
    if (!isVisible) return;
    void refreshHardware().catch(() => undefined);
  }, [isVisible, refreshHardware, runningModelSignature, status?.status]);

  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setInterval(() => {
      void refreshRunningModels().catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [isRunning, refreshRunningModels]);

  const handleSaveModelInspectorPreferences = useCallback(
    async (modelName: string, input: ModelInspectorSaveInput): Promise<boolean> =>
      saveModelPreferences(modelName, input),
    [saveModelPreferences],
  );

  const handleTabChange = useCallback(
    (value: string) => {
      const nextTab = value as LocalInferenceTab;
      if (nextTab === activeTab) return;
      setInspectorModel(null);
      setActiveTab(nextTab);
    },
    [activeTab],
  );

  const downloadPhase = marketplaceDownloadPanelProgress?.phase;
  const showDownloadChip = Boolean(
    marketplaceDownloadModel && (pulling || downloadPhase === 'done' || downloadPhase === 'failed'),
  );
  const hasCudaGpu =
    !marketplaceHardwareChecked || Boolean(marketplaceHardware && marketplaceHardware.gpuCount > 0);

  return (
    <div data-page-canvas className="relative flex h-full flex-1 flex-col bg-background">
      <Tabs
        value={activeTab}
        onValueChange={handleTabChange}
        className="flex h-full min-h-0 flex-1 flex-col gap-0"
      >
        <PageHeader
          title={i18nService.t('localInferenceTitle')}
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleSidebar={onToggleSidebar}
          onNewChat={onNewChat}
          updateBadge={updateBadge}
          actions={
            <div className="flex items-center gap-1.5">
              {showDownloadChip ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-local-inference-download-indicator="true"
                  onClick={openMarketplaceDownloadPanel}
                >
                  {pulling ? (
                    <Download data-icon="inline-start" className="size-4" strokeWidth={1.75} />
                  ) : downloadPhase === 'done' ? (
                    <Check
                      data-icon="inline-start"
                      className="size-4 text-success"
                      strokeWidth={1.75}
                    />
                  ) : (
                    <AlertCircle
                      data-icon="inline-start"
                      className="size-4 text-destructive"
                      strokeWidth={1.75}
                    />
                  )}
                  <span className="font-mono tabular-nums">
                    {pulling
                      ? typeof marketplaceDownloadPanelProgress?.percent === 'number'
                        ? `${i18nService.t('marketplaceDownloadInProgress')} ${marketplaceDownloadPanelProgress.percent}%`
                        : i18nService.t('marketplaceDownloadInProgress')
                      : downloadPhase === 'done'
                        ? i18nService.t('localInferenceDownloadDoneChip')
                        : i18nService.t('localInferenceDownloadFailedChip')}
                  </span>
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={i18nService.t('localInferenceSettings')}
                data-local-inference-settings-trigger="true"
                onClick={() => openSettingsSheet(LocalInferenceSettingsSection.Storage)}
              >
                <SlidersHorizontal data-icon="inline-start" className="size-4" strokeWidth={1.75} />
                <span>{i18nService.t('localInferenceSettings')}</span>
              </Button>
            </div>
          }
          tabs={
            <PageTabs
              bare
              value={activeTab}
              items={[
                { value: 'models' as const, label: i18nService.t('localInferenceTabModels') },
                {
                  value: 'marketplace' as const,
                  label: i18nService.t('localInferenceTabMarketplace'),
                },
              ]}
            />
          }
        />

        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <div
            className={
              activeTab === 'marketplace'
                ? 'min-w-0 flex-1 overflow-hidden [overflow-anchor:none]'
                : 'min-w-0 flex-1 overflow-y-auto scrollbar-gutter-stable [overflow-anchor:none]'
            }
          >
            <div
              className={
                activeTab === 'marketplace'
                  ? 'mx-auto flex h-full min-h-0 w-full max-w-5xl flex-col gap-4 px-4 py-4 sm:px-6'
                  : 'mx-auto w-full max-w-5xl space-y-4 px-4 py-4 sm:px-6'
              }
            >
              <TabsContent
                value="models"
                keepMounted
                className={activeTab === 'models' ? 'min-h-0' : 'hidden'}
              >
                <ModelsPanel
                  loading={loading}
                  loadingModelName={loadingModelName}
                  cancellingModelLoad={cancellingModelLoad}
                  unloadingModelName={unloadingModelName}
                  localModels={localModels}
                  runningModels={runningModels}
                  modelPreferences={modelPreferences}
                  status={status}
                  hardwareSummary={marketplaceHardware}
                  hardwareSummaryReady={marketplaceHardwareChecked}
                  runtimeInstallSnapshot={runtimeInstallProgress.snapshot}
                  loadFailures={loadFailures}
                  onNotify={showToast}
                  onLoadModel={model => void handleLoadModel(model)}
                  onCancelModelLoad={handleCancelModelLoad}
                  onUnload={handleUnload}
                  onDelete={handleDelete}
                  onUnloadAndDelete={handleUnloadAndDelete}
                  onChatWithModel={onNewChat ? handleChatWithModel : undefined}
                  onRetryLowerContext={handleRetryLowerContext}
                  onDismissLoadFailure={dismissLoadFailure}
                  onOpenInspector={model => {
                    setInspectorInitialTab(ModelInspectorTab.Config);
                    setInspectorModel(model);
                  }}
                  onOpenMarketplace={() => handleTabChange('marketplace')}
                  onOpenLaunchLog={model => {
                    setInspectorInitialTab(ModelInspectorTab.Logs);
                    setInspectorModel(model);
                  }}
                  onOpenRuntimeSettings={() =>
                    openSettingsSheet(LocalInferenceSettingsSection.Runtime)
                  }
                  onOpenModelSettings={onOpenModelSettings}
                  onImportModelFiles={() => void handleImportModelFiles()}
                />
              </TabsContent>

              <TabsContent
                value="marketplace"
                keepMounted
                className={activeTab === 'marketplace' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}
              >
                <MarketplacePanelView
                  loading={loading}
                  models={visibleMarketplaceModels}
                  hasSearched={marketplaceHasSearched}
                  marketplaceLoading={marketplaceLoading}
                  marketplaceError={marketplaceError}
                  totalCount={marketplaceTotalCount}
                  hasNextPage={marketplaceHasNextPage}
                  initialQuery={marketplaceQueryRef.current}
                  installedModelPathMap={installedModelPathMap}
                  hardwareSummary={marketplaceHardware}
                  hardwareSummaryReady={marketplaceHardwareChecked}
                  installedRuntimeBuild={installedRuntimeBuild}
                  activeDownloadModelId={pulling ? (activePullName ?? undefined) : undefined}
                  onQueryChange={handleMarketplaceQueryChange}
                  onSearch={handleMarketplaceSearchWithHardware}
                  onInstall={handleMarketplaceInstall}
                  onOpenDownloadPanel={openMarketplaceDownloadPanel}
                  onOpenRuntimeSettings={() =>
                    openSettingsSheet(LocalInferenceSettingsSection.Runtime)
                  }
                />
              </TabsContent>
            </div>
          </div>

          <MarketplaceDownloadSidebarView
            visible={marketplaceDownloadPanelVisible && marketplaceDownloadModel !== null}
            model={marketplaceDownloadModel}
            progress={marketplaceDownloadPanelProgress}
            onClose={() => setMarketplaceDownloadPanelVisible(false)}
            onCancel={modelId => void window.electron.llamacpp.cancelInstall(modelId)}
            onLoadModel={handleLoadInstalledMarketplaceModel}
            onRetry={model => void handleMarketplaceInstall(model)}
            onLoadAndChat={handleLoadAndChatMarketplaceModel}
          />
        </div>
      </Tabs>

      <ModelInspectorSheet
        open={inspectorModel !== null}
        model={inspectorModel}
        initialTab={inspectorInitialTab}
        saving={loading}
        runningModel={
          inspectorModel
            ? runningModels.find(
                model => model.name === inspectorModel.name || model.model === inspectorModel.name,
              )
            : undefined
        }
        preference={inspectorModel ? modelPreferences[inspectorModel.name] : undefined}
        serviceConfig={access.serviceConfig}
        onOpenChange={nextOpen => {
          if (!nextOpen) {
            setInspectorModel(null);
            setInspectorInitialTab(ModelInspectorTab.Config);
          }
        }}
        onValidationError={message => showToast(message, LocalInferenceToastKind.Error)}
        onNotify={showToast}
        onSavePreferences={input => {
          if (!inspectorModel) return Promise.resolve(false);
          return handleSaveModelInspectorPreferences(inspectorModel.name, input);
        }}
      />

      <LocalInferenceSettingsSheet
        open={settingsOpen}
        initialSection={settingsSection}
        saving={loading}
        importingModels={importingModels}
        modelsDir={modelsDir}
        memoryPolicy={memory.draftMemoryPolicy}
        memoryBudgetPercent={memory.draftMemoryBudgetPercent}
        systemMemorySnapshot={memory.systemMemorySnapshot}
        runtimeInstallSnapshot={runtimeInstallProgress.snapshot}
        hasCudaGpu={hasCudaGpu}
        allowLanAccess={access.draftAllowLanAccess}
        keepRunningOnAppQuit={access.draftKeepRunningOnAppQuit}
        willRestartOnSave={isRunning}
        port={access.draftPort}
        lanGatewayPort={access.lanGatewayPort}
        lanToken={access.draftLanToken}
        exampleModelName={access.exampleModelName}
        onOpenChange={handleSettingsOpenChange}
        onPickDirectory={() => void handlePickModelsDir()}
        onOpenDirectory={handleOpenModelsDir}
        onImportModelFiles={() => void handleImportModelFiles()}
        onMemoryPolicyChange={memory.setDraftMemoryPolicy}
        onMemoryBudgetPercentChange={memory.setDraftMemoryBudgetPercent}
        onSaveMemorySettings={memory.saveMemorySettings}
        onAllowLanAccessChange={access.setDraftAllowLanAccess}
        onKeepRunningOnAppQuitChange={access.setDraftKeepRunningOnAppQuit}
        onPortChange={access.setDraftPort}
        onSaveAccessSettings={access.saveAccessSettings}
        onRegenerateLanToken={access.regenerateLanToken}
        onNotify={showToast}
      />
    </div>
  );
};

/** @knipignore Reached through a dynamic import() cast in LocalInferenceView.marketplace.test.ts. */
export const __test__shouldBlockModelAction = (input: {
  modelName: string;
  unloadingModelName: string | null;
}) => shouldBlockModelAction(input);

/** @knipignore Reached through a dynamic import() cast in LocalInferenceView.marketplace.test.ts. */
export const __test__getRemainingBusyMs = (input: {
  startedAtMs: number;
  nowMs: number;
  minimumBusyMs: number;
}) => getRemainingBusyMs(input);

export default LocalInferenceView;
