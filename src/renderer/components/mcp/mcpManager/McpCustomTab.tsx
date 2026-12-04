/**
 * Custom (user-created) servers tab of the MCP manager — full-width Patchbay bus rows.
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
import { Switch } from '@shared/components/ui/switch';
import { cn } from '@shared/lib/utils';
import { Cable, ChevronDown, Download, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { useState } from 'react';

import { i18nService } from '../../../services/i18n';
import type { McpServerConfig } from '../../../types/mcp';
import { ListPagination } from '../../common/ListPagination';
import { McpBusDetailBay } from './McpBusDetailBay';
import { TRANSPORT_BADGE_CLASS_NAME, formatTransportLabel, getTransportSummary } from './shared';

interface McpCustomTabProps {
  filteredCustom: McpServerConfig[];
  paginatedCustom: McpServerConfig[];
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  onOpenCreateForm: () => void;
  onOpenEditForm: (server: McpServerConfig) => void;
  onRequestDelete: (server: McpServerConfig) => void;
  onToggleEnabled: (serverId: string) => void;
  onImportConfig: () => void;
  onExportConfig: () => void;
}

export function McpCustomTab({
  filteredCustom,
  paginatedCustom,
  currentPage,
  totalPages,
  onPageChange,
  onOpenCreateForm,
  onOpenEditForm,
  onRequestDelete,
  onToggleEnabled,
  onImportConfig,
  onExportConfig,
}: McpCustomTabProps) {
  const [expandedServerId, setExpandedServerId] = useState<string | null>(null);

  const handleToggleExpand = (serverId: string) => {
    setExpandedServerId(prev => (prev === serverId ? null : serverId));
  };

  return (
    <div>
      {filteredCustom.length === 0 ? (
        <Empty className="min-h-60">
          <EmptyMedia variant="icon">
            <Cable className="size-4" strokeWidth={1.75} />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{i18nService.t('mcpCustom')}</EmptyTitle>
            <EmptyDescription>{i18nService.t('mcpCustomDescription')}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button type="button" size="default" onClick={onOpenCreateForm}>
                <Plus className="size-4" strokeWidth={1.75} />
                {i18nService.t('addMcpServer')}
              </Button>
              <Button type="button" variant="outline" size="default" onClick={onImportConfig}>
                <Upload className="size-4" strokeWidth={1.75} />
                {i18nService.t('mcpImportConfig')}
              </Button>
            </div>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onImportConfig}>
              <Upload className="size-4" strokeWidth={1.75} />
              {i18nService.t('mcpImportConfig')}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={onExportConfig}>
              <Download className="size-4" strokeWidth={1.75} />
              {i18nService.t('mcpExportConfig')}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={onOpenCreateForm}>
              <Plus className="size-4" strokeWidth={1.75} />
              {i18nService.t('addMcpServer')}
            </Button>
          </div>

          <div className="overflow-hidden rounded-xl border border-border bg-background divide-y divide-border">
            {paginatedCustom.map(server => {
              const endpointSummary = getTransportSummary(server);
              const description = server.description || endpointSummary;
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
                      <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-accent text-foreground">
                        <Cable className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-foreground">
                          {server.name}
                        </span>
                        <span
                          title={description}
                          className="block truncate text-xs text-muted-foreground"
                        >
                          {description}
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

                    <div className="flex shrink-0 items-center gap-1.5">
                      <Switch
                        checked={server.enabled}
                        onCheckedChange={() => onToggleEnabled(server.id)}
                        aria-label={server.name}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => onOpenEditForm(server)}
                        title={i18nService.t('editMcpServer')}
                        aria-label={i18nService.t('editMcpServer')}
                      >
                        <Pencil className="size-4" strokeWidth={1.75} />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => onRequestDelete(server)}
                        title={i18nService.t('deleteMcpServer')}
                        aria-label={i18nService.t('deleteMcpServer')}
                      >
                        <Trash2 className="size-4" strokeWidth={1.75} />
                      </Button>
                    </div>
                  </div>

                  {isExpanded ? (
                    <McpBusDetailBay
                      server={server}
                      onEdit={onOpenEditForm}
                      onDelete={onRequestDelete}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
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
