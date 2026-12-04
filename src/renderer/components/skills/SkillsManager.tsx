import { Button } from '@shared/components/ui/button';
import { DestructiveConfirmDialog } from '@shared/components/ui/destructive-confirm-dialog';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@shared/components/ui/empty';
import { Sparkles } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDispatch } from 'react-redux';

import { i18nService } from '../../services/i18n';
import { resolveLocalizedText, skillService } from '../../services/skill';
import {
  showAppErrorToast,
  showAppSuccessToast,
  showAppToast,
} from '../../services/toastNotification';
import { setSkills } from '../../store/slices/skillSlice';
import { Skill } from '../../types/skill';
import ErrorMessage from '../ErrorMessage';
import { SkillCategory, SkillTab } from './constants';
import CreateSkillDialog from './CreateSkillDialog';
import { InstalledSkillDossier } from './InstalledSkillDossier';
import { MarketplaceSkillDossier } from './MarketplaceSkillDossier';
import { SkillIndexPane } from './SkillIndexPane';
import SkillSecurityReport from './SkillSecurityReport';
import { SkillsPageToolbar } from './SkillsPageToolbar';
import { useMarketplaceSearchPool } from './useMarketplaceSearchPool';
import { RemoteImportModal } from './manager/RemoteImportModal';
import {
  buildInstalledSkillNames,
  buildMarketplaceNameMap,
  findInstalledSkillForMarketplace,
  isMarketplaceSkillInstalled,
} from './manager/skillMatching';
import type { DirectImportSource } from './manager/types';
import { useInstalledSkillList } from './manager/useInstalledSkillList';
import { useMarketplaceCatalog } from './manager/useMarketplaceCatalog';
import { useSkillInstallFlow } from './manager/useSkillInstallFlow';

interface SkillsManagerProps {
  readOnly?: boolean;
  onCreateByChat?: () => void;
  onTrySkill?: (skillId: string) => void;
  detailContainerRef?: React.RefObject<HTMLDivElement | null>;
}

/**
 * Skills Master-Detail Dossier orchestrator.
 * Renders a 36% left compact index pane (44px rows, search, category pills,
 * keyboard navigation, inline switches) paired with a 64% right persistent
 * editorial dossier showing full SKILL.md documentation and primary actions.
 */
const SkillsManager: React.FC<SkillsManagerProps> = ({ readOnly, onCreateByChat, onTrySkill }) => {
  const dispatch = useDispatch();

  const [skillSearchQuery, setSkillSearchQuery] = useState('');
  const [skillDownloadSource, setSkillDownloadSource] = useState('');
  const [skillActionError, setSkillActionError] = useState('');
  const [isDownloadingSkill, setIsDownloadingSkill] = useState(false);
  const [isAddSkillMenuOpen, setIsAddSkillMenuOpen] = useState(false);
  const [isRemoteImportOpen, setIsRemoteImportOpen] = useState(false);
  const [isCreateCustomSkillOpen, setIsCreateCustomSkillOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<SkillTab>(SkillTab.Installed);
  const [skillCategory, setSkillCategory] = useState<SkillCategory>(SkillCategory.All);
  const [selectedInstalledId, setSelectedInstalledId] = useState<string | null>(null);
  const [selectedMarketplaceId, setSelectedMarketplaceId] = useState<string | null>(null);
  const [skillsPendingDelete, setSkillsPendingDelete] = useState<Skill[]>([]);
  const [isDeletingSkill, setIsDeletingSkill] = useState(false);

  const importInputRef = useRef<HTMLInputElement>(null);

  const {
    installedSkills,
    filteredInstalledSkills,
    selectedVisibleIds,
    selectedUninstallableIds,
    setSelectedInstalledIds,
    toggleInstalledSelection,
    isBatchMode,
    setIsBatchMode,
    isBatchUpdating,
    batchToggleInstalled,
  } = useInstalledSkillList({
    activeTab,
    skillCategory,
    searchQuery: skillSearchQuery,
    setSkillActionError,
    showToast: showAppToast,
  });

  const {
    marketplaceSkills,
    marketplacePageNumber,
    marketplaceHasMore,
    isLoadingMarketplace,
    isLoadingMoreMarketplace,
    loadMarketplacePage,
  } = useMarketplaceCatalog({ activeTab, setSkillActionError });

  const { searchPool, isLoadingSearchPool } = useMarketplaceSearchPool(activeTab, skillSearchQuery);

  const {
    installingSkillId,
    installProgress,
    securityReport,
    isConfirmingInstall,
    openDirectImportSecurityReview,
    handleInstallMarketplaceSkill,
    handleSecurityReportAction,
  } = useSkillInstallFlow({
    installedSkills,
    setSkillActionError,
    showToast: showAppToast,
    onSkillInstalled: skill => {
      setSelectedInstalledId(skill.id);
    },
    onInstallConfirmed: () => {
      setSkillDownloadSource('');
      setIsAddSkillMenuOpen(false);
      setIsRemoteImportOpen(false);
    },
  });

  useEffect(() => {
    if (!isRemoteImportOpen) return;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsRemoteImportOpen(false);
      }
    };

    document.addEventListener('keydown', handleEscape);
    window.setTimeout(() => importInputRef.current?.focus(), 0);
    return () => {
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isRemoteImportOpen]);

  const marketplaceNameMap = useMemo(
    () => buildMarketplaceNameMap(marketplaceSkills),
    [marketplaceSkills],
  );

  const resolveSkillName = useCallback(
    (id: string, fallback: string): string => marketplaceNameMap.get(id) || fallback,
    [marketplaceNameMap],
  );

  const installedSkillIds = useMemo(
    () => new Set(installedSkills.map(skill => skill.id)),
    [installedSkills],
  );
  const installedSkillNames = useMemo(
    () => buildInstalledSkillNames(installedSkills),
    [installedSkills],
  );

  const filteredMarketplaceSkills = useMemo(() => {
    const query = skillSearchQuery.trim().replace(/\s+/g, ' ').toLowerCase();
    const sourceSkills =
      query && searchPool && searchPool.length > 0 ? searchPool : marketplaceSkills;
    if (!query) return sourceSkills;
    return sourceSkills.filter(
      skill =>
        skill.name.toLowerCase().includes(query) ||
        resolveLocalizedText(skill.description).toLowerCase().includes(query),
    );
  }, [marketplaceSkills, searchPool, skillSearchQuery]);

  const activeInstalledSkill = useMemo(() => {
    if (filteredInstalledSkills.length === 0) return null;
    return (
      filteredInstalledSkills.find(skill => skill.id === selectedInstalledId) ??
      filteredInstalledSkills[0]
    );
  }, [filteredInstalledSkills, selectedInstalledId]);

  const activeMarketplaceSkill = useMemo(() => {
    if (filteredMarketplaceSkills.length === 0) return null;
    return (
      filteredMarketplaceSkills.find(skill => skill.id === selectedMarketplaceId) ??
      filteredMarketplaceSkills[0]
    );
  }, [filteredMarketplaceSkills, selectedMarketplaceId]);

  const matchedInstalledForMarketplace = useMemo(() => {
    if (!activeMarketplaceSkill) return undefined;
    return findInstalledSkillForMarketplace(installedSkills, activeMarketplaceSkill);
  }, [activeMarketplaceSkill, installedSkills]);

  const handleToggleSkill = async (skillId: string) => {
    const targetSkill = installedSkills.find(skill => skill.id === skillId);
    if (!targetSkill) return;
    try {
      const updatedSkills = await skillService.setSkillEnabled(skillId, !targetSkill.enabled);
      dispatch(setSkills(updatedSkills));
      setSkillActionError('');
    } catch (error) {
      setSkillActionError(
        error instanceof Error ? error.message : i18nService.t('skillUpdateFailed'),
      );
    }
  };

  const handleRequestDeleteSkill = (skill: Skill) => {
    if (skill.isBuiltIn) {
      showAppErrorToast(i18nService.t('skillBuiltInCannotDelete'));
      return;
    }
    setSkillActionError('');
    setSkillsPendingDelete([skill]);
  };

  const handleCancelDeleteSkill = () => {
    if (isDeletingSkill) return;
    setSkillsPendingDelete([]);
  };

  const handleConfirmDeleteSkill = async () => {
    if (skillsPendingDelete.length === 0 || isDeletingSkill) return;
    setIsDeletingSkill(true);
    setSkillActionError('');
    const deletedSkillIds = new Set<string>();
    try {
      for (const skill of skillsPendingDelete) {
        const result = await skillService.deleteSkill(skill.id);
        if (!result.success) {
          throw new Error(result.error || i18nService.t('skillDeleteFailed'));
        }
        deletedSkillIds.add(skill.id);
        if (result.skills) {
          dispatch(setSkills(result.skills));
        }
      }
      if (selectedInstalledId && deletedSkillIds.has(selectedInstalledId)) {
        setSelectedInstalledId(null);
      }
      setSelectedInstalledIds(current => {
        return new Set([...current].filter(id => !deletedSkillIds.has(id)));
      });
      showAppSuccessToast(i18nService.t('skillDeleted'));
      setSkillsPendingDelete([]);
    } catch (error) {
      setSkillActionError(
        error instanceof Error ? error.message : i18nService.t('skillDeleteFailed'),
      );
      if (deletedSkillIds.size > 0) {
        setSkillsPendingDelete(current => current.filter(skill => !deletedSkillIds.has(skill.id)));
        setSelectedInstalledIds(
          current => new Set([...current].filter(id => !deletedSkillIds.has(id))),
        );
      }
    } finally {
      setIsDeletingSkill(false);
    }
  };

  const handleBatchUninstall = () => {
    const selectedSkills = installedSkills.filter(skill => selectedUninstallableIds.has(skill.id));
    if (selectedSkills.length > 0) setSkillsPendingDelete(selectedSkills);
  };

  const handleClearInstalledFilters = () => {
    setSkillSearchQuery('');
    setSkillCategory(SkillCategory.All);
  };

  const handleAddSkillFromSource = async (source: string, sourceType: DirectImportSource) => {
    const trimmedSource = source.trim();
    if (!trimmedSource) return;
    setIsDownloadingSkill(true);
    setSkillActionError('');
    const result = await skillService.downloadSkill(trimmedSource);
    setIsDownloadingSkill(false);
    if (!result.success) {
      setSkillActionError(result.error || i18nService.t('skillDownloadFailed'));
      return;
    }
    if (result.auditReport && result.pendingInstallId) {
      setIsRemoteImportOpen(false);
      openDirectImportSecurityReview(result.auditReport, result.pendingInstallId, sourceType);
      return;
    }
    if (result.skills) {
      dispatch(setSkills(result.skills));
    }
    showAppToast(i18nService.t('skillImportSuccess'));
    setSkillDownloadSource('');
    setIsAddSkillMenuOpen(false);
    setIsRemoteImportOpen(false);
  };

  const handleUploadSkillZip = async () => {
    if (isDownloadingSkill) return;
    const result = await window.electron.dialog.selectFiles({
      multiple: false,
      title: i18nService.t('uploadSkillZip'),
      filters: [{ name: 'Zip', extensions: ['zip'] }],
    });
    const [selectedPath] = result.paths;
    if (result.success && selectedPath) {
      await handleAddSkillFromSource(selectedPath, 'zip');
    }
  };

  const handleUploadSkillFolder = async () => {
    if (isDownloadingSkill) return;
    const result = await window.electron.dialog.selectDirectory();
    if (result.success && result.path) {
      await handleAddSkillFromSource(result.path, 'folder');
    }
  };

  const handleOpenRemoteImport = () => {
    setIsAddSkillMenuOpen(false);
    setSkillActionError('');
    setSkillDownloadSource('');
    setIsRemoteImportOpen(true);
  };

  const handleCreateByChat = () => {
    setIsAddSkillMenuOpen(false);
    const skillCreator = installedSkills.find(s => s.id === 'skill-creator');

    if (!skillCreator) {
      setActiveTab(SkillTab.Marketplace);
      setSkillSearchQuery('skill-creator');
      showAppToast(i18nService.t('skillCreatorNotInstalled'));
      return;
    }

    if (!skillCreator.enabled) {
      setActiveTab(SkillTab.Installed);
      setSelectedInstalledId(skillCreator.id);
      showAppToast(i18nService.t('skillCreatorNotEnabled'));
      return;
    }

    onCreateByChat?.();
  };

  const handleImportFromDialog = async () => {
    if (isDownloadingSkill) return;
    const trimmed = skillDownloadSource.trim();
    if (!trimmed) return;
    await handleAddSkillFromSource(trimmed, 'remote');
  };

  const handleToggleBatchMode = () => {
    setIsBatchMode(current => {
      if (current) {
        setSelectedInstalledIds(new Set());
      }
      return !current;
    });
  };

  const handleTabChange = (tab: SkillTab) => {
    setActiveTab(tab);
    if (tab !== SkillTab.Installed && isBatchMode) {
      setIsBatchMode(false);
      setSelectedInstalledIds(new Set());
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {skillActionError && !isRemoteImportOpen && (
        <div className="shrink-0 px-4 pt-3">
          <ErrorMessage message={skillActionError} onClose={() => setSkillActionError('')} />
        </div>
      )}

      <SkillsPageToolbar
        activeTab={activeTab}
        installedCount={installedSkills.length}
        readOnly={readOnly}
        isBatchMode={isBatchMode}
        isAddMenuOpen={isAddSkillMenuOpen}
        isDownloading={isDownloadingSkill}
        onTabChange={handleTabChange}
        onToggleBatchMode={handleToggleBatchMode}
        onAddMenuOpenChange={setIsAddSkillMenuOpen}
        onUploadZip={handleUploadSkillZip}
        onUploadFolder={handleUploadSkillFolder}
        onOpenRemoteImport={handleOpenRemoteImport}
        onCreateByChat={handleCreateByChat}
        onCreateCustomSkill={() => setIsCreateCustomSkillOpen(true)}
        onOpenMarketplace={() =>
          void window.electron.shell.openExternal('https://modelscope.cn/skills')
        }
      />

      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden md:grid-cols-[36%_minmax(0,1fr)]">
        <SkillIndexPane
          activeTab={activeTab}
          readOnly={readOnly}
          searchQuery={skillSearchQuery}
          onSearchQueryChange={setSkillSearchQuery}
          onClearSearch={() => setSkillSearchQuery('')}
          category={skillCategory}
          onCategoryChange={setSkillCategory}
          onClearInstalledFilters={handleClearInstalledFilters}
          installedSkills={installedSkills}
          filteredInstalledSkills={filteredInstalledSkills}
          selectedInstalledId={activeInstalledSkill?.id ?? null}
          onSelectInstalledSkill={skill => setSelectedInstalledId(skill.id)}
          onToggleSkill={handleToggleSkill}
          resolveName={resolveSkillName}
          isBatchMode={isBatchMode}
          isBatchUpdating={isBatchUpdating}
          selectedVisibleIds={selectedVisibleIds}
          selectedUninstallableIds={selectedUninstallableIds}
          onExitBatchMode={() => {
            setIsBatchMode(false);
            setSelectedInstalledIds(new Set());
          }}
          onSelectAll={() =>
            setSelectedInstalledIds(new Set(filteredInstalledSkills.map(skill => skill.id)))
          }
          onClearSelection={() => setSelectedInstalledIds(new Set())}
          onToggleSelection={toggleInstalledSelection}
          onBatchToggle={batchToggleInstalled}
          onBatchUninstall={handleBatchUninstall}
          marketplaceSkills={filteredMarketplaceSkills}
          selectedMarketplaceId={activeMarketplaceSkill?.id ?? null}
          onSelectMarketplaceSkill={skill => setSelectedMarketplaceId(skill.id)}
          installedSkillIds={installedSkillIds}
          installedSkillNames={installedSkillNames}
          installingSkillId={installingSkillId}
          installProgress={installProgress}
          isLoadingMarketplace={isLoadingMarketplace}
          isLoadingMoreMarketplace={isLoadingMoreMarketplace}
          isSearchingMarketplace={isLoadingSearchPool}
          marketplacePageNumber={marketplacePageNumber}
          marketplaceHasMore={marketplaceHasMore}
          onMarketplacePageChange={page => void loadMarketplacePage(page)}
        />

        <section
          aria-label={i18nService.t('skillViewSkillMd')}
          className="flex min-h-0 flex-col overflow-hidden bg-background"
        >
          {activeTab === SkillTab.Installed ? (
            activeInstalledSkill ? (
              <InstalledSkillDossier
                skill={activeInstalledSkill}
                displayName={
                  activeInstalledSkill.displayName ||
                  resolveSkillName(activeInstalledSkill.id, activeInstalledSkill.name)
                }
                readOnly={readOnly}
                onToggle={handleToggleSkill}
                onTrySkill={onTrySkill}
                onRequestDelete={handleRequestDeleteSkill}
              />
            ) : (
              <Empty className="flex-1 p-8">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Sparkles className="size-4" strokeWidth={1.75} />
                  </EmptyMedia>
                  <EmptyTitle>
                    {installedSkills.length === 0
                      ? i18nService.t('skillInstalledEmpty')
                      : i18nService.t('skillSelectPrompt')}
                  </EmptyTitle>
                  <EmptyDescription>
                    {installedSkills.length === 0
                      ? i18nService.t('skillInstalledEmptyDescription')
                      : i18nService.t('skillInstalledNoMatchDescription')}
                  </EmptyDescription>
                </EmptyHeader>
                {installedSkills.length === 0 ? (
                  <EmptyContent>
                    <Button
                      type="button"
                      size="default"
                      variant="outline"
                      onClick={() => setActiveTab(SkillTab.Marketplace)}
                    >
                      {i18nService.t('skillTabMarketplace')}
                    </Button>
                  </EmptyContent>
                ) : (
                  <EmptyContent>
                    <Button
                      type="button"
                      size="default"
                      variant="outline"
                      onClick={handleClearInstalledFilters}
                    >
                      {i18nService.t('skillFilterClear')}
                    </Button>
                  </EmptyContent>
                )}
              </Empty>
            )
          ) : activeMarketplaceSkill ? (
            matchedInstalledForMarketplace ? (
              <InstalledSkillDossier
                skill={matchedInstalledForMarketplace}
                displayName={
                  matchedInstalledForMarketplace.displayName ||
                  resolveSkillName(
                    matchedInstalledForMarketplace.id,
                    matchedInstalledForMarketplace.name,
                  )
                }
                readOnly={readOnly}
                onToggle={handleToggleSkill}
                onTrySkill={onTrySkill}
                onRequestDelete={handleRequestDeleteSkill}
              />
            ) : (
              <MarketplaceSkillDossier
                skill={activeMarketplaceSkill}
                readOnly={readOnly}
                isInstalling={installingSkillId === activeMarketplaceSkill.id}
                installProgress={installProgress}
                isInstalled={isMarketplaceSkillInstalled(installedSkills, activeMarketplaceSkill)}
                onInstall={handleInstallMarketplaceSkill}
              />
            )
          ) : (
            <Empty className="flex-1 p-8">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Sparkles className="size-4" strokeWidth={1.75} />
                </EmptyMedia>
                <EmptyTitle>
                  {isLoadingMarketplace
                    ? i18nService.t('loading')
                    : i18nService.t('skillMarketplaceEmpty')}
                </EmptyTitle>
                {!isLoadingMarketplace && (
                  <EmptyDescription>
                    {i18nService.t('skillMarketplaceEmptyDescription')}
                  </EmptyDescription>
                )}
              </EmptyHeader>
            </Empty>
          )}
        </section>
      </div>

      {skillsPendingDelete.length > 0 && (
        <DestructiveConfirmDialog
          open
          title={i18nService.t('deleteSkill')}
          description={
            skillsPendingDelete.length === 1
              ? i18nService.t('skillDeleteConfirm').replace('{name}', skillsPendingDelete[0].name)
              : i18nService
                  .t('skillBatchDeleteConfirm')
                  .replace('{count}', String(skillsPendingDelete.length))
          }
          cancelLabel={i18nService.t('cancel')}
          confirmLabel={i18nService.t('confirmDelete')}
          isConfirming={isDeletingSkill}
          onCancel={handleCancelDeleteSkill}
          onConfirm={handleConfirmDeleteSkill}
        />
      )}

      <RemoteImportModal
        open={isRemoteImportOpen}
        inputRef={importInputRef}
        source={skillDownloadSource}
        onSourceChange={setSkillDownloadSource}
        isDownloading={isDownloadingSkill}
        error={skillActionError}
        onSubmit={handleImportFromDialog}
        onClose={() => {
          setIsRemoteImportOpen(false);
          setSkillActionError('');
        }}
      />

      {securityReport && (
        <SkillSecurityReport
          report={securityReport}
          onAction={handleSecurityReportAction}
          isLoading={isConfirmingInstall}
          error={skillActionError}
        />
      )}

      <CreateSkillDialog open={isCreateCustomSkillOpen} onOpenChange={setIsCreateCustomSkillOpen} />
    </div>
  );
};

export default SkillsManager;
