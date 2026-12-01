import { Button } from '@shared/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@shared/components/ui/input-group';
import { cn } from '@shared/lib/utils';
import { Search, X } from 'lucide-react';
import React, { useCallback, useRef } from 'react';

import { i18nService } from '../../services/i18n';
import type { MarketplaceSkill, Skill } from '../../types/skill';
import { ListPagination } from '../common/ListPagination';
import { skillCategories, SkillCategory, SkillCategoryTranslationKey, SkillTab } from './constants';
import { InstalledSkillIndexRows, MarketplaceSkillIndexRows } from './SkillIndexRows';

interface SkillIndexPaneProps {
  activeTab: SkillTab;
  readOnly?: boolean;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onClearSearch: () => void;
  category: SkillCategory;
  onCategoryChange: (category: SkillCategory) => void;
  onClearInstalledFilters: () => void;
  installedSkills: Skill[];
  filteredInstalledSkills: Skill[];
  selectedInstalledId: string | null;
  onSelectInstalledSkill: (skill: Skill) => void;
  onToggleSkill: (skillId: string) => void;
  resolveName: (id: string, fallback: string) => string;
  isBatchMode: boolean;
  isBatchUpdating: boolean;
  selectedVisibleIds: ReadonlySet<string>;
  selectedUninstallableIds: ReadonlySet<string>;
  onExitBatchMode: () => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onToggleSelection: (skillId: string) => void;
  onBatchToggle: (enabled: boolean) => void;
  onBatchUninstall: () => void;
  marketplaceSkills: MarketplaceSkill[];
  selectedMarketplaceId: string | null;
  onSelectMarketplaceSkill: (skill: MarketplaceSkill) => void;
  installedSkillIds: ReadonlySet<string>;
  installedSkillNames: ReadonlySet<string>;
  installingSkillId: string | null;
  installProgress: number;
  isLoadingMarketplace: boolean;
  isLoadingMoreMarketplace: boolean;
  isSearchingMarketplace: boolean;
  marketplacePageNumber: number;
  marketplaceHasMore: boolean;
  onMarketplacePageChange: (page: number) => void;
}

export const SkillIndexPane: React.FC<SkillIndexPaneProps> = ({
  activeTab,
  readOnly,
  searchQuery,
  onSearchQueryChange,
  onClearSearch,
  category,
  onCategoryChange,
  onClearInstalledFilters,
  installedSkills,
  filteredInstalledSkills,
  selectedInstalledId,
  onSelectInstalledSkill,
  onToggleSkill,
  resolveName,
  isBatchMode,
  isBatchUpdating,
  selectedVisibleIds,
  selectedUninstallableIds,
  onExitBatchMode,
  onSelectAll,
  onClearSelection,
  onToggleSelection,
  onBatchToggle,
  onBatchUninstall,
  marketplaceSkills,
  selectedMarketplaceId,
  onSelectMarketplaceSkill,
  installedSkillIds,
  installedSkillNames,
  installingSkillId,
  installProgress,
  isLoadingMarketplace,
  isLoadingMoreMarketplace,
  isSearchingMarketplace,
  marketplacePageNumber,
  marketplaceHasMore,
  onMarketplacePageChange,
}) => {
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const registerRowRef = useCallback((id: string, node: HTMLDivElement | null) => {
    if (node) rowRefs.current.set(id, node);
    else rowRefs.current.delete(id);
  }, []);

  const scrollRowIntoView = useCallback((id: string) => {
    rowRefs.current.get(id)?.scrollIntoView({ block: 'nearest' });
  }, []);

  const handleListKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const key = event.key;
      if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') {
        return;
      }

      if (activeTab === SkillTab.Installed) {
        if (filteredInstalledSkills.length === 0) return;
        event.preventDefault();
        const currentIndex = filteredInstalledSkills.findIndex(
          item => item.id === selectedInstalledId,
        );
        let nextIndex = 0;
        if (key === 'ArrowDown') {
          nextIndex =
            currentIndex < 0 ? 0 : Math.min(filteredInstalledSkills.length - 1, currentIndex + 1);
        } else if (key === 'ArrowUp') {
          nextIndex = currentIndex <= 0 ? 0 : currentIndex - 1;
        } else if (key === 'End') {
          nextIndex = filteredInstalledSkills.length - 1;
        }
        const nextSkill = filteredInstalledSkills[nextIndex];
        if (nextSkill) {
          onSelectInstalledSkill(nextSkill);
          scrollRowIntoView(nextSkill.id);
        }
        return;
      }

      if (marketplaceSkills.length === 0) return;
      event.preventDefault();
      const currentIndex = marketplaceSkills.findIndex(item => item.id === selectedMarketplaceId);
      let nextIndex = 0;
      if (key === 'ArrowDown') {
        nextIndex = currentIndex < 0 ? 0 : Math.min(marketplaceSkills.length - 1, currentIndex + 1);
      } else if (key === 'ArrowUp') {
        nextIndex = currentIndex <= 0 ? 0 : currentIndex - 1;
      } else if (key === 'End') {
        nextIndex = marketplaceSkills.length - 1;
      }
      const nextSkill = marketplaceSkills[nextIndex];
      if (nextSkill) {
        onSelectMarketplaceSkill(nextSkill);
        scrollRowIntoView(nextSkill.id);
      }
    },
    [
      activeTab,
      filteredInstalledSkills,
      marketplaceSkills,
      onSelectInstalledSkill,
      onSelectMarketplaceSkill,
      scrollRowIntoView,
      selectedInstalledId,
      selectedMarketplaceId,
    ],
  );

  return (
    <section
      aria-label={i18nService.t('skills')}
      className="flex min-h-0 flex-col border-b border-border md:border-b-0 md:border-r"
    >
      <div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2.5">
        <InputGroup>
          <InputGroupAddon>
            <Search className="size-4" strokeWidth={1.75} />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            placeholder={i18nService.t('searchSkills')}
            value={searchQuery}
            onChange={event => onSearchQueryChange(event.target.value)}
            aria-label={i18nService.t('searchSkills')}
          />
          {searchQuery && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                size="icon-xs"
                aria-label={i18nService.t('clear')}
                onClick={onClearSearch}
              >
                <X className="size-3.5" strokeWidth={1.75} />
              </InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>

        {activeTab === SkillTab.Installed && (
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label={i18nService.t('skillFilter')}
          >
            {skillCategories.map(item => {
              const isSelected = category === item;
              return (
                <button
                  key={item}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => onCategoryChange(item)}
                  className={cn(
                    'h-7 rounded-full border px-2.5 text-xs transition-colors',
                    isSelected
                      ? 'border-input bg-sidebar-accent font-medium text-foreground'
                      : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground',
                  )}
                >
                  {i18nService.t(SkillCategoryTranslationKey[item])}
                </button>
              );
            })}
          </div>
        )}

        {activeTab === SkillTab.Installed && isBatchMode && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-xs text-muted-foreground">
            <div className="flex items-center gap-1.5">
              <span className="tabular-nums">
                {i18nService
                  .t('skillBatchSelected')
                  .replace('{count}', String(selectedVisibleIds.size))}
              </span>
              <Button type="button" variant="ghost" size="xs" onClick={onSelectAll}>
                {i18nService.t('skillSelectAll')}
              </Button>
              <Button type="button" variant="ghost" size="xs" onClick={onClearSelection}>
                {i18nService.t('skillClearSelection')}
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={readOnly || !selectedVisibleIds.size || isBatchUpdating}
                onClick={() => onBatchToggle(true)}
              >
                {i18nService.t('skillBatchEnable')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={readOnly || !selectedVisibleIds.size || isBatchUpdating}
                onClick={() => onBatchToggle(false)}
              >
                {i18nService.t('skillBatchDisable')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={readOnly || !selectedUninstallableIds.size || isBatchUpdating}
                onClick={onBatchUninstall}
              >
                {i18nService.t('skillUninstall')}
              </Button>
              <Button type="button" variant="ghost" size="xs" onClick={onExitBatchMode}>
                {i18nService.t('cancel')}
              </Button>
            </div>
          </div>
        )}
      </div>

      <div
        role="listbox"
        tabIndex={0}
        aria-label={i18nService.t('skills')}
        onKeyDown={handleListKeyDown}
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1.5 outline-none"
      >
        {activeTab === SkillTab.Installed ? (
          <InstalledSkillIndexRows
            installedSkills={installedSkills}
            filteredSkills={filteredInstalledSkills}
            selectedId={selectedInstalledId}
            readOnly={readOnly}
            isBatchMode={isBatchMode}
            selectedVisibleIds={selectedVisibleIds}
            onSelect={onSelectInstalledSkill}
            onToggleSkill={onToggleSkill}
            onToggleSelection={onToggleSelection}
            onClearFilters={onClearInstalledFilters}
            resolveName={resolveName}
            registerRowRef={registerRowRef}
          />
        ) : (
          <MarketplaceSkillIndexRows
            skills={marketplaceSkills}
            selectedId={selectedMarketplaceId}
            searchQuery={searchQuery}
            installedSkillIds={installedSkillIds}
            installedSkillNames={installedSkillNames}
            installingSkillId={installingSkillId}
            installProgress={installProgress}
            isLoading={isLoadingMarketplace}
            isLoadingMore={isLoadingMoreMarketplace}
            isSearching={isSearchingMarketplace}
            onSelect={onSelectMarketplaceSkill}
            onClearSearch={onClearSearch}
            registerRowRef={registerRowRef}
          />
        )}
      </div>

      {activeTab === SkillTab.Marketplace &&
        !searchQuery.trim() &&
        (marketplacePageNumber > 1 || marketplaceHasMore) && (
          <div className="shrink-0 border-t border-border py-2">
            <ListPagination
              page={marketplacePageNumber}
              hasNext={marketplaceHasMore}
              disabled={isLoadingMoreMarketplace}
              onPageChange={onMarketplacePageChange}
            />
          </div>
        )}
    </section>
  );
};
