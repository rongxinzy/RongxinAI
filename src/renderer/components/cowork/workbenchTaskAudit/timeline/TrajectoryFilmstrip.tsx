import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@shared/components/ui/tooltip';
import { cn } from '@shared/lib/utils';
import { motion, useReducedMotion } from 'motion/react';
import type { KeyboardEvent } from 'react';

import { WorkbenchExecutionStatus } from '../../../../../shared/workbenchTask';
import { i18nService } from '../../../../services/i18n';
import { TIMELINE_EASE } from '../constants';
import { formatCueNumber, type StageAct, type StageCue, type StageCueTone } from './stageModel';
import { formatTimeOfDay } from './timelineModel';

interface TrajectoryFilmstripProps {
  acts: StageAct[];
  cues: StageCue[];
  activeCueIndex: number;
  onSelectCue: (index: number) => void;
  onToggleReplay: () => void;
}

const toneBarClass: Record<StageCueTone, string> = {
  neutral: 'bg-muted-foreground',
  primary: 'bg-primary',
  success: 'bg-success',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
};

export function TrajectoryFilmstrip({
  acts,
  cues,
  activeCueIndex,
  onSelectCue,
  onToggleReplay,
}: TrajectoryFilmstripProps) {
  const reducedMotion = useReducedMotion();
  const activeCue = cues[activeCueIndex] ?? null;

  if (cues.length === 0) return null;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      onSelectCue(Math.min(cues.length - 1, activeCueIndex + 1));
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onSelectCue(Math.max(0, activeCueIndex - 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onSelectCue(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      onSelectCue(cues.length - 1);
    } else if (event.key === ' ') {
      event.preventDefault();
      onToggleReplay();
    }
  };

  return (
    <section
      aria-label="Trajectory filmstrip"
      className="shrink-0 border-b border-border bg-background px-6 py-3"
    >
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          {activeCue && (
            <>
              <span className="shrink-0 font-mono font-medium text-foreground tabular-nums">
                {`${formatCueNumber(activeCue.index)}/${String(cues.length).padStart(2, '0')}`}
              </span>
              <span aria-hidden="true" className="text-muted-foreground">
                ·
              </span>
              <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                {formatTimeOfDay(activeCue.createdAt)}
              </span>
              <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                {activeCue.deltaLabel}
              </span>
              <span className="min-w-0 truncate text-muted-foreground">{activeCue.title}</span>
            </>
          )}
        </div>
        <span className="hidden shrink-0 font-mono text-xs text-muted-foreground sm:inline">
          ← → · Space
        </span>
      </div>

      <TooltipProvider>
        <div
          role="listbox"
          aria-label="Trajectory cues"
          aria-orientation="horizontal"
          tabIndex={0}
          onKeyDown={handleKeyDown}
          className="flex items-end gap-3 overflow-x-auto pb-1 focus-visible:outline-none"
        >
          {acts.map((act, actIdx) => {
            if (act.cues.length === 0) return null;
            const runFailed = act.run.status === WorkbenchExecutionStatus.Failed;
            const runInterrupted = act.run.status === WorkbenchExecutionStatus.Interrupted;
            const runRunning = act.run.status === WorkbenchExecutionStatus.Running;
            return (
              <div
                key={act.run.id}
                className={cn(
                  'flex min-w-0 flex-1 flex-col gap-1.5',
                  actIdx > 0 && 'border-l border-border pl-3',
                )}
                style={{ flexGrow: Math.max(1, act.cues.length) }}
              >
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span
                    aria-hidden="true"
                    className={cn(
                      'inline-flex size-1.5 shrink-0 rounded-full',
                      runFailed
                        ? 'bg-destructive'
                        : runInterrupted
                          ? 'bg-warning'
                          : runRunning
                            ? 'bg-primary'
                            : 'bg-muted-foreground',
                    )}
                  />
                  <span className="truncate font-mono tabular-nums">
                    {i18nService
                      .t('workbenchTaskRunAttempt')
                      .replace('{attempt}', String(act.actNumber))}
                  </span>
                </div>

                <div className="flex items-stretch gap-1">
                  {act.cues.map(cue => (
                    <FilmstripBeat
                      key={cue.id}
                      cue={cue}
                      active={cue.index === activeCueIndex}
                      reducedMotion={Boolean(reducedMotion)}
                      onSelect={() => onSelectCue(cue.index)}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </TooltipProvider>
    </section>
  );
}

interface FilmstripBeatProps {
  cue: StageCue;
  active: boolean;
  reducedMotion: boolean;
  onSelect: () => void;
}

function FilmstripBeat({ cue, active, reducedMotion, onSelect }: FilmstripBeatProps) {
  const isCluster = cue.entry.kind === 'eventCluster';
  const isApproval = cue.entry.kind === 'approval';
  const isArtifact = cue.entry.kind === 'artifact';

  const weightClass = isCluster
    ? 'min-w-10 flex-[1.5]'
    : isApproval || isArtifact
      ? 'min-w-8 flex-[1.2]'
      : 'min-w-6 flex-1';

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            role="option"
            aria-selected={active}
            aria-label={`${cue.cueNumber} ${cue.title} ${cue.deltaLabel}`}
            onClick={onSelect}
            className={cn(
              'theme-native-audit-row relative flex h-8 items-center justify-center border px-1.5',
              weightClass,
              active
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border bg-surface text-muted-foreground hover:bg-sidebar-accent hover:text-foreground',
            )}
          />
        }
      >
        {/* Top kind/tone micro-strip */}
        {!active && (isApproval || isArtifact || cue.tone === 'destructive') && (
          <span
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute inset-x-1 top-0.5 h-0.5 rounded-full',
              toneBarClass[cue.tone],
            )}
          />
        )}

        {/* Beat core marker */}
        {isCluster ? (
          <span className="font-mono text-xs font-medium tabular-nums">
            {`×${cue.entry.kind === 'eventCluster' ? cue.entry.events.length : ''}`}
          </span>
        ) : isArtifact ? (
          <span
            aria-hidden="true"
            className={cn(
              'size-2 rotate-45 rounded-xs',
              active ? 'bg-primary-foreground' : toneBarClass[cue.tone],
            )}
          />
        ) : isApproval ? (
          <span
            aria-hidden="true"
            className={cn(
              'size-2 rounded-full',
              active ? 'bg-primary-foreground' : toneBarClass[cue.tone],
            )}
          />
        ) : (
          <span
            aria-hidden="true"
            className={cn(
              'h-2.5 w-0.5 rounded-full',
              active ? 'bg-primary-foreground' : toneBarClass[cue.tone],
            )}
          />
        )}

        {/* Active Playhead Indicator */}
        {active &&
          (reducedMotion ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-1.5 left-1/2 h-1 w-3 -translate-x-1/2 rounded-full bg-primary"
            />
          ) : (
            <motion.span
              aria-hidden="true"
              layoutId="trajectory-filmstrip-playhead"
              transition={{ duration: 0.2, ease: TIMELINE_EASE }}
              className="pointer-events-none absolute -bottom-1.5 left-1/2 h-1 w-3 -translate-x-1/2 rounded-full bg-primary"
            />
          ))}
      </TooltipTrigger>
      <TooltipContent>
        <span className="font-mono text-xs tabular-nums">{`#${cue.cueNumber}`}</span>
        <span>{` · ${cue.title}`}</span>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {` · ${cue.deltaLabel}`}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
