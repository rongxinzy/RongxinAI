import { AgentId } from '@shared/agent';
import { DestructiveConfirmDialog } from '@shared/components/ui/destructive-confirm-dialog';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { CoworkSessionExpertSource } from '../../../shared/cowork/sessionExperts';
import { agentService } from '../../services/agent';
import { showAppToast } from '../../services/appToast';
import { i18nService } from '../../services/i18n';
import type { RootState } from '../../store';
import type { Agent } from '../../types/agent';
import { CreateExpertDialog } from './CreateExpertDialog';
import { ExpertProfileDesk } from './ExpertProfileDesk';
import { ExpertRosterRail } from './ExpertRosterRail';
import { shouldShowPresetExpertProfession } from './presetExpertLabels';
import type { ExpertRosterItem, ExpertTabFilter, PresetExpertSummary } from './types';

interface ExpertManagerProps {
  onChatWithExpert?: (agentId: string) => void;
}

const ExpertManager: React.FC<ExpertManagerProps> = ({ onChatWithExpert }) => {
  const agents = useSelector((state: RootState) => state.agent.agents);
  const skills = useSelector((state: RootState) => state.skill.skills);
  const mcpServers = useSelector((state: RootState) => state.mcp.servers);

  const [activeFilter, setActiveFilter] = useState<ExpertTabFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [presetExperts, setPresetExperts] = useState<PresetExpertSummary[]>([]);
  const [isLoadingPresets, setIsLoadingPresets] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Dialogs & install state
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [expertToEdit, setExpertToEdit] = useState<Agent | null>(null);
  const [expertToDelete, setExpertToDelete] = useState<Agent | null>(null);
  const [installingExpertIds, setInstallingExpertIds] = useState<Set<string>>(() => new Set());
  const installingExpertIdsRef = useRef(new Set<string>());
  const [errors, setErrors] = useState<Record<string, string>>({});

  const isZh = i18nService.getLanguage() === 'zh';

  const loadPresetExperts = useCallback(async () => {
    setIsLoadingPresets(true);
    setLoadError('');
    try {
      const result = await window.electron?.agents?.getPresetExperts();
      if (result?.error) {
        setPresetExperts([]);
        setLoadError(result.error);
        return;
      }
      setPresetExperts(result?.experts ?? []);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : i18nService.t('expertPresetsLoadFailed'),
      );
    } finally {
      setIsLoadingPresets(false);
    }
  }, []);

  const refreshAgents = useCallback(async () => {
    try {
      await agentService.loadAgents();
    } catch (error) {
      console.warn('[ExpertManager] failed to refresh agents:', error);
    }
  }, []);

  useEffect(() => {
    void loadPresetExperts();
    void refreshAgents();
  }, [loadPresetExperts, refreshAgents]);

  const handleInstallPreset = useCallback(
    async (preset: PresetExpertSummary) => {
      if (installingExpertIdsRef.current.has(preset.name)) return;

      installingExpertIdsRef.current.add(preset.name);
      setInstallingExpertIds(prev => new Set(prev).add(preset.name));
      setErrors(prev => {
        const next = { ...prev };
        delete next[preset.name];
        return next;
      });

      try {
        const result = await agentService.importExpertPackage(preset.path);
        if (!result?.success || !result.agentIds?.[0]) {
          setErrors(prev => ({
            ...prev,
            [preset.name]: result?.error || i18nService.t('expertInstallError'),
          }));
        } else {
          await refreshAgents();
        }
      } catch (error) {
        setErrors(prev => ({
          ...prev,
          [preset.name]:
            error instanceof Error ? error.message : i18nService.t('expertInstallError'),
        }));
      } finally {
        installingExpertIdsRef.current.delete(preset.name);
        setInstallingExpertIds(prev => {
          const next = new Set(prev);
          next.delete(preset.name);
          return next;
        });
      }
    },
    [refreshAgents],
  );

  const handleImportPackage = useCallback(async () => {
    try {
      const res = await window.electron?.dialog?.selectDirectory?.();
      if (!res?.success || !res.path) {
        return;
      }
      const importRes = await agentService.importExpertPackage(res.path);
      if (importRes.success) {
        await refreshAgents();
        showAppToast(
          i18nService
            .t('importExpertPackageSuccess')
            .replace('{name}', importRes.name || res.path),
        );
      } else {
        showAppToast({
          message: i18nService
            .t('importExpertPackageError')
            .replace('{error}', importRes.error || i18nService.t('unknownError')),
          isError: true,
        });
      }
    } catch (error) {
      console.error('[ExpertManager] import package failed:', error);
      showAppToast({
        message: i18nService
          .t('importExpertPackageError')
          .replace(
            '{error}',
            error instanceof Error ? error.message : i18nService.t('unknownError'),
          ),
        isError: true,
      });
    }
  }, [refreshAgents]);

  const handleDeleteExpert = useCallback(async () => {
    if (!expertToDelete) return;
    try {
      const ok = await agentService.deleteAgent(expertToDelete.id);
      if (ok) {
        await refreshAgents();
      }
    } catch (error) {
      console.error('[ExpertManager] delete expert failed:', error);
    } finally {
      setExpertToDelete(null);
    }
  }, [expertToDelete, refreshAgents]);

  const skillNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const skill of skills) {
      map.set(skill.id, skill.name);
    }
    return map;
  }, [skills]);

  const mcpNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const server of mcpServers) {
      map.set(server.id, server.name);
    }
    return map;
  }, [mcpServers]);

  const customAgents = useMemo(
    () =>
      agents.filter(
        agent =>
          !agent.isDefault &&
          agent.id !== AgentId.Main &&
          (agent.source === 'custom' ||
            (agent.source !== CoworkSessionExpertSource.Package &&
              agent.source !== CoworkSessionExpertSource.Member)),
      ),
    [agents],
  );

  const installedPresetByName = useMemo(() => {
    const map = new Map<string, Agent>();
    for (const agent of agents) {
      if (agent.source === CoworkSessionExpertSource.Package && agent.presetId) {
        map.set(agent.presetId, agent);
      }
    }
    return map;
  }, [agents]);

  const query = searchQuery.trim().toLowerCase();

  const rosterItems = useMemo<ExpertRosterItem[]>(() => {
    const items: ExpertRosterItem[] = [];
    const showCustom = activeFilter === 'all' || activeFilter === 'custom';
    const showPreset = activeFilter === 'all' || activeFilter === 'preset';

    if (showCustom) {
      for (const agent of customAgents) {
        if (
          query &&
          !agent.name.toLowerCase().includes(query) &&
          !(agent.identity && agent.identity.toLowerCase().includes(query)) &&
          !(agent.description && agent.description.toLowerCase().includes(query))
        ) {
          continue;
        }
        items.push({
          kind: 'custom',
          key: `custom:${agent.id}`,
          agent,
          name: agent.name,
          specialty:
            agent.identity?.trim() ||
            agent.description?.trim() ||
            i18nService.t('expertCustomFallbackDescription'),
          skillCount: agent.skillIds?.length ?? 0,
          mcpCount: agent.mcpIds?.length ?? 0,
        });
      }
    }

    if (showPreset) {
      for (const preset of presetExperts) {
        const displayName = isZh ? preset.displayName.zh : preset.displayName.en;
        const profession = isZh ? preset.profession.zh : preset.profession.en;
        const description = isZh ? preset.displayDescription.zh : preset.displayDescription.en;

        if (
          query &&
          !displayName.toLowerCase().includes(query) &&
          !profession.toLowerCase().includes(query) &&
          !description.toLowerCase().includes(query) &&
          !preset.name.toLowerCase().includes(query)
        ) {
          continue;
        }

        const installedAgent = installedPresetByName.get(preset.name);
        const specialty = shouldShowPresetExpertProfession(displayName, profession)
          ? profession.trim()
          : description.trim();

        items.push({
          kind: 'preset',
          key: `preset:${preset.name}`,
          preset,
          installedAgent,
          name: displayName,
          specialty,
          skillCount: installedAgent?.skillIds?.length ?? 0,
          mcpCount: installedAgent?.mcpIds?.length ?? 0,
        });
      }
    }

    return items;
  }, [activeFilter, customAgents, presetExperts, installedPresetByName, query, isZh]);

  const effectiveSelectedKey = useMemo(() => {
    if (selectedKey && rosterItems.some(item => item.key === selectedKey)) {
      return selectedKey;
    }
    return rosterItems[0]?.key ?? null;
  }, [rosterItems, selectedKey]);

  const selectedItem = useMemo(
    () => rosterItems.find(item => item.key === effectiveSelectedKey) ?? null,
    [rosterItems, effectiveSelectedKey],
  );

  const selectedPresetName = selectedItem?.kind === 'preset' ? selectedItem.preset.name : null;

  return (
    <div className="grid h-full min-h-0 w-full grid-cols-1 md:grid-cols-[minmax(260px,34%)_minmax(0,1fr)]">
      <ExpertRosterRail
        items={rosterItems}
        selectedKey={effectiveSelectedKey}
        onSelect={setSelectedKey}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        activeFilter={activeFilter}
        onFilterChange={setActiveFilter}
        customCount={customAgents.length}
        presetCount={presetExperts.length}
        isLoadingPresets={isLoadingPresets}
        loadError={loadError}
        onRetryPresets={() => void loadPresetExperts()}
        onCreate={() => {
          setExpertToEdit(null);
          setIsCreateOpen(true);
        }}
        onImportPackage={() => void handleImportPackage()}
      />

      <ExpertProfileDesk
        item={selectedItem}
        isInstalling={selectedPresetName ? installingExpertIds.has(selectedPresetName) : false}
        installError={selectedPresetName ? errors[selectedPresetName] : undefined}
        skillNameById={skillNameById}
        mcpNameById={mcpNameById}
        onChatWithExpert={onChatWithExpert}
        onInstallPreset={handleInstallPreset}
        onEditCustom={agent => {
          setExpertToEdit(agent);
          setIsCreateOpen(true);
        }}
        onDeleteAgent={setExpertToDelete}
      />

      <CreateExpertDialog
        open={isCreateOpen}
        onOpenChange={setIsCreateOpen}
        expertToEdit={expertToEdit}
        onSaved={async (agent, shouldStartChat) => {
          await refreshAgents();
          setSelectedKey(`custom:${agent.id}`);
          if (shouldStartChat) {
            onChatWithExpert?.(agent.id);
          }
        }}
      />

      <DestructiveConfirmDialog
        open={Boolean(expertToDelete)}
        title={i18nService.t('deleteExpert')}
        description={i18nService.t('deleteExpertConfirm')}
        confirmLabel={i18nService.t('delete')}
        cancelLabel={i18nService.t('cancel')}
        onCancel={() => setExpertToDelete(null)}
        onConfirm={() => void handleDeleteExpert()}
      />
    </div>
  );
};

export default ExpertManager;
