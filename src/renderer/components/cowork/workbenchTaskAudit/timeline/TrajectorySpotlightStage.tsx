import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { cn } from '@shared/lib/utils';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';

import type { WorkbenchRun } from '../../../../../shared/workbenchTask';
import { i18nService } from '../../../../services/i18n';
import { TIMELINE_EASE } from '../constants';
import { formatTimestamp } from '../utils';
import { getEntryIcon } from './cueIcons';
import type { StageCue } from './stageModel';
import {
  ApprovalSpotlightBody,
  ArtifactSpotlightBody,
  EventClusterSpotlightBody,
  EventSpotlightBody,
  RunContextFooter,
} from './TrajectorySpotlightBodies';
import { formatTimeOfDay } from './timelineModel';

interface TrajectorySpotlightStageProps {
  cue: StageCue | null;
  totalCues: number;
  runs: WorkbenchRun[];
  fallbackRun: WorkbenchRun | null;
  onSelectCue: (index: number) => void;
}

export function TrajectorySpotlightStage({
  cue,
  totalCues,
  runs,
  fallbackRun,
  onSelectCue,
}: TrajectorySpotlightStageProps) {
  const reducedMotion = useReducedMotion();

  if (!cue) {
    return (
      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background p-6">
        <p className="text-sm text-muted-foreground">{i18nService.t('workbenchTaskNoEvents')}</p>
        {fallbackRun && (
          <div className="mt-4">
            <RunContextFooter run={fallbackRun} />
          </div>
        )}
      </section>
    );
  }

  const Icon = getEntryIcon(cue.entry);
  const canPrev = cue.index > 0;
  const canNext = cue.index < totalCues - 1;

  const stageContent = (
    <div className="flex flex-col gap-5 px-6 py-5">
      {cue.entry.kind === 'event' && <EventSpotlightBody event={cue.entry.event} run={cue.run} />}
      {cue.entry.kind === 'eventCluster' && (
        <EventClusterSpotlightBody type={cue.entry.type} events={cue.entry.events} />
      )}
      {cue.entry.kind === 'approval' && <ApprovalSpotlightBody approval={cue.entry.approval} />}
      {cue.entry.kind === 'artifact' && (
        <ArtifactSpotlightBody artifact={cue.entry.artifact} runs={runs} />
      )}

      <RunContextFooter run={cue.run} />
    </div>
  );

  return (
    <section
      aria-label="Spotlight stage inspector"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      {/* Top Cue Header */}
      <div className="shrink-0 border-b border-border px-6 py-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="font-mono text-xs font-medium text-foreground tabular-nums">
              {`Cue ${cue.cueNumber} / ${String(totalCues).padStart(2, '0')}`}
            </span>
            <Badge variant="outline" className="font-mono tabular-nums">
              {i18nService.t('workbenchTaskRunAttempt').replace('{attempt}', String(cue.actNumber))}
            </Badge>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {formatTimeOfDay(cue.createdAt)}
            </span>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {cue.deltaLabel}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              disabled={!canPrev}
              aria-label="Previous cue"
              onClick={() => onSelectCue(cue.index - 1)}
            >
              <ChevronLeft className="size-4" strokeWidth={1.75} />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              disabled={!canNext}
              aria-label="Next cue"
              onClick={() => onSelectCue(cue.index + 1)}
            >
              <ChevronRight className="size-4" strokeWidth={1.75} />
            </Button>
          </div>
        </div>

        <div className="flex items-start gap-2.5">
          <Icon
            className={cn(
              'mt-1 size-4 shrink-0',
              cue.tone === 'destructive'
                ? 'text-destructive'
                : cue.tone === 'warning'
                  ? 'text-warning'
                  : cue.tone === 'success'
                    ? 'text-success'
                    : 'text-foreground',
            )}
            strokeWidth={1.75}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h3 className="break-words text-base font-semibold tracking-tight text-foreground">
              {cue.title}
            </h3>
            <p className="font-mono text-xs text-muted-foreground tabular-nums">
              {formatTimestamp(cue.createdAt)}
            </p>
          </div>
        </div>
      </div>

      {/* Stage Body */}
      <ScrollArea className="min-h-0 flex-1">
        {reducedMotion ? (
          stageContent
        ) : (
          <motion.div
            key={cue.id}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.16, ease: TIMELINE_EASE }}
          >
            {stageContent}
          </motion.div>
        )}
      </ScrollArea>
    </section>
  );
}
