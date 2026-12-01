/**
 * Quiet Live Connection Status Strip for the MCP Patchbay Matrix.
 * Displays enabled/total server count, transport breakdown, and bridge sync state.
 */
import { cn } from '@shared/lib/utils';
import { LoaderCircle } from 'lucide-react';

import { i18nService } from '../../../services/i18n';
import type { McpServerConfig } from '../../../types/mcp';
import { summarizeMcpTransports } from './shared';

interface McpStatusStripProps {
  servers: readonly McpServerConfig[];
  bridgeSyncing: boolean;
}

export function McpStatusStrip({ servers, bridgeSyncing }: McpStatusStripProps) {
  const counts = summarizeMcpTransports(servers);
  const transportParts: Array<{ label: string; count: number }> = [
    { label: 'stdio', count: counts.stdio },
    { label: 'SSE', count: counts.sse },
    { label: 'HTTP', count: counts.http },
  ];

  return (
    <div
      role="status"
      className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-border bg-surface px-4 py-2 text-xs text-muted-foreground"
    >
      <div className="flex items-center gap-2">
        <span
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            counts.enabled > 0 ? 'bg-success' : 'bg-border',
          )}
          aria-hidden="true"
        />
        <span className="tabular-nums">
          <strong className="font-medium text-foreground">{counts.enabled}</strong>
          {' / '}
          <span>{counts.total}</span> <span>{i18nService.t('mcpInUse')}</span>
        </span>
      </div>

      <span className="text-border" aria-hidden="true">
        ·
      </span>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums">
        {transportParts.map(part => (
          <span key={part.label} className="inline-flex items-center gap-1">
            <span>{part.label}</span>
            <strong className="font-medium text-foreground">{part.count}</strong>
          </span>
        ))}
      </div>

      {bridgeSyncing ? (
        <div className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} aria-hidden="true" />
          <span>{i18nService.t('mcpBridgeSyncing') || 'Syncing MCP tools...'}</span>
        </div>
      ) : null}
    </div>
  );
}
