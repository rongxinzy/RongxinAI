/**
 * Marketplace tab of the MCP manager — full-width directory rows.
 */
import { Button } from '@shared/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@shared/components/ui/empty';
import { Cable, LoaderCircle, X } from 'lucide-react';

import { i18nService } from '../../../services/i18n';
import type { McpRegistryEntry } from '../../../types/mcp';
import { ListPagination } from '../../common/ListPagination';
import McpIcon from './McpIcon';
import {
  MCP_ICON_BY_ID,
  TRANSPORT_BADGE_CLASS_NAME,
  formatTransportLabel,
  getRegistryIconImageClassName,
  getStdioCommandSummary,
} from './shared';

interface McpMarketplaceTabProps {
  filteredMarketplace: McpRegistryEntry[];
  paginatedMarketplace: McpRegistryEntry[];
  installedRegistryIds: ReadonlySet<string>;
  installingRegistryId: string | null;
  pendingOfficialAuthorizationRegistryId: string | null;
  officialIcons: Record<string, string>;
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  getRegistryEntryDescription: (entry: McpRegistryEntry) => string;
  onInstallFromRegistry: (entry: McpRegistryEntry) => void;
  onCancelOfficialAuthorization: () => void;
  onConfigureLocal: () => void;
}

export function McpMarketplaceTab({
  filteredMarketplace,
  paginatedMarketplace,
  installedRegistryIds,
  installingRegistryId,
  pendingOfficialAuthorizationRegistryId,
  officialIcons,
  currentPage,
  totalPages,
  onPageChange,
  getRegistryEntryDescription,
  onInstallFromRegistry,
  onCancelOfficialAuthorization,
  onConfigureLocal,
}: McpMarketplaceTabProps) {
  return (
    <div>
      {filteredMarketplace.length === 0 ? (
        <Empty className="min-h-60">
          <EmptyMedia variant="icon">
            <Cable className="size-4" strokeWidth={1.75} />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{i18nService.t('noMcpServersAvailable')}</EmptyTitle>
            <EmptyDescription>{i18nService.t('mcpMarketplaceEmptyDescription')}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button type="button" variant="outline" onClick={onConfigureLocal}>
              {i18nService.t('configureLocalMcp')}
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-background divide-y divide-border">
          {paginatedMarketplace.map(entry => {
            const description = getRegistryEntryDescription(entry);
            const endpointSummary =
              entry.transportType === 'stdio'
                ? getStdioCommandSummary(entry.command, entry.defaultArgs)
                : entry.url || '';
            const isPendingAuth = pendingOfficialAuthorizationRegistryId === entry.id;
            const isInstalling = installingRegistryId === entry.id;
            const isInstalled = installedRegistryIds.has(entry.id);

            return (
              <div
                key={entry.id}
                className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-accent"
              >
                <McpIcon
                  size="sm"
                  iconSrc={officialIcons[entry.id] || MCP_ICON_BY_ID[entry.id]}
                  fallbackLabel={entry.name}
                  category={entry.category}
                  imageClassName={getRegistryIconImageClassName(entry.id)}
                />

                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground">
                      {entry.name}
                    </span>
                    {entry.requiredEnvKeys && entry.requiredEnvKeys.length > 0 ? (
                      <span className="shrink-0 text-xs text-warning tabular-nums">
                        {entry.requiredEnvKeys.length} key
                        {entry.requiredEnvKeys.length > 1 ? 's' : ''}
                      </span>
                    ) : null}
                  </div>
                  <span
                    title={description}
                    className="block truncate text-xs text-muted-foreground"
                  >
                    {description}
                  </span>
                </div>

                <div className="hidden min-w-0 flex-1 items-center gap-2 md:flex">
                  <span className={TRANSPORT_BADGE_CLASS_NAME}>
                    {formatTransportLabel(entry.transportType)}
                  </span>
                  <span
                    title={endpointSummary}
                    className="min-w-0 truncate font-mono text-xs text-muted-foreground tabular-nums"
                  >
                    {endpointSummary || '—'}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {isPendingAuth ? (
                    <div className="flex items-center gap-1">
                      <div
                        className="flex size-7 items-center justify-center"
                        aria-label={i18nService.t('mcpWaitingForAuthorization')}
                      >
                        <LoaderCircle
                          className="size-4 animate-spin text-muted-foreground"
                          strokeWidth={1.75}
                        />
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={i18nService.t('cancel')}
                        title={i18nService.t('cancel')}
                        onClick={onCancelOfficialAuthorization}
                      >
                        <X className="size-4" strokeWidth={1.75} />
                      </Button>
                    </div>
                  ) : isInstalling ? (
                    <div
                      className="flex size-7 items-center justify-center"
                      aria-label={i18nService.t('mcpInstall')}
                    >
                      <LoaderCircle
                        className="size-4 animate-spin text-muted-foreground"
                        strokeWidth={1.75}
                      />
                    </div>
                  ) : isInstalled ? (
                    <span className="inline-flex h-7 items-center rounded-md border border-border bg-surface px-2.5 text-xs text-muted-foreground">
                      {i18nService.t('mcpInstalled')}
                    </span>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onInstallFromRegistry(entry)}
                    >
                      {i18nService.t('mcpInstall')}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <ListPagination
        page={currentPage}
        totalPages={totalPages}
        className="py-4"
        onPageChange={onPageChange}
      />
    </div>
  );
}
