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
    <div className="border-t border-border bg-surface px-4 py-4 sm:pl-12">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Left column: Transport & Endpoint */}
        <dl className="flex min-w-0 flex-col gap-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <dt className="font-medium text-muted-foreground">
              {i18nService.t('mcpTransportType')}
            </dt>
            <dd className="font-mono text-foreground">
              {formatTransportLabel(server.transportType)}
            </dd>
          </div>

          {server.transportType === 'stdio' ? (
            <>
              <div className="flex flex-col gap-1">
                <dt className="font-medium text-muted-foreground">{i18nService.t('mcpCommand')}</dt>
                <dd className="truncate font-mono text-foreground">{server.command || '—'}</dd>
              </div>

              {server.args && server.args.length > 0 ? (
                <div className="flex flex-col gap-1">
                  <dt className="font-medium text-muted-foreground">{i18nService.t('mcpArgs')}</dt>
                  <dd className="break-all font-mono text-muted-foreground">
                    {server.args.join(' ')}
                  </dd>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <div className="flex flex-col gap-1">
                <dt className="font-medium text-muted-foreground">{i18nService.t('mcpUrl')}</dt>
                <dd className="break-all font-mono text-foreground">{server.url || '—'}</dd>
              </div>

              {headerEntries.length > 0 ? (
                <div className="flex flex-col gap-1">
                  <dt className="font-medium text-muted-foreground">
                    {i18nService.t('mcpHeaders')}
                  </dt>
                  <dd className="flex flex-col gap-1">
                    {headerEntries.map(([key]) => (
                      <div key={key} className="flex items-center justify-between gap-3">
                        <span className="truncate font-mono text-foreground">{key}</span>
                        <span className="shrink-0 font-mono text-muted-foreground">••••</span>
                      </div>
                    ))}
                  </dd>
                </div>
              ) : null}
            </>
          )}

          {typeof server.timeout === 'number' && server.timeout > 0 ? (
            <div className="flex items-center justify-between gap-2">
              <dt className="font-medium text-muted-foreground">{i18nService.t('mcpTimeout')}</dt>
              <dd className="font-mono text-foreground tabular-nums">{server.timeout}s</dd>
            </div>
          ) : null}
        </dl>

        {/* Right column: Environment variables & quick actions */}
        <div className="flex min-w-0 flex-col justify-between gap-3">
          <dl className="flex flex-col gap-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <dt className="font-medium text-muted-foreground">{i18nService.t('mcpEnvVars')}</dt>
              {requiredEnvKeys.length > 0 ? (
                <span className="text-xs text-warning tabular-nums">
                  {i18nService
                    .t('mcpEnvKeysCount')
                    .replace('{count}', String(requiredEnvKeys.length))}
                </span>
              ) : null}
            </div>

            {envEntries.length > 0 ? (
              <dd className="flex flex-col gap-1">
                {envEntries.map(([key, value]) => (
                  <div key={key} className="flex items-center justify-between gap-3">
                    <span className="truncate font-mono text-foreground">{key}</span>
                    <span className="shrink-0 font-mono text-muted-foreground">
                      {value ? '••••' : '—'}
                    </span>
                  </div>
                ))}
              </dd>
            ) : (
              <dd className="font-mono text-muted-foreground">—</dd>
            )}
          </dl>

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
