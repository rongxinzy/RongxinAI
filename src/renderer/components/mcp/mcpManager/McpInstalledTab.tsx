/**
 * Installed-servers tab of the MCP manager — Patchbay Matrix layout.
 * Full-width hairline bus rows with inline Switch, quick actions, and
 * expandable detail/config bay.
 */
import { Button } from '@shared/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@shared/components/ui/dropdown-menu';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@shared/components/ui/empty';
import { Switch } from '@shared/components/ui/switch';
import { cn } from '@shared/lib/utils';
import { Cable, ChevronDown, LoaderCircle, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { i18nService } from '../../../services/i18n';
import type { McpRegistryEntry, McpServerConfig } from '../../../types/mcp';
import { ListPagination } from '../../common/ListPagination';
import { McpBusDetailBay } from './McpBusDetailBay';
import McpIcon from './McpIcon';
import {
  TRANSPORT_BADGE_CLASS_NAME,
  formatTransportLabel,
  getRegistryIconImageClassName,
  getTransportSummary,
} from './shared';

interface McpInstalledTabProps {
  filteredInstalled: McpServerConfig[];
  paginatedInstalled: McpServerConfig[];
  deletingServerId: string | null;
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  getIconForServer: (server: McpServerConfig) => string | undefined;
  getInstalledDescription: (server: McpServerConfig) => string;
  getRegistryEntryForServer: (server: McpServerConfig) => McpRegistryEntry | undefined;
  onUseMcp: (server: McpServerConfig) => void;
  onToggleEnabled: (serverId: string) => void;
  onOpenEditForm: (server: McpServerConfig) => void;
  onRequestDelete: (server: McpServerConfig) => void;
  onOpenMarketplace: () => void;
}

export function McpInstalledTab({
  filteredInstalled,
  paginatedInstalled,
  deletingServerId,
  currentPage,
  totalPages,
  onPageChange,
  getIconForServer,
  getInstalledDescription,
  getRegistryEntryForServer,
  onUseMcp,
  onToggleEnabled,
  onOpenEditForm,
  onRequestDelete,
  onOpenMarketplace,
}: McpInstalledTabProps) {
  const [expandedServerId, setExpandedServerId] = useState<string | null>(null);

  const handleToggleExpand = (serverId: string) => {
    setExpandedServerId(prev => (prev === serverId ? null : serverId));
  };

  return (
    <div>
      {filteredInstalled.length === 0 ? (
        <Empty className="min-h-60">
          <EmptyMedia variant="icon">
            <Cable className="size-4" strokeWidth={1.75} />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{i18nService.t('mcpNoInstalledServers')}</EmptyTitle>
            <EmptyDescription>{i18nService.t('mcpNoInstalledDescription')}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button type="button" variant="outline" onClick={onOpenMarketplace}>
              {i18nService.t('mcpMarketplace')}
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-background divide-y divide-border">
          {paginatedInstalled.map(server => {
            const registryEntry = getRegistryEntryForServer(server);
            const installedDescription = getInstalledDescription(server);
            const endpointSummary = getTransportSummary(server);
            const isDeletingServer = deletingServerId === server.id;
            const isExpanded = expandedServerId === server.id;

            return (
              <div key={server.id} data-expanded={isExpanded ? 'true' : 'false'}>
                <div className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-accent">
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() => handleToggleExpand(server.id)}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span
                      className={cn(
                        'size-1.5 shrink-0 rounded-full',
                        server.enabled ? 'bg-success' : 'bg-border',
                      )}
                      aria-hidden="true"
                    />
                    <McpIcon
                      size="sm"
                      iconSrc={getIconForServer(server)}
                      fallbackLabel={server.name}
                      category={registryEntry?.category}
                      imageClassName={getRegistryIconImageClassName(registryEntry?.id)}
                    />
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">
                        {server.name}
                      </span>
                      <span
                        title={installedDescription}
                        className="block truncate text-xs text-muted-foreground"
                      >
                        {installedDescription}
                      </span>
                    </div>
                    <div className="hidden min-w-0 flex-1 items-center gap-2 md:flex">
                      <span className={TRANSPORT_BADGE_CLASS_NAME}>
                        {formatTransportLabel(server.transportType)}
                      </span>
                      <span
                        title={endpointSummary}
                        className="min-w-0 truncate font-mono text-xs text-muted-foreground tabular-nums"
                      >
                        {endpointSummary || '—'}
                      </span>
                    </div>
                    <ChevronDown
                      className={cn(
                        'size-4 shrink-0 text-muted-foreground transition-transform',
                        isExpanded && 'rotate-180',
                      )}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  </button>

                  <div className="flex shrink-0 items-center gap-2">
                    <Switch
                      checked={server.enabled}
                      onCheckedChange={() => onToggleEnabled(server.id)}
                      aria-label={server.name}
                    />
                    {isDeletingServer ? (
                      <div
                        className="flex size-8 shrink-0 items-center justify-center"
                        aria-label={i18nService.t('mcpUninstall')}
                      >
                        <LoaderCircle
                          className="size-4 animate-spin text-muted-foreground"
                          strokeWidth={1.75}
                        />
                      </div>
                    ) : (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => onUseMcp(server)}
                        >
                          {i18nService.t('mcpUse')}
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label={i18nService.t('mcpMoreActions')}
                              />
                            }
                          >
                            <MoreHorizontal className="size-4" strokeWidth={1.75} />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={() => onOpenEditForm(server)}>
                              <Pencil className="size-4" strokeWidth={1.75} />
                              {i18nService.t('editMcpServer')}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              variant="destructive"
                              onClick={() => onRequestDelete(server)}
                            >
                              <Trash2 className="size-4" strokeWidth={1.75} />
                              {i18nService.t('mcpUninstall')}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </>
                    )}
                  </div>
                </div>

                {isExpanded ? (
                  <McpBusDetailBay
                    server={server}
                    registryEntry={registryEntry}
                    onEdit={onOpenEditForm}
                    onDelete={onRequestDelete}
                    onUse={onUseMcp}
                  />
                ) : null}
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
