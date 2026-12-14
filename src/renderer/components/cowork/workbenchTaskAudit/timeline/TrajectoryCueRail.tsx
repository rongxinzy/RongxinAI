import { Badge } from '@shared/components/ui/badge';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { cn } from '@shared/lib/utils';
import { useEffect, useRef, type KeyboardEvent } from 'react';

import { WorkbenchExecutionStatus } from '../../../../../shared/workbenchTask';
import { i18nService } from '../../../../services/i18n';
import { statusLabel, triggerLabel } from '../utils';
import { getEntryIcon } from './cueIcons';
import type { StageAct, StageCue, StageCueTone } from './stageModel';

interface TrajectoryCueRailProps {
  acts: StageAct[];
  totalCues: number;
  activeCueIndex: number;
  onSelectCue: (index: number) => void;
  onToggleReplay: () => void;
}

const iconToneClass: Record<StageCueTone, string> = {
  neutral: 'text-muted-foreground',
  primary: 'text-foreground',
  success: 'text-success',
  warning: 'text-warning',
  destructive: 'text-destructive',
};

export function TrajectoryCueRail({
  acts,
  totalCues,
  activeCueIndex,
  onSelectCue,
  onToggleReplay,
}: TrajectoryCueRailProps) {
  const activeRowRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeRowRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [activeCueIndex]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (totalCues === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      onSelectCue(Math.min(totalCues - 1, activeCueIndex + 1));
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      onSelectCue(Math.max(0, activeCueIndex - 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onSelectCue(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      onSelectCue(totalCues - 1);
    } else if (event.key === ' ') {
      event.preventDefault();
      onToggleReplay();
    }
  };

  return (
    <aside
      aria-label="Act and cue rail"
      onKeyDown={handleKeyDown}
      className="flex min-h-0 w-full flex-col border-b border-border bg-surface lg:w-[36%] lg:max-w-md lg:shrink-0 lg:border-r lg:border-b-0"
    >
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col divide-y divide-border">
          {acts.map(act => (
            <section key={act.run.id} className="flex flex-col">
              <div className="flex items-center justify-between gap-2 border-b border-border bg-background px-4 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                    {`Act ${String(act.actNumber).padStart(2, '0')}`}
                  </span>
                  <span className="truncate text-xs font-medium text-foreground">
                    {i18nService
                      .t('workbenchTaskRunAttempt')
                      .replace('{attempt}', String(act.actNumber))}
                  </span>
                  <span
                    className={cn(
                      'shrink-0 text-xs',
                      act.run.status === WorkbenchExecutionStatus.Failed
                        ? 'text-destructive'
                        : act.run.status === WorkbenchExecutionStatus.Interrupted
                          ? 'text-warning'
                          : 'text-muted-foreground',
                    )}
                  >
                    {statusLabel(act.run.status)}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                  <span className="hidden truncate sm:inline">{triggerLabel(act.run.trigger)}</span>
                  {act.durationLabel && (
                    <span className="font-mono tabular-nums">{act.durationLabel}</span>
                  )}
                </div>
              </div>

              {act.cues.length > 0 ? (
                <ol className="flex flex-col gap-0.5 p-2">
                  {act.cues.map(cue => {
                    const active = cue.index === activeCueIndex;
                    return (
                      <CueRailRow
                        key={cue.id}
                        ref={active ? activeRowRef : null}
                        cue={cue}
                        active={active}
                        onSelect={() => onSelectCue(cue.index)}
                      />
                    );
                  })}
                </ol>
              ) : (
                <p className="px-4 py-3 text-xs text-muted-foreground">
                  {i18nService.t('workbenchTaskNoEvents')}
                </p>
              )}
            </section>
          ))}
        </div>
      </ScrollArea>
    </aside>
  );
}

interface CueRailRowProps {
  cue: StageCue;
  active: boolean;
  onSelect: () => void;
  ref?: React.Ref<HTMLButtonElement>;
}

function CueRailRow({ cue, active, onSelect, ref }: CueRailRowProps) {
  const Icon = getEntryIcon(cue.entry);

  return (
    <li>
      <button
        ref={ref}
        type="button"
        aria-current={active ? 'step' : undefined}
        onClick={onSelect}
        className={cn(
          'theme-native-audit-row relative flex min-h-9 w-full items-center gap-2.5 px-3 py-1.5 text-left',
          active
            ? 'bg-sidebar-accent text-foreground'
            : 'text-muted-foreground hover:bg-accent hover:text-foreground',
        )}
      >
        {active && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-primary"
          />
        )}

        <span className="w-5 shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
          {cue.cueNumber}
        </span>

        <Icon
          className={cn('size-4 shrink-0', active ? 'text-foreground' : iconToneClass[cue.tone])}
          strokeWidth={1.75}
        />

        <span
          className={cn(
            'min-w-0 flex-1 truncate text-sm',
            active ? 'font-medium text-foreground' : 'text-foreground',
          )}
        >
          {cue.title}
        </span>

        {cue.entry.kind === 'eventCluster' && cue.subtitle && (
          <Badge variant="secondary" className="shrink-0 font-mono tabular-nums">
            {cue.subtitle}
          </Badge>
        )}

        {cue.entry.kind === 'approval' && cue.subtitle && (
          <span
            className={cn(
              'shrink-0 text-xs',
              cue.tone === 'destructive'
                ? 'text-destructive'
                : cue.tone === 'success'
                  ? 'text-success'
                  : 'text-warning',
            )}
          >
            {cue.subtitle}
          </span>
        )}

        <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
          {cue.deltaLabel}
        </span>
      </button>
    </li>
  );
}
