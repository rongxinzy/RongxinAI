import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@shared/components/ui/dropdown-menu';
import { FluidTabs } from '@shared/components/ui/fluid-tabs';
import {
  ExternalLink,
  FolderOpen,
  Link,
  ListChecks,
  MessageSquare,
  Plus,
  Upload,
} from 'lucide-react';

import { i18nService } from '../../services/i18n';
import { SkillTab } from './constants';

interface SkillsPageToolbarProps {
  activeTab: SkillTab;
  installedCount: number;
  readOnly?: boolean;
  isBatchMode: boolean;
  isAddMenuOpen: boolean;
  isDownloading: boolean;
  onTabChange: (tab: SkillTab) => void;
  onToggleBatchMode: () => void;
  onAddMenuOpenChange: (open: boolean) => void;
  onUploadZip: () => void;
  onUploadFolder: () => void;
  onOpenRemoteImport: () => void;
  onCreateByChat: () => void;
  onOpenMarketplace: () => void;
  onCreateCustomSkill?: () => void;
}

export function SkillsPageToolbar({
  activeTab,
  installedCount,
  readOnly,
  isBatchMode,
  isAddMenuOpen,
  isDownloading,
  onTabChange,
  onToggleBatchMode,
  onAddMenuOpenChange,
  onUploadZip,
  onUploadFolder,
  onOpenRemoteImport,
  onCreateByChat,
  onOpenMarketplace,
  onCreateCustomSkill,
}: SkillsPageToolbarProps) {
  return (
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
      <FluidTabs
        aria-label={i18nService.t('skills')}
        value={activeTab}
        onValueChange={onTabChange}
        items={[
          {
            value: SkillTab.Installed,
            label: (
              <span className="inline-flex items-center gap-1.5">
                <span>{i18nService.t('skillInstalled')}</span>
                {installedCount > 0 ? (
                  <Badge variant="secondary" className="tabular-nums">
                    {installedCount}
                  </Badge>
                ) : null}
              </span>
            ),
          },
          { value: SkillTab.Marketplace, label: i18nService.t('skillMarketplace') },
        ]}
      />

      <div className="flex flex-wrap items-center gap-1.5">
        {activeTab === SkillTab.Installed && !readOnly && (
          <Button
            type="button"
            variant={isBatchMode ? 'secondary' : 'ghost'}
            size="sm"
            className="gap-1.5"
            onClick={onToggleBatchMode}
          >
            <ListChecks className="size-4" strokeWidth={1.75} />
            {i18nService.t('skillBatchManage')}
          </Button>
        )}

        {activeTab === SkillTab.Marketplace && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="gap-1.5"
            onClick={onOpenMarketplace}
          >
            <ExternalLink className="size-4" strokeWidth={1.75} />
            {i18nService.t('skillMarketplaceOpenExternal')}
          </Button>
        )}

        {!readOnly && (
          <DropdownMenu open={isAddMenuOpen} onOpenChange={onAddMenuOpenChange}>
            <DropdownMenuTrigger
              render={<Button type="button" variant="outline" size="default" />}
            >
              <Plus className="size-4" strokeWidth={1.75} />
              {i18nService.t('addSkill')}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-64">
              <DropdownMenuGroup>
                <DropdownMenuLabel>{i18nService.t('addSkillSecurityTip')}</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {onCreateCustomSkill && (
                  <DropdownMenuItem onClick={onCreateCustomSkill}>
                    <Plus className="size-4" strokeWidth={1.75} />
                    {i18nService.t('createCustomSkill')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={onCreateByChat} disabled={isDownloading}>
                  <MessageSquare className="size-4" strokeWidth={1.75} />
                  {i18nService.t('createSkillByChat')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={onUploadZip} disabled={isDownloading}>
                  <Upload className="size-4" strokeWidth={1.75} />
                  {i18nService.t('uploadSkillZip')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onUploadFolder} disabled={isDownloading}>
                  <FolderOpen className="size-4" strokeWidth={1.75} />
                  {i18nService.t('uploadSkillFolder')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onOpenRemoteImport} disabled={isDownloading}>
                  <Link className="size-4" strokeWidth={1.75} />
                  {i18nService.t('remoteImport')}
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </header>
  );
}
