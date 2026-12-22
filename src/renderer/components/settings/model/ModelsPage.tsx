import { ModelPicker } from '@shared/components/model-picker/ModelPicker';
import { Button } from '@shared/components/ui/button';
import { DestructiveConfirmDialog } from '@shared/components/ui/destructive-confirm-dialog';
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import type { AISphereSnapshot } from '../../../../shared/aisphere';
import type {
  MagpieProviderSummary,
  MagpieSaveProviderInput,
} from '../../../../shared/magpie/types';
import { AISphereStatus } from '../../../../shared/aisphere';
import { refreshMagpieModels, selectMagpieDefaultModel } from '../../../services/availableModels';
import { i18nService } from '../../../services/i18n';
import {
  getModelPickerLabels,
  getRecentModelIds,
  recordRecentModelId,
  toModelPickerItem,
} from '../../../services/modelSettings/modelCapabilities';
import {
  classifyProviderError,
  type ClassifiedProviderError,
  type ProviderErrorAction,
} from '../../../services/modelSettings/providerErrorClassifier';
import type { ConsolidatedProviderPreset } from '../../../services/modelSettings/providerPresets';
import { useModelServiceAutoStart } from '../../../services/modelSettings/useModelServiceAutoStart';
import { neutralRuntimeName } from '../../../services/runtimeNameNeutralizer';
import { showAppToast } from '../../../services/toastNotification';
import type { RootState } from '../../../store';
import { AddProviderWizard } from './AddProviderWizard';
import { ConfiguredProvidersSection } from './ConfiguredProvidersSection';
import { EditProviderDialog } from './EditProviderDialog';
import {
  CommunityFreeNoticeBanner,
  ModelsZeroState,
  resolveCommunityFreeNotice,
} from './ModelsZeroState';
import { OrgPlatformBanner, OrgPlatformConnectDialog } from './OrgPlatformBanner';
import { ScenarioModelsSection } from './ScenarioModelsSection';
import { useMagpiePreferences } from './useMagpiePreferences';

export interface ModelsPageProps {
  onNavigateTab?: (tab: 'general') => void;
  onOpenLocalModels?: () => void;
  showLocalModelsEntry?: boolean;
}

export function ModelsPage({
  onNavigateTab,
  onOpenLocalModels,
  showLocalModelsEntry = true,
}: ModelsPageProps) {
  const { status, isStarting, startError, retryStart } = useModelServiceAutoStart();
  const running = status?.state === 'running';
  const availableModels = useSelector((state: RootState) => state.model.availableModels);
  const defaultSelectedModel = useSelector((state: RootState) => state.model.defaultSelectedModel);
  const { preferences, update: updatePreferences } = useMagpiePreferences(running);

  const [providers, setProviders] = useState<MagpieProviderSummary[]>([]);
  const providersRevisionRef = useRef(0);
  const [orgSnapshot, setOrgSnapshot] = useState<AISphereSnapshot | null>(null);
  const [providerErrors, setProviderErrors] = useState<Record<string, ClassifiedProviderError>>({});
  const [testingProviderId, setTestingProviderId] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardPreset, setWizardPreset] = useState<ConsolidatedProviderPreset | null>(null);
  const [editingProvider, setEditingProvider] = useState<MagpieProviderSummary | null>(null);
  const [deletingProvider, setDeletingProvider] = useState<MagpieProviderSummary | null>(null);
  const [orgDialogOpen, setOrgDialogOpen] = useState(false);
  const [subsRestartBanner, setSubsRestartBanner] = useState(false);
  const [subsBusy, setSubsBusy] = useState(false);

  const refreshAll = useCallback(async () => {
    const providersRevision = providersRevisionRef.current;
    try {
      const [nextProviders, nextOrg] = await Promise.all([
        window.electron?.magpie?.providers?.().catch(() => []) ?? [],
        window.electron?.managedProviders?.aisphereSnapshot?.().catch(() => null) ?? null,
      ]);
      if (providersRevision === providersRevisionRef.current) setProviders(nextProviders);
      setOrgSnapshot(nextOrg);
      await refreshMagpieModels();
    } catch (error) {
      console.error('[ModelsPage] Failed to refresh model catalog:', error);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [running, refreshAll]);

  useEffect(() => {
    const unsubscribe = window.electron?.managedProviders?.onChanged?.(() => {
      void refreshAll();
    });
    return () => {
      unsubscribe?.();
    };
  }, [refreshAll]);

  const pickerItems = useMemo(() => availableModels.map(toModelPickerItem), [availableModels]);
  const pickerLabels = useMemo(() => getModelPickerLabels(), []);
  const recentIds = useMemo(() => getRecentModelIds(), []);

  const personalProviders = useMemo(() => providers.filter(p => !p.isHostManaged), [providers]);

  const orgConnected = Boolean(
    orgSnapshot?.address && orgSnapshot.status !== AISphereStatus.Unconfigured,
  );
  const communityFreeNotice = useMemo(
    () => (orgConnected ? null : resolveCommunityFreeNotice(status?.diagnostics?.recentErrors)),
    [orgConnected, status?.diagnostics?.recentErrors],
  );
  const isZeroState =
    !orgConnected &&
    personalProviders.length === 0 &&
    availableModels.length === 0 &&
    !status?.subscriptionAccountsEnabled &&
    !isStarting;

  const handleSignInCommunity = async () => {
    try {
      const result = await window.electron?.auth?.communityLogin?.();
      if (result && !result.success && result.error) {
        showAppToast({ message: result.error, isError: true });
      }
    } catch (error) {
      showAppToast({
        message:
          error instanceof Error ? neutralRuntimeName(error.message) : i18nService.t('saveFailed'),
        isError: true,
      });
    }
  };

  const handleSaveNewProvider = async (
    input: MagpieSaveProviderInput,
    defaultModelToSelect?: string,
  ) => {
    if (!running) {
      const started = await retryStart();
      if (started?.state !== 'running') {
        throw new Error(i18nService.t('magpieGatewayStartFailedHint'));
      }
    }
    // Know the new provider's identity before saving so duplicate model names
    // cannot redirect its default selection to an existing provider.
    const id = `provider-${crypto.randomUUID()}`;
    const savedList = await window.electron.magpie.saveProvider({ ...input, id });
    // Starting the service also refreshes the page. Its pre-save provider read
    // must not overwrite the newly persisted list when it finishes later.
    providersRevisionRef.current += 1;
    setProviders(savedList);
    try {
      const catalog = await refreshMagpieModels();
      if (defaultModelToSelect) {
        const ownedModels = catalog.models.filter(model => model.owned_by === id);
        const model =
          ownedModels.find(model => model.id === `${id}/${defaultModelToSelect}`) ??
          ownedModels.find(model => model.id === defaultModelToSelect);
        if (!model) throw new Error('Saved provider model is unavailable in the catalog');
        await selectMagpieDefaultModel(model.id);
        recordRecentModelId(model.id);
      }
    } catch (error) {
      // The provider is already persisted. Resolve the form's save so retrying
      // a catalog/default failure cannot create another copy of the provider.
      console.warn(`[ModelsPage] Provider ${id} saved but model setup failed:`, error);
      showAppToast({
        message: i18nService.t('providerWizardSavedSetupIncomplete'),
        isError: false,
      });
      return;
    }
    showAppToast(i18nService.t('savedSuccessfully'));
  };

  const handleSaveEditedProvider = async (input: MagpieSaveProviderInput) => {
    const savedList = await window.electron.magpie.saveProvider(input);
    setProviders(savedList);
    setProviderErrors(prev => {
      if (!input.id || !prev[input.id]) return prev;
      const copy = { ...prev };
      delete copy[input.id];
      return copy;
    });
    await refreshMagpieModels();
    showAppToast(i18nService.t('savedSuccessfully'));
  };

  const handleTestProviderRow = async (provider: MagpieProviderSummary, overrideUrl?: string) => {
    setTestingProviderId(provider.id);
    try {
      const result = await window.electron.magpie.testProvider({
        id: provider.id,
        name: provider.name,
        api: provider.api,
        baseUrl: overrideUrl ?? provider.baseUrl,
        models: provider.models,
        fallback: provider.fallback,
      });
      if (result.ok) {
        setProviderErrors(prev => {
          const copy = { ...prev };
          delete copy[provider.id];
          return copy;
        });
        showAppToast(i18nService.t('magpieTestSuccess'));
      } else {
        setProviderErrors(prev => ({
          ...prev,
          [provider.id]: classifyProviderError({
            testResult: result,
            providerName: provider.name,
            baseUrl: overrideUrl ?? provider.baseUrl,
          }),
        }));
      }
    } catch (error) {
      setProviderErrors(prev => ({
        ...prev,
        [provider.id]: classifyProviderError({
          raw: error instanceof Error ? error.message : String(error),
          providerName: provider.name,
          baseUrl: overrideUrl ?? provider.baseUrl,
        }),
      }));
    } finally {
      setTestingProviderId(null);
    }
  };

  const handleRowErrorAction = async (
    provider: MagpieProviderSummary,
    action: ProviderErrorAction,
    suggestedBaseUrl?: string,
  ) => {
    if (action === 'fix_v1' && suggestedBaseUrl) {
      await window.electron.magpie.saveProvider({
        id: provider.id,
        name: provider.name,
        api: provider.api,
        baseUrl: suggestedBaseUrl,
        models: provider.models,
        fallback: provider.fallback,
        contexts: provider.contexts,
      });
      await handleTestProviderRow(provider, suggestedBaseUrl);
      await refreshAll();
    } else if (action === 'reenter_key' || action === 'manual_models') {
      setEditingProvider(provider);
    } else if (action === 'open_network') {
      onNavigateTab?.('general');
    } else if (action === 'retry') {
      await handleTestProviderRow(provider);
    }
  };

  const handleToggleSubscriptions = async (enabled: boolean) => {
    setSubsBusy(true);
    try {
      if (status?.state !== 'running' && window.electron?.magpie?.start) {
        const started = await window.electron.magpie.start();
        if (started.state !== 'running') {
          throw new Error(
            (started.error ? neutralRuntimeName(started.error) : '') ||
              i18nService.t('magpieGatewayStartFailedHint'),
          );
        }
      }
      await window.electron.magpie.setSubscriptionAccounts(enabled);
      setSubsRestartBanner(true);
      await refreshAll();
    } catch (error) {
      showAppToast({
        message:
          error instanceof Error ? neutralRuntimeName(error.message) : i18nService.t('saveFailed'),
        isError: true,
      });
    } finally {
      setSubsBusy(false);
    }
  };

  const handleDisconnectOrg = async () => {
    try {
      const next = await window.electron.managedProviders.aisphereDisconnect();
      setOrgSnapshot(next);
      await refreshAll();
    } catch (error) {
      showAppToast({
        message:
          error instanceof Error ? neutralRuntimeName(error.message) : i18nService.t('saveFailed'),
        isError: true,
      });
    }
  };

  const handleOrganizationConnection = async (next: AISphereSnapshot) => {
    setOrgSnapshot(next);
    if (
      next.status === AISphereStatus.Ready &&
      !isStarting &&
      (!running || status?.enabled === false)
    ) {
      await retryStart();
    }
    await refreshAll();
  };

  return (
    <div className="space-y-8">
      {(isStarting || startError) && !running && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/40 p-4 text-sm">
          <div className="flex items-center gap-2.5 text-muted-foreground">
            {isStarting && <Loader2 className="size-4 animate-spin" />}
            <span>
              {startError
                ? i18nService.t('magpieGatewayStartFailedHint')
                : i18nService.t('modelsServiceStarting')}
            </span>
          </div>
          {startError && (
            <Button type="button" variant="outline" size="sm" onClick={() => void retryStart()}>
              {i18nService.t('providerErrRetry')}
            </Button>
          )}
        </div>
      )}

      {orgSnapshot && orgConnected && (
        <OrgPlatformBanner
          snapshot={orgSnapshot}
          onRefresh={async () => {
            const next = await window.electron.managedProviders.aisphereRefresh();
            await handleOrganizationConnection(next);
          }}
          onDisconnect={handleDisconnectOrg}
        />
      )}

      {isZeroState ? (
        <ModelsZeroState
          showLocalModelsOption={showLocalModelsEntry}
          enablingSubscriptions={subsBusy}
          communityFreeNotice={communityFreeNotice}
          onSignInCommunity={() => void handleSignInCommunity()}
          onSelectPreset={selected => {
            setWizardPreset(selected);
            setWizardOpen(true);
          }}
          onOpenCustomWizard={() => {
            setWizardPreset(null);
            setWizardOpen(true);
          }}
          onOpenLocalModels={onOpenLocalModels}
          onEnableLocalSubscriptions={() => void handleToggleSubscriptions(true)}
          onConnectOrganization={() => setOrgDialogOpen(true)}
        />
      ) : (
        <>
          {communityFreeNotice && (
            <CommunityFreeNoticeBanner
              notice={communityFreeNotice}
              onSignInCommunity={() => void handleSignInCommunity()}
              onOpenCustomWizard={() => {
                setWizardPreset(null);
                setWizardOpen(true);
              }}
              onOpenLocalModels={showLocalModelsEntry ? onOpenLocalModels : undefined}
            />
          )}
          <section className="space-y-4">
            <div>
              <h2 className="text-base font-semibold text-foreground">
                {i18nService.t('modelsDefaultSectionTitle')}
              </h2>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {i18nService.t('modelsDefaultSectionDesc')}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-card p-4">
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">
                  {i18nService.t('modelsDefaultModelLabel')}
                </div>
                <div className="text-xs text-muted-foreground">
                  {i18nService.t('modelsPickerDefaultHint')}
                </div>
              </div>
              <ModelPicker
                items={pickerItems}
                selectedId={defaultSelectedModel?.id || null}
                recentIds={recentIds}
                align="end"
                triggerClassName="w-52"
                labels={pickerLabels}
                onSelect={item => {
                  recordRecentModelId(item.id);
                  void selectMagpieDefaultModel(item.id);
                }}
              />
            </div>
          </section>

          {preferences && (
            <ScenarioModelsSection
              preferences={preferences}
              pickerLabels={pickerLabels}
              onUpdate={updatePreferences}
            />
          )}

          <ConfiguredProvidersSection
            personalProviders={personalProviders}
            orgConnected={orgConnected}
            providerErrors={providerErrors}
            testingProviderId={testingProviderId}
            showLocalModelsEntry={showLocalModelsEntry}
            subscriptionAccountsEnabled={Boolean(status?.subscriptionAccountsEnabled)}
            subsBusy={subsBusy}
            subsRestartBanner={subsRestartBanner}
            onAddProvider={() => {
              setWizardPreset(null);
              setWizardOpen(true);
            }}
            onTestProvider={p => void handleTestProviderRow(p)}
            onEditProvider={setEditingProvider}
            onDeleteProvider={setDeletingProvider}
            onToggleProviderEnabled={(p, checked) => {
              void window.electron.magpie.setProviderEnabled(p.id, checked).then(next => {
                setProviders(next);
                return refreshMagpieModels();
              });
            }}
            onRowErrorAction={(p, action, url) => void handleRowErrorAction(p, action, url)}
            onOpenLocalModels={onOpenLocalModels}
            onToggleSubscriptions={checked => void handleToggleSubscriptions(checked)}
            onDismissRestartBanner={() => setSubsRestartBanner(false)}
            onRelaunchApp={() => void window.electron.appInfo.relaunch()}
            onOpenOrgDialog={() => setOrgDialogOpen(true)}
          />
        </>
      )}

      <AddProviderWizard
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        initialPreset={wizardPreset}
        onSave={handleSaveNewProvider}
        onOpenNetworkSettings={onNavigateTab ? () => onNavigateTab('general') : undefined}
      />

      {editingProvider && (
        <EditProviderDialog
          open={Boolean(editingProvider)}
          onOpenChange={open => {
            if (!open) setEditingProvider(null);
          }}
          provider={editingProvider}
          onSave={handleSaveEditedProvider}
          onOpenNetworkSettings={onNavigateTab ? () => onNavigateTab('general') : undefined}
        />
      )}

      <OrgPlatformConnectDialog
        open={orgDialogOpen}
        onOpenChange={setOrgDialogOpen}
        initialAddress={orgSnapshot?.address ?? ''}
        onConnected={next => void handleOrganizationConnection(next)}
      />

      <DestructiveConfirmDialog
        open={Boolean(deletingProvider)}
        title={i18nService.t('magpieDeleteProviderTitle')}
        description={i18nService.t('magpieDeleteProviderDescription')}
        cancelLabel={i18nService.t('cancel')}
        confirmLabel={i18nService.t('delete')}
        onCancel={() => setDeletingProvider(null)}
        onConfirm={() => {
          const target = deletingProvider;
          setDeletingProvider(null);
          if (!target) return;
          void window.electron.magpie.deleteProvider(target.id).then(next => {
            setProviders(next);
            return refreshMagpieModels();
          });
        }}
      />
    </div>
  );
}
