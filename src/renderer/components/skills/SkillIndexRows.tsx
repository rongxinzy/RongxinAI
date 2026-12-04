import { Avatar, AvatarFallback, AvatarImage } from '@shared/components/ui/avatar';
import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import { Checkbox } from '@shared/components/ui/checkbox';
import { Switch } from '@shared/components/ui/switch';
import { cn } from '@shared/lib/utils';
import { isCoreSkill } from '@shared/skills/constants';
import { CheckCircle2 } from 'lucide-react';
import React from 'react';

import { i18nService } from '../../services/i18n';
import { resolveLocalizedText, skillService } from '../../services/skill';
import { getSkillInitial, resolveSkillIconUrl } from '../../services/skillIcon';
import type { MarketplaceSkill, Skill } from '../../types/skill';
import { getSkillCategory, SkillCategoryTranslationKey } from './constants';

interface InstalledSkillIndexRowsProps {
  installedSkills: Skill[];
  filteredSkills: Skill[];
  selectedId: string | null;
  readOnly?: boolean;
  isBatchMode: boolean;
  selectedVisibleIds: ReadonlySet<string>;
  onSelect: (skill: Skill) => void;
  onToggleSkill: (skillId: string) => void;
  onToggleSelection: (skillId: string) => void;
  onClearFilters: () => void;
  resolveName: (id: string, fallback: string) => string;
  registerRowRef: (id: string, node: HTMLDivElement | null) => void;
}

export const InstalledSkillIndexRows: React.FC<InstalledSkillIndexRowsProps> = ({
  installedSkills,
  filteredSkills,
  selectedId,
  readOnly,
  isBatchMode,
  selectedVisibleIds,
  onSelect,
  onToggleSkill,
  onToggleSelection,
  onClearFilters,
  resolveName,
  registerRowRef,
}) => {
  if (filteredSkills.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
        <p className="text-sm text-muted-foreground">
          {installedSkills.length === 0
            ? i18nService.t('skillInstalledEmpty')
            : i18nService.t('skillInstalledNoMatchDescription')}
        </p>
        {installedSkills.length > 0 && (
          <Button type="button" size="sm" variant="outline" onClick={onClearFilters}>
            {i18nService.t('skillFilterClear')}
          </Button>
        )}
      </div>
    );
  }

  return (
    <>
      {filteredSkills.map(skill => {
        const name = skill.displayName || resolveName(skill.id, skill.name);
        const cat = getSkillCategory(skill.id);
        const catLabel = i18nService.t(SkillCategoryTranslationKey[cat]);
        const subtitle = skill.displayAuthor
          ? `${catLabel} · ${skill.displayAuthor}`
          : skill.displayDescription ||
            skillService.getLocalizedSkillDescription(skill.id, skill.name, skill.description);
        const isSelected = selectedId === skill.id;
        const coreLocked = isCoreSkill(skill.id);

        return (
          <div
            key={skill.id}
            ref={node => registerRowRef(skill.id, node)}
            role="option"
            aria-selected={isSelected}
            className={cn(
              'flex h-11 shrink-0 items-center gap-2.5 rounded-lg px-2.5 transition-colors',
              isSelected ? 'bg-sidebar-accent' : 'hover:bg-accent',
            )}
          >
            {isBatchMode && (
              <Checkbox
                checked={selectedVisibleIds.has(skill.id)}
                aria-label={name}
                onCheckedChange={() => onToggleSelection(skill.id)}
              />
            )}
            <button
              type="button"
              onClick={() => onSelect(skill)}
              className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Avatar className="size-7 shrink-0 rounded-md bg-accent text-foreground">
                {skill.iconUrl && (
                  <AvatarImage
                    src={resolveSkillIconUrl(skill.iconUrl)}
                    alt=""
                    className="object-contain p-0.5"
                  />
                )}
                <AvatarFallback className="rounded-md bg-accent text-xs font-medium text-foreground">
                  {getSkillInitial(name)}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium leading-snug text-foreground">
                  {name}
                </div>
                <div className="truncate text-xs text-muted-foreground">{subtitle}</div>
              </div>
            </button>
            <Switch
              checked={skill.enabled}
              disabled={readOnly || coreLocked}
              title={coreLocked ? i18nService.t('skillCoreAlwaysOn') : undefined}
              aria-label={
                skill.enabled
                  ? i18nService.t('skillBatchDisable')
                  : i18nService.t('skillBatchEnable')
              }
              onCheckedChange={() => onToggleSkill(skill.id)}
            />
          </div>
        );
      })}
    </>
  );
};

interface MarketplaceSkillIndexRowsProps {
  skills: MarketplaceSkill[];
  selectedId: string | null;
  searchQuery: string;
  installedSkillIds: ReadonlySet<string>;
  installedSkillNames: ReadonlySet<string>;
  installingSkillId: string | null;
  installProgress: number;
  isLoading: boolean;
  isLoadingMore: boolean;
  isSearching: boolean;
  onSelect: (skill: MarketplaceSkill) => void;
  onClearSearch: () => void;
  registerRowRef: (id: string, node: HTMLDivElement | null) => void;
}

export const MarketplaceSkillIndexRows: React.FC<MarketplaceSkillIndexRowsProps> = ({
  skills,
  selectedId,
  searchQuery,
  installedSkillIds,
  installedSkillNames,
  installingSkillId,
  installProgress,
  isLoading,
  isLoadingMore,
  isSearching,
  onSelect,
  onClearSearch,
  registerRowRef,
}) => {
  if (isLoading) {
    return (
      <div className="px-4 py-8 text-center text-sm text-muted-foreground">
        {i18nService.t('loading')}
      </div>
    );
  }

  if (skills.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
        <p className="text-sm text-muted-foreground">
          {searchQuery.trim()
            ? isSearching
              ? i18nService.t('loading')
              : i18nService.t('skillMarketplaceSearchEmptyDescription')
            : i18nService.t('skillMarketplaceEmpty')}
        </p>
        {searchQuery.trim() && !isSearching && (
          <Button type="button" size="sm" variant="outline" onClick={onClearSearch}>
            {i18nService.t('skillFilterClear')}
          </Button>
        )}
      </div>
    );
  }

  return (
    <>
      {skills.map(skill => {
        const normalizedName = skill.name
          .trim()
          .toLowerCase()
          .replace(/[\s_-]+/g, '-');
        const isInstalled =
          installedSkillIds.has(skill.id) || installedSkillNames.has(normalizedName);
        const isInstalling = installingSkillId === skill.id;
        const isSelected = selectedId === skill.id;
        const subtitle =
          [skill.source?.author, skill.source?.from].filter(Boolean).join(' · ') ||
          resolveLocalizedText(skill.description);

        return (
          <div
            key={skill.id}
            ref={node => registerRowRef(skill.id, node)}
            role="option"
            aria-selected={isSelected}
            className={cn(
              'flex h-11 shrink-0 items-center gap-2.5 rounded-lg px-2.5 transition-colors',
              isSelected ? 'bg-sidebar-accent' : 'hover:bg-accent',
            )}
          >
            <button
              type="button"
              onClick={() => onSelect(skill)}
              className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Avatar className="size-7 shrink-0 rounded-md bg-accent text-foreground">
                {skill.iconUrl && (
                  <AvatarImage
                    src={resolveSkillIconUrl(skill.iconUrl)}
                    alt=""
                    className="object-contain p-0.5"
                  />
                )}
                <AvatarFallback className="rounded-md bg-accent text-xs font-medium text-foreground">
                  {getSkillInitial(skill.name)}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium leading-snug text-foreground">
                  {skill.name}
                </div>
                <div className="truncate text-xs text-muted-foreground">{subtitle}</div>
              </div>
            </button>
            {isInstalling ? (
              <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                {installProgress}%
              </span>
            ) : isInstalled ? (
              <Badge variant="secondary" className="shrink-0 gap-1">
                <CheckCircle2 className="size-3 text-success" strokeWidth={1.75} />
                <span>{i18nService.t('skillAlreadyInstalled')}</span>
              </Badge>
            ) : skill.version ? (
              <Badge variant="secondary" className="shrink-0 font-mono">
                v{skill.version}
              </Badge>
            ) : null}
          </div>
        );
      })}
      {isLoadingMore && (
        <div className="py-3 text-center text-xs text-muted-foreground">
          {i18nService.t('loading')}
        </div>
      )}
    </>
  );
};
