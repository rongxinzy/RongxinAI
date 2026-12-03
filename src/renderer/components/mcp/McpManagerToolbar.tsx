import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import { FluidTabs } from '@shared/components/ui/fluid-tabs';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from '@shared/components/ui/input-group';
import { Cable, Cloud, FileUp, Search, Terminal } from 'lucide-react';

import { i18nService } from '../../services/i18n';
import { McpTab, type McpTab as McpTabType } from './constants';

interface McpManagerToolbarProps {
  activeTab: McpTabType;
  installedCount: number;
  marketplaceCount: number;
  customCount: number;
  searchQuery: string;
  showTabs: boolean;
  onTabChange: (tab: McpTabType) => void;
  onSearchQueryChange: (searchQuery: string) => void;
  onConfigureLocal?: () => void;
  onConfigureCloud?: () => void;
  onImportConfig?: () => void;
}

const MCP_TAB_ITEMS = [
  { value: McpTab.Installed, labelKey: 'mcpInstalled' },
  { value: McpTab.Marketplace, labelKey: 'mcpMarketplace' },
  { value: McpTab.Custom, labelKey: 'mcpCustom' },
] as const;

function getTabCount(
  tab: McpTabType,
  installedCount: number,
  marketplaceCount: number,
  customCount: number,
) {
  switch (tab) {
    case McpTab.Installed:
      return installedCount;
    case McpTab.Marketplace:
      return marketplaceCount;
    case McpTab.Custom:
      return customCount;
  }
}

export function McpManagerToolbar({
  activeTab,
  installedCount,
  marketplaceCount,
  customCount,
  searchQuery,
  showTabs,
  onTabChange,
  onSearchQueryChange,
  onConfigureLocal,
  onConfigureCloud,
  onImportConfig,
}: McpManagerToolbarProps) {
  return (
    <header className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-accent">
          <Cable className="size-4 text-foreground" strokeWidth={1.75} aria-hidden="true" />
        </div>
        <p className="min-w-0 text-sm text-muted-foreground">
          {i18nService.t('connectorsDescription')}
        </p>
      </div>

      <div className="flex flex-col justify-between gap-2.5 xl:flex-row xl:items-center">
        <InputGroup className="max-w-md flex-1">
          <InputGroupAddon>
            <InputGroupText>
              <Search className="size-4" strokeWidth={1.75} />
            </InputGroupText>
          </InputGroupAddon>
          <InputGroupInput
            value={searchQuery}
            onChange={event => onSearchQueryChange(event.target.value)}
            placeholder={i18nService.t('searchMcpServers')}
            aria-label={i18nService.t('searchMcpServers')}
          />
        </InputGroup>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {onConfigureLocal && (
            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={onConfigureLocal}
              className="gap-1.5"
            >
              <Terminal className="size-4" strokeWidth={1.75} />
              {i18nService.t('configureLocalMcp')}
            </Button>
          )}

          {onConfigureCloud && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onConfigureCloud}
              className="gap-1.5"
            >
              <Cloud className="size-4" strokeWidth={1.75} />
              {i18nService.t('configureCloudMcp')}
            </Button>
          )}

          {onImportConfig && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onImportConfig}
              className="gap-1.5"
            >
              <FileUp className="size-4" strokeWidth={1.75} />
              {i18nService.t('importMcpConfigJson')}
            </Button>
          )}
        </div>
      </div>

      {showTabs ? (
        <div className="flex items-center">
          <FluidTabs
            aria-label={i18nService.t('connectors')}
            value={activeTab}
            onValueChange={onTabChange}
            items={MCP_TAB_ITEMS.map(tab => {
              const count = getTabCount(tab.value, installedCount, marketplaceCount, customCount);
              return {
                value: tab.value,
                label: (
                  <span className="inline-flex items-center gap-1.5">
                    <span>{i18nService.t(tab.labelKey)}</span>
                    {count > 0 ? (
                      <Badge variant="secondary" className="tabular-nums">
                        {count}
                      </Badge>
                    ) : null}
                  </span>
                ),
              };
            })}
          />
        </div>
      ) : null}
    </header>
  );
}
