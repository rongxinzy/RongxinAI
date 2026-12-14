import { Steps, StepsContent, StepsItem, StepsTrigger } from '@shared/components/conversation';
import React, { useLayoutEffect } from 'react';

import { i18nService } from '../../../services/i18n';
import { usePersistentToggle } from '../../cowork/hooks/usePersistentToggle';
import type { TurnPart } from '../model/types';

export interface SettledProcessGroupViewProps {
  /** Parts folded behind the summary, in original order. */
  parts: TurnPart[];
  /** Renders one part; TurnView injects its regular part switch. */
  renderPart: (part: TurnPart) => React.ReactNode;
  /** Stable per-turn key; doubles as the history scroll anchor id. */
  expansionKey: string;
  durationSeconds?: number;
  revealForHistory?: boolean;
}

function formatSettledDuration(durationSeconds: number): string {
  const hours = Math.floor(durationSeconds / 3600);
  const minutes = Math.floor(durationSeconds / 60) % 60;
  const seconds = durationSeconds % 60;
  return [
    hours > 0 && i18nService.t('coworkSettledProcessHours').replace('{value}', String(hours)),
    minutes > 0 && i18nService.t('coworkSettledProcessMinutes').replace('{value}', String(minutes)),
    (seconds > 0 || durationSeconds === 0) &&
      i18nService.t('coworkSettledProcessSeconds').replace('{value}', String(seconds)),
  ]
    .filter(Boolean)
    .join(' ');
}

export const SettledProcessGroupView: React.FC<SettledProcessGroupViewProps> = React.memo(
  ({ parts, renderPart, expansionKey, durationSeconds, revealForHistory = false }) => {
    const [open, setOpen] = usePersistentToggle(`settled-process:${expansionKey}`, false);
    useLayoutEffect(() => {
      if (revealForHistory) setOpen(true);
    }, [revealForHistory, setOpen]);

    const isOpen = revealForHistory || open;
    const completedLabel = i18nService.t('coworkSettledProcessCompleted');
    const durationLabel =
      durationSeconds === undefined
        ? null
        : i18nService
            .t('coworkSettledProcessDuration')
            .replace('{duration}', formatSettledDuration(durationSeconds));
    const summaryLabel = durationLabel ? `${completedLabel} · ${durationLabel}` : completedLabel;

    return (
      <Steps
        open={isOpen}
        onOpenChange={next => setOpen(next)}
        className={isOpen ? 'mb-1' : undefined}
      >
        <StepsTrigger
          data-conversation-anchor={expansionKey}
          aria-label={i18nService
            .t('coworkSettledProcessAccessibleLabel')
            .replace('{summary}', summaryLabel)}
        >
          <span className="theme-chat-tool-title">{completedLabel}</span>
          {durationLabel ? (
            <span className="theme-chat-tool-status tabular-nums">{` · ${durationLabel}`}</span>
          ) : null}
        </StepsTrigger>
        <StepsContent className="pb-1.5">
          {parts.map(part => (
            <StepsItem key={part.id}>{renderPart(part)}</StepsItem>
          ))}
        </StepsContent>
      </Steps>
    );
  },
);

SettledProcessGroupView.displayName = 'SettledProcessGroupView';
