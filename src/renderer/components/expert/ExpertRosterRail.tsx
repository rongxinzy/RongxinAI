import { Button } from '@shared/components/ui/button';
import { FluidTabs } from '@shared/components/ui/fluid-tabs';
import { Input } from '@shared/components/ui/input';
import { Spinner } from '@shared/components/ui/spinner';
import { cn } from '@shared/lib/utils';
import { AlertCircle, FolderUp, Plus, Search, Users } from 'lucide-react';
import React, { useCallback, useRef } from 'react';

import { i18nService } from '../../services/i18n';
import { ExpertAvatar } from './expertAvatars';
import type { ExpertRosterItem, ExpertTabFilter } from './types';

interface ExpertRosterRailProps {
  items: ExpertRosterItem[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  activeFilter: ExpertTabFilter;
  onFilterChange: (filter: ExpertTabFilter) => void;
  customCount: number;
  presetCount: number;
  isLoadingPresets: boolean;
  loadError: string;
  onRetryPresets: () => void;
  onCreate: () => void;
  onImportPackage: () => void;
}

export const ExpertRosterRail: React.FC<ExpertRosterRailProps> = ({
  items,
  selectedKey,
  onSelect,
  searchQuery,
  onSearchChange,
  activeFilter,
  onFilterChange,
  customCount,
  presetCount,
  isLoadingPresets,
  loadError,
  onRetryPresets,
  onCreate,
  onImportPackage,
}) => {
  const rowRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const filterTabs = [
    { value: 'all', label: i18nService.t('expertFilterAll') },
    {
      value: 'custom',
      label: `${i18nService.t('expertFilterCustom')} (${customCount})`,
    },
    {
      value: 'preset',
      label: `${i18nService.t('expertFilterPreset')} (${presetCount})`,
    },
  ];

  const selectByIndex = useCallback(
    (nextIndex: number) => {
      if (items.length === 0) return;
      const clamped = Math.max(0, Math.min(items.length - 1, nextIndex));
      const nextItem = items[clamped];
      if (!nextItem) return;
      onSelect(nextItem.key);
      rowRefs.current.get(nextItem.key)?.scrollIntoView({ block: 'nearest' });
    },
    [items, onSelect],
  );

  const handleListboxKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (items.length === 0) return;
      const currentIndex = items.findIndex(item => item.key === selectedKey);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        selectByIndex(currentIndex < 0 ? 0 : currentIndex + 1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        selectByIndex(currentIndex <= 0 ? 0 : currentIndex - 1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        selectByIndex(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        selectByIndex(items.length - 1);
      }
    },
    [items, selectedKey, selectByIndex],
  );

  const renderCapabilityLabel = (item: ExpertRosterItem): string => {
    const totalCaps = item.skillCount + item.mcpCount;
    if (totalCaps > 0) {
      return i18nService.t('expertCapabilityCount').replace('{count}', String(totalCaps));
    }
    if (item.kind === 'preset') {
      if (item.installedAgent) {
        return i18nService.t('expertInstalled');
      }
      if (item.preset.workflow.length > 0) {
        return i18nService
          .t('expertWorkflowStepCount')
          .replace('{count}', String(item.preset.workflow.length));
      }
    }
    return i18nService.t('expertCapabilityCount').replace('{count}', '0');
  };

  return (
    <section
      aria-label={i18nService.t('expert')}
      className="flex min-h-0 flex-col border-b border-border md:border-r md:border-b-0"
    >
      {/* Controls Header */}
      <div className="flex flex-col gap-2.5 border-b border-border p-3">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              strokeWidth={1.75}
            />
            <Input
              type="search"
              value={searchQuery}
              onChange={event => onSearchChange(event.target.value)}
              placeholder={i18nService.t('expertSearchPlaceholder')}
              aria-label={i18nService.t('expertSearchPlaceholder')}
              className="h-8 pl-8 text-sm"
            />
          </div>

          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            onClick={onImportPackage}
            title={i18nService.t('importExpertPackage')}
            aria-label={i18nService.t('importExpertPackage')}
          >
            <FolderUp className="size-4" strokeWidth={1.75} />
          </Button>

          <Button type="button" variant="outline" size="sm" onClick={onCreate} className="gap-1.5">
            <Plus className="size-4" strokeWidth={1.75} />
            {i18nService.t('createExpert')}
          </Button>
        </div>

        <FluidTabs
          aria-label={i18nService.t('expert')}
          value={activeFilter}
          onValueChange={val => onFilterChange(val as ExpertTabFilter)}
          items={filterTabs}
          className="w-full"
        />
      </div>

      {/* Scrollable Compact Roster */}
      <div
        role="listbox"
        tabIndex={0}
        aria-label={i18nService.t('expert')}
        aria-activedescendant={selectedKey ? `expert-option-${selectedKey}` : undefined}
        onKeyDown={handleListboxKeyDown}
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {items.length === 0 && isLoadingPresets && activeFilter !== 'custom' ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-center">
            <Spinner className="size-5 text-muted-foreground" />
            <p className="text-xs text-muted-foreground">{i18nService.t('loading')}</p>
          </div>
        ) : items.length === 0 && loadError && activeFilter === 'preset' ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-12 text-center">
            <AlertCircle className="size-5 text-destructive" strokeWidth={1.75} />
            <p className="text-xs text-muted-foreground">{loadError}</p>
            <Button type="button" size="sm" variant="outline" onClick={onRetryPresets}>
              {i18nService.t('expertPresetsRetry')}
            </Button>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-4 py-12 text-center">
            <Users className="size-5 text-muted-foreground" strokeWidth={1.75} />
            <p className="text-sm text-muted-foreground">
              {activeFilter === 'custom' && !searchQuery.trim()
                ? i18nService.t('expertCustomEmptyTitle')
                : activeFilter === 'preset' && !searchQuery.trim()
                  ? i18nService.t('expertPresetsEmpty')
                  : i18nService.t('expertEmpty')}
            </p>
            {activeFilter === 'custom' && !searchQuery.trim() && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onCreate}
                className="mt-1 gap-1.5"
              >
                <Plus className="size-4" strokeWidth={1.75} />
                {i18nService.t('createExpert')}
              </Button>
            )}
          </div>
        ) : (
          items.map(item => {
            const isSelected = item.key === selectedKey;
            const avatarName = item.kind === 'custom' ? item.agent.name : item.preset.name;
            const avatarIcon = item.kind === 'custom' ? item.agent.icon : undefined;

            return (
              <button
                key={item.key}
                id={`expert-option-${item.key}`}
                ref={node => {
                  if (node) {
                    rowRefs.current.set(item.key, node);
                  } else {
                    rowRefs.current.delete(item.key);
                  }
                }}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => onSelect(item.key)}
                className={cn(
                  'flex h-12 w-full shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors duration-120',
                  isSelected
                    ? 'bg-sidebar-accent text-foreground'
                    : 'text-foreground hover:bg-accent',
                )}
              >
                <ExpertAvatar
                  name={avatarName}
                  label={item.name}
                  icon={avatarIcon}
                  className="size-8 shrink-0"
                />

                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium text-foreground">{item.name}</span>
                  <span className="truncate text-xs text-muted-foreground">{item.specialty}</span>
                </span>

                <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                  {renderCapabilityLabel(item)}
                </span>
              </button>
            );
          })
        )}
      </div>
    </section>
  );
};
