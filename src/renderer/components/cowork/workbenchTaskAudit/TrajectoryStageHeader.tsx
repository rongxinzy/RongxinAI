import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@shared/components/ui/select';
import { cn } from '@shared/lib/utils';
import { ChevronRight, Download, Pause, Play } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useState } from 'react';

import { WorkbenchExecutionStatus, type WorkbenchTask } from '../../../../shared/workbenchTask';
import { i18nService } from '../../../services/i18n';
import { AuditJsonDisclosure } from './AuditJsonDisclosure';
import { formatCueNumber, type StageTelemetry } from './timeline/stageModel';
import { contractLabel, formatTimestamp, statusBadgeVariant, statusLabel } from './utils';

interface TrajectoryStageHeaderProps {
  task: WorkbenchTask;
  tasks: WorkbenchTask[];
  loading: boolean;
  exporting: boolean;
  telemetry: StageTelemetry;
  activeCueIndex: number;
  replaying: boolean;
  goalClassName?: string;
  onSelectTask: (taskId: string) => void;
  onExportAudit: () => void;
  onToggleReplay: () => void;
}

export function TrajectoryStageHeader({
  task,
  tasks,
  loading,
  exporting,
  telemetry,
  activeCueIndex,
  replaying,
  goalClassName,
  onSelectTask,
  onExportAudit,
  onToggleReplay,
}: TrajectoryStageHeaderProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const canReplay = telemetry.cueCount > 1;

  return (
    <header className="shrink-0 bg-background">
      <div className="flex flex-col gap-3 px-6 pt-5 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <StatusDot status={task.status} />
            <Badge variant={statusBadgeVariant(task.status)}>{statusLabel(task.status)}</Badge>
            <span className="text-xs text-muted-foreground">
              {contractLabel(task.contract.kind)}
            </span>
            <span aria-hidden="true" className="text-xs text-muted-foreground">
              ·
            </span>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {formatTimestamp(task.createdAt)}
            </span>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {tasks.length > 1 && (
              <Select value={task.id} onValueChange={value => value && onSelectTask(value)}>
                <SelectTrigger size="sm" className="w-64 sm:w-80" disabled={loading}>
                  <SelectValue>
                    <TaskHistorySummary task={task} />
                  </SelectValue>
                </SelectTrigger>
                <SelectContent align="end">
                  <SelectGroup>
                    {tasks.map(historyTask => (
                      <SelectItem key={historyTask.id} value={historyTask.id}>
                        <TaskHistorySummary task={historyTask} />
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            )}

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={exporting}
              onClick={onExportAudit}
            >
              <Download className="size-4" strokeWidth={1.75} data-icon="inline-start" />
              {i18nService.t('workbenchTaskExport')}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2
            className={cn(
              'line-clamp-2 text-lg font-semibold tracking-tight text-foreground',
              goalClassName,
            )}
          >
            {task.goal}
          </h2>
          <button
            type="button"
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen(current => !current)}
            className="theme-native-audit-link flex shrink-0 items-center gap-1"
          >
            <ChevronRight
              className={cn(
                'size-4 transition-transform motion-reduce:transition-none',
                detailsOpen && 'rotate-90',
              )}
              strokeWidth={1.75}
            />
            {i18nService.t('workbenchTimelineTaskDetails')}
          </button>
        </div>

        {detailsOpen && <TaskDetailsPanel task={task} />}
      </div>

      {/* Precision Telemetry Rail */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-y border-border bg-surface px-6 py-2">
        <dl className="flex flex-wrap items-center divide-x divide-border">
          <TelemetryMetric
            label={i18nService.t('codingAgentExecutionDuration')}
            value={telemetry.totalDuration}
            first
          />
          <TelemetryMetric
            label={i18nService.t('workbenchTaskRuns')}
            value={String(telemetry.runCount)}
          />
          <TelemetryMetric
            label={i18nService.t('workbenchTaskEvents')}
            value={String(telemetry.eventCount)}
          />
          <TelemetryMetric
            label={i18nService.t('workbenchTaskApprovals')}
            value={String(telemetry.approvalCount)}
          />
          <TelemetryMetric
            label={i18nService.t('workbenchTaskArtifacts')}
            value={String(telemetry.artifactCount)}
          />
        </dl>

        <div className="flex shrink-0 items-center gap-3">
          {telemetry.cueCount > 0 && (
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {`${formatCueNumber(activeCueIndex)} / ${String(telemetry.cueCount).padStart(2, '0')}`}
            </span>
          )}
          <Button
            type="button"
            variant={replaying ? 'default' : 'outline'}
            size="sm"
            disabled={!canReplay}
            aria-pressed={replaying}
            aria-label={replaying ? 'Pause replay' : 'Play replay'}
            onClick={onToggleReplay}
          >
            {replaying ? (
              <Pause className="size-4" strokeWidth={1.75} data-icon="inline-start" />
            ) : (
              <Play className="size-4" strokeWidth={1.75} data-icon="inline-start" />
            )}
            <span className="font-mono text-xs tabular-nums">{replaying ? 'Pause' : 'Replay'}</span>
          </Button>
        </div>
      </div>
    </header>
  );
}

function StatusDot({ status }: { status: WorkbenchTask['status'] }) {
  const reducedMotion = useReducedMotion();
  if (status === WorkbenchExecutionStatus.Running) {
    return (
      <span className="relative flex size-2 shrink-0">
        {!reducedMotion && (
          <motion.span
            aria-hidden="true"
            className="absolute inline-flex size-full rounded-full bg-primary"
            animate={{ scale: [1, 2.2], opacity: [0.65, 0] }}
            transition={{ duration: 1.5, repeat: Number.POSITIVE_INFINITY, ease: 'easeOut' }}
          />
        )}
        <span className="relative inline-flex size-2 rounded-full bg-primary" />
      </span>
    );
  }

  const dotClass =
    status === WorkbenchExecutionStatus.Failed
      ? 'bg-destructive'
      : status === WorkbenchExecutionStatus.Interrupted
        ? 'bg-warning'
        : status === WorkbenchExecutionStatus.Settled
          ? 'bg-success'
          : 'bg-muted-foreground';

  return (
    <span aria-hidden="true" className={cn('inline-flex size-2 shrink-0 rounded-full', dotClass)} />
  );
}

function TelemetryMetric({
  label,
  value,
  first = false,
}: {
  label: string;
  value: string;
  first?: boolean;
}) {
  return (
    <div className={cn('flex items-baseline gap-2 py-0.5', first ? 'pr-4' : 'px-4')}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-mono text-xs font-medium text-foreground tabular-nums">{value}</dd>
    </div>
  );
}

function TaskDetailsPanel({ task }: { task: WorkbenchTask }) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs sm:grid-cols-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-muted-foreground">{i18nService.t('workbenchTaskContract')}</dt>
          <dd className="break-words text-foreground">{contractLabel(task.contract.kind)}</dd>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-muted-foreground">{i18nService.t('workbenchTaskCreatedAt')}</dt>
          <dd className="font-mono break-words text-foreground tabular-nums">
            {formatTimestamp(task.createdAt)}
          </dd>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-muted-foreground">{i18nService.t('workbenchTaskEndedAt')}</dt>
          <dd className="font-mono break-words text-foreground tabular-nums">
            {formatTimestamp(task.endedAt)}
          </dd>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-muted-foreground">{i18nService.t('workbenchTaskId')}</dt>
          <dd className="font-mono break-all text-foreground">{task.id}</dd>
        </div>
      </dl>
      {task.contract.metadata && Object.keys(task.contract.metadata).length > 0 && (
        <AuditJsonDisclosure
          label={i18nService.t('workbenchTaskContractMetadata')}
          value={task.contract.metadata}
        />
      )}
    </div>
  );
}

function TaskHistorySummary({ task }: { task: WorkbenchTask }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <Badge variant={statusBadgeVariant(task.status)}>{statusLabel(task.status)}</Badge>
      <span className="min-w-0 flex-1 truncate">{task.goal}</span>
      <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
        {formatTimestamp(task.createdAt)}
      </span>
    </span>
  );
}
