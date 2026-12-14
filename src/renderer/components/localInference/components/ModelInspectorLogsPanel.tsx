import { Button } from '@shared/components/ui/button';
import { cn } from '@shared/lib/utils';
import { Check, Copy, Download } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  LlamaCppModelLaunchLogSessionStatus,
  type LlamaCppModelLaunchLogSessionStatus as SessionStatus,
} from '../../../../shared/llamacpp';
import { i18nService } from '../../../services/i18n';
import { useModelInspectorLaunchLogs } from '../hooks/useModelInspectorLaunchLogs';
import { LocalInferenceToastKind } from '../types';
import { LocalInferenceLogViewer } from './LocalInferenceLogViewer';

type ModelInspectorLogsPanelProps = {
  modelName: string;
  onNotify?: (message: string, kind: LocalInferenceToastKind, autoDismiss?: boolean) => void;
};

function getSessionStatusDisplay(status?: SessionStatus): { label: string; dotClass: string } {
  switch (status) {
    case LlamaCppModelLaunchLogSessionStatus.Starting:
      return {
        label: i18nService.t('localInferenceModelLaunchStarting'),
        dotClass: 'bg-warning',
      };
    case LlamaCppModelLaunchLogSessionStatus.Succeeded:
      return {
        label: i18nService.t('localInferenceModelLaunchSucceeded'),
        dotClass: 'bg-success',
      };
    case LlamaCppModelLaunchLogSessionStatus.Failed:
      return {
        label: i18nService.t('localInferenceModelLaunchFailed'),
        dotClass: 'bg-destructive',
      };
    default:
      return {
        label: i18nService.t('localInferenceModelLaunchNotStarted'),
        dotClass: 'bg-muted-foreground/40',
      };
  }
}

export function ModelInspectorLogsPanel({ modelName, onNotify }: ModelInspectorLogsPanelProps) {
  const state = useModelInspectorLaunchLogs(modelName, true);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopy = useCallback(() => {
    if (!state.content) return;
    void navigator.clipboard
      .writeText(state.content)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
        onNotify?.(i18nService.t('localInferenceLogsCopied'), LocalInferenceToastKind.Success);
      })
      .catch(() => undefined);
  }, [onNotify, state.content]);

  const handleDownload = useCallback(() => {
    if (!state.content) return;
    const blob = new Blob([state.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `model-launch-log-${modelName.replace(/[^a-z0-9._-]+/gi, '-')}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }, [modelName, state.content]);

  const statusDisplay = getSessionStatusDisplay(state.session?.status);
  const logOutput =
    state.content ||
    (state.loading
      ? i18nService.t('localInferenceModelLaunchLogsWaiting')
      : i18nService.t('localInferenceModelLaunchLogWindowEmpty'));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {state.error ? <p className="shrink-0 text-xs text-destructive">{state.error}</p> : null}
      <LocalInferenceLogViewer
        text={logOutput}
        className="min-h-0 flex-1"
        toolbar={
          <div className="flex min-w-0 flex-1 items-center justify-between gap-2 px-3 py-1.5">
            <span
              data-local-inference-log-status={state.session?.status ?? 'idle'}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground"
            >
              <span
                aria-hidden="true"
                className={cn('size-1.5 shrink-0 rounded-full', statusDisplay.dotClass)}
              />
              <span>{statusDisplay.label}</span>
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={i18nService.t('localInferenceLogsCopy')}
                title={i18nService.t('localInferenceLogsCopy')}
                disabled={!state.content}
                onClick={handleCopy}
              >
                {copied ? (
                  <Check className="size-4" strokeWidth={1.75} />
                ) : (
                  <Copy className="size-4" strokeWidth={1.75} />
                )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={i18nService.t('localInferenceModelLaunchLogsDownload')}
                title={i18nService.t('localInferenceModelLaunchLogsDownload')}
                disabled={!state.content}
                onClick={handleDownload}
              >
                <Download className="size-4" strokeWidth={1.75} />
              </Button>
            </div>
          </div>
        }
      />
    </div>
  );
}
