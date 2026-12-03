/**
 * Inline detail and quick-action drawer expanded beneath a Patchbay Matrix bus row.
 */
import { Button } from '@shared/components/ui/button';
import { Pencil, Play, Trash2 } from 'lucide-react';

import { i18nService } from '../../../services/i18n';
import type { McpRegistryEntry, McpServerConfig } from '../../../types/mcp';
import { formatTransportLabel } from './shared';

interface McpBusDetailBayProps {
  server: McpServerConfig;
  registryEntry?: McpRegistryEntry;
  onEdit: (server: McpServerConfig) => void;
  onDelete: (server: McpServerConfig) => void;
  onUse?: (server: McpServerConfig) => void;
}

export function McpBusDetailBay({
  server,
  registryEntry,
  onEdit,
  onDelete,
  onUse,
}: McpBusDetailBayProps) {
  const envEntries = server.env ? Object.entries(server.env) : [];
  const headerEntries = server.headers ? Object.entries(server.headers) : [];
  const requiredEnvKeys = registryEntry?.requiredEnvKeys ?? [];

  return (
    <div className="border-t border-border bg-surface px-4 py-3.5 sm:pl-12">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Left column: Transport & Endpoint */}
        <div className="flex min-w-0 flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-muted-foreground">
              {i18nService.t('mcpTransportType')}
            </span>
            <span className="font-mono text-foreground">
              {formatTransportLabel(server.transportType)}
            </span>
          </div>

          {server.transportType === 'stdio' ? (
            <>
              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium text-muted-foreground">
                  {i18nService.t('mcpCommand')}
                </span>
                <code className="block truncate rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground">
                  {server.command || '—'}
                </code>
              </div>

              {server.args && server.args.length > 0 ? (
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-muted-foreground">
                    {i18nService.t('mcpArgs')}
                  </span>
                  <code className="block break-all rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-muted-foreground">
                    {server.args.join(' ')}
                  </code>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium text-muted-foreground">
                  {i18nService.t('mcpUrl')}
                </span>
                <code className="block break-all rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground">
                  {server.url || '—'}
                </code>
              </div>

              {headerEntries.length > 0 ? (
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-muted-foreground">
                    {i18nService.t('mcpHeaders')}
                  </span>
                  <div className="divide-y divide-border rounded-md border border-border bg-background">
                    {headerEntries.map(([key]) => (
                      <div
                        key={key}
                        className="flex items-center justify-between gap-3 px-2.5 py-1.5 text-xs"
                      >
                        <span className="truncate font-mono text-foreground">{key}</span>
                        <span className="shrink-0 font-mono text-muted-foreground">••••</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          )}

          {typeof server.timeout === 'number' && server.timeout > 0 ? (
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-muted-foreground">
                {i18nService.t('mcpTimeout')}
              </span>
              <span className="font-mono text-foreground tabular-nums">{server.timeout}s</span>
            </div>
          ) : null}
        </div>

        {/* Right column: Environment variables & quick actions */}
        <div className="flex min-w-0 flex-col justify-between gap-3">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-muted-foreground">
                {i18nService.t('mcpEnvVars')}
              </span>
              {requiredEnvKeys.length > 0 ? (
                <span className="text-xs text-warning tabular-nums">
                  {requiredEnvKeys.length} key{requiredEnvKeys.length > 1 ? 's' : ''}
                </span>
              ) : null}
            </div>

            {envEntries.length > 0 ? (
              <div className="divide-y divide-border rounded-md border border-border bg-background">
                {envEntries.map(([key, value]) => (
                  <div
                    key={key}
                    className="flex items-center justify-between gap-3 px-2.5 py-1.5 text-xs"
                  >
                    <span className="truncate font-mono text-foreground">{key}</span>
                    <span className="shrink-0 font-mono text-muted-foreground">
                      {value ? '••••' : '—'}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-muted-foreground">
                —
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {onUse ? (
              <Button type="button" variant="default" size="sm" onClick={() => onUse(server)}>
                <Play className="size-4" strokeWidth={1.75} />
                {i18nService.t('mcpUse')}
              </Button>
            ) : null}
            <Button type="button" variant="outline" size="sm" onClick={() => onEdit(server)}>
              <Pencil className="size-4" strokeWidth={1.75} />
              {i18nService.t('editMcpServer')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => onDelete(server)}>
              <Trash2 className="size-4" strokeWidth={1.75} />
              {i18nService.t('mcpUninstall')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
