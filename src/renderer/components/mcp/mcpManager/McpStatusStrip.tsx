/**
 * Quiet Live Connection Status Strip for the MCP Patchbay Matrix.
 * Displays enabled/total server count, transport breakdown, and bridge sync state.
 */
import { Spinner } from '@shared/components/ui/spinner';
import { cn } from '@shared/lib/utils';

import { i18nService } from '../../../services/i18n';
import type { McpServerConfig } from '../../../types/mcp';
import { summarizeMcpTransports } from './shared';

interface McpStatusStripProps {
  servers: readonly McpServerConfig[];
  bridgeSyncing: boolean;
}

export function McpStatusStrip({ servers, bridgeSyncing }: McpStatusStripProps) {
  const counts = summarizeMcpTransports(servers);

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

      {bridgeSyncing ? (
        <div className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
          <Spinner className="size-4" aria-hidden="true" />
          <span>{i18nService.t('mcpBridgeSyncing') || 'Syncing tools...'}</span>
        </div>
      ) : null}
    </div>
  );
}
