import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@shared/components/ui/empty';
import { FluidTabs } from '@shared/components/ui/fluid-tabs';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { Spinner } from '@shared/components/ui/spinner';
import { cn } from '@shared/lib/utils';
import { AlertCircle, ChevronDown, Clock, ExternalLink, Play, X } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';

import type {
  RunFilter,
  ScheduledTask,
  ScheduledTaskRun,
  ScheduledTaskRunWithName,
} from '../../../scheduledTask/types';
import { extractUserFacingErrorMessage } from '../../services/coworkTerminalError';
import { i18nService } from '../../services/i18n';
import { scheduledTaskService } from '../../services/scheduledTask';
import { RootState } from '../../store';
import { compactMarkdownClass } from '../compactMarkdownClass';
import StaticMarkdownContent from '../markdown/StaticMarkdownContent';
import DateInput from './DateInput';
import RunSessionModal from './RunSessionModal';
import { formatDateTime, formatDuration, getStatusLabelKey, getStatusTextClass } from './utils';

const EMPTY_FILTER: RunFilter = {};
const EMPTY_TASK_RUNS: ScheduledTaskRun[] = [];

function getTimelineNodeClass(status: ScheduledTaskRun['status']): string {
  switch (status) {
    case 'success':
      return 'bg-success';
    case 'error':
      return 'bg-destructive';
    case 'running':
      return 'bg-primary';
    default:
      return 'bg-input';
  }
}

interface AllRunsHistoryProps {
  task?: ScheduledTask;
  onClearTask?: () => void;
  showRunning?: boolean;
}

const AllRunsHistory: React.FC<AllRunsHistoryProps> = ({
  task,
  onClearTask,
  showRunning = true,
}) => {
  const allRuns = useSelector((state: RootState) => state.scheduledTask.allRuns);
  const allRunsHasMore = useSelector((state: RootState) => state.scheduledTask.allRunsHasMore);
  const taskRuns = useSelector((state: RootState) =>
    task ? (state.scheduledTask.runs[task.id] ?? EMPTY_TASK_RUNS) : EMPTY_TASK_RUNS,
  );
  const taskRunsHasMore = useSelector((state: RootState) =>
    task ? (state.scheduledTask.runsHasMore[task.id] ?? false) : false,
  );
  const [viewingRun, setViewingRun] = useState<ScheduledTaskRunWithName | null>(null);
  const [expandedErrorId, setExpandedErrorId] = useState<string | null>(null);
  const [filter, setFilter] = useState<RunFilter>(EMPTY_FILTER);

  const taskId = task?.id;
  const taskPayload = task
    ? task.payload.kind === 'systemEvent'
      ? task.payload.text
      : task.payload.message
    : undefined;

  const runs = useMemo<ScheduledTaskRunWithName[]>(
    () =>
      task
        ? taskRuns.map(run => ({
            ...run,
            taskName: task.name,
            taskPayload,
          }))
        : allRuns,
    [allRuns, task, taskPayload, taskRuns],
  );
  const hasMore = task ? taskRunsHasMore : allRunsHasMore;
  const hasActiveFilter = Boolean(filter.startDate || filter.endDate || filter.status);

  const loadInitial = useCallback(
    (f: RunFilter) => {
      if (taskId) {
        void scheduledTaskService.loadRuns(taskId, 50, 0, f);
        return;
      }
      void scheduledTaskService.loadAllRuns(50, 0, f);
    },
    [taskId],
  );

  useEffect(() => {
    setExpandedErrorId(null);
    void loadInitial(filter);
  }, [filter, loadInitial]);

  const handleFilterChange = (newFilter: RunFilter) => {
    setFilter(newFilter);
  };

  const handleClearFilter = () => {
    setFilter(EMPTY_FILTER);
  };

  const handleLoadMore = () => {
    if (taskId) {
      void scheduledTaskService.loadRuns(taskId, 50, runs.length, filter);
      return;
    }
    void scheduledTaskService.loadAllRuns(50, runs.length, filter);
  };

  const statusItems = useMemo(
    () => [
      { value: '', label: i18nService.t('scheduledTasksFilterStatusAll') },
      ...(['success', 'error', 'skipped', 'running'] as const)
        .filter(s => showRunning || s !== 'running')
        .map(s => ({ value: s as string, label: i18nService.t(getStatusLabelKey(s)) })),
    ],
    [showRunning],
  );

  const isEmpty = runs.length === 0;

  return (
    <aside
      aria-label={i18nService.t('scheduledTasksRunHistory')}
      className="flex min-h-0 flex-col overflow-hidden bg-background"
    >
      {/* Timeline section header */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-4">
        <span className="text-xs font-semibold text-muted-foreground">
          {i18nService.t('scheduledTasksRunHistory')}
        </span>

        {task && onClearTask ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onClearTask}
            className="max-w-48 gap-1"
            title={i18nService.t('scheduledTasksFilterClear')}
          >
            <span className="truncate">{task.name}</span>
            <X className="size-3.5 shrink-0" strokeWidth={1.75} />
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground tabular-nums">{runs.length}</span>
        )}
      </div>

      {/* Compact filter strip */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-background px-4 py-2">
        <FluidTabs
          aria-label={i18nService.t('scheduledTasksFilterStatus')}
          value={filter.status ?? ''}
          onValueChange={status => handleFilterChange({ ...filter, status: status || undefined })}
          items={statusItems}
        />

        <div className="ml-auto flex items-center gap-1.5">
          <DateInput
            value={filter.startDate ?? ''}
            max={filter.endDate}
            onChange={v => handleFilterChange({ ...filter, startDate: v || undefined })}
            placeholder={i18nService.t('scheduledTasksFilterStartDate')}
          />
          <span className="text-xs text-muted-foreground">–</span>
          <DateInput
            value={filter.endDate ?? ''}
            min={filter.startDate}
            onChange={v => handleFilterChange({ ...filter, endDate: v || undefined })}
            placeholder={i18nService.t('scheduledTasksFilterEndDate')}
          />
          {hasActiveFilter && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={handleClearFilter}
              title={i18nService.t('scheduledTasksFilterClear')}
              aria-label={i18nService.t('scheduledTasksFilterClear')}
            >
              <X className="size-3.5" strokeWidth={1.75} />
            </Button>
          )}
        </div>
      </div>

      {/* Vertical hairline timeline */}
      <ScrollArea className="min-h-0 flex-1">
        {isEmpty ? (
          <Empty className="px-6 py-16">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Clock className="size-5" strokeWidth={1.75} />
              </EmptyMedia>
              <EmptyTitle>
                {hasActiveFilter
                  ? i18nService.t('scheduledTasksFilterNoResults')
                  : i18nService.t('scheduledTasksHistoryEmpty')}
              </EmptyTitle>
              <EmptyDescription>
                {hasActiveFilter
                  ? i18nService.t('scheduledTasksFilterNoResultsDesc')
                  : i18nService.t('scheduledTasksHistoryEmptyDesc')}
              </EmptyDescription>
            </EmptyHeader>
            {hasActiveFilter && (
              <EmptyContent>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleClearFilter}
                  className="gap-1.5"
                >
                  <span>{i18nService.t('scheduledTasksFilterClear')}</span>
                </Button>
              </EmptyContent>
            )}
          </Empty>
        ) : (
          <div className="flex flex-col p-4">
            {runs.map((run, index) => {
              const isLast = index === runs.length - 1;
              const isError = run.status === 'error';
              const isExpanded = isError && expandedErrorId === run.id;
              const hasSession = Boolean(run.sessionId || run.sessionKey);

              return (
                <div
                  key={run.id}
                  data-expanded={isExpanded ? 'true' : undefined}
                  className={cn('relative flex gap-3', !isLast && 'pb-4')}
                >
                  {!isLast && (
                    <span
                      aria-hidden="true"
                      className="absolute top-3.5 bottom-0 left-1 w-px bg-border"
                    />
                  )}

                  <span
                    aria-hidden="true"
                    className={cn(
                      'relative z-10 mt-1.5 size-2 shrink-0 rounded-full',
                      getTimelineNodeClass(run.status),
                    )}
                  />

                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className="font-mono tabular-nums">
                        {formatDateTime(new Date(run.startedAt))}
                      </span>
                      {run.durationMs !== null && (
                        <span className="font-mono tabular-nums">
                          {formatDuration(run.durationMs)}
                        </span>
                      )}
                      <Badge
                        variant="outline"
                        className={cn('tabular-nums', getStatusTextClass(run.status))}
                      >
                        {i18nService.t(getStatusLabelKey(run.status))}
                      </Badge>
                      {showRunning && run.status === 'running' && (
                        <Spinner className="size-3 text-primary" />
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-foreground">
                        {run.taskName}
                      </span>

                      {hasSession && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => setViewingRun(run)}
                          className="shrink-0 gap-1"
                        >
                          <ExternalLink className="size-3.5" strokeWidth={1.75} />
                          <span>{i18nService.t('scheduledTasksViewSession')}</span>
                        </Button>
                      )}
                    </div>

                    {isError && (
                      <div className="flex flex-col items-start gap-2 pt-0.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          aria-expanded={isExpanded}
                          onClick={() => setExpandedErrorId(isExpanded ? null : run.id)}
                          className="gap-1.5"
                        >
                          <AlertCircle className="size-3.5 text-destructive" strokeWidth={1.75} />
                          <span className="text-destructive">
                            {i18nService.t('scheduledTasksViewFailureDetails')}
                          </span>
                          <ChevronDown
                            className={cn(
                              'size-3.5 text-muted-foreground transition-transform',
                              isExpanded && 'rotate-180',
                            )}
                            strokeWidth={1.75}
                          />
                        </Button>

                        {isExpanded && (
                          <div className="flex w-full flex-col gap-2 rounded-lg border border-destructive/40 bg-surface p-3">
                            {run.taskPayload && (
                              <div className="flex flex-col gap-1">
                                <span className="text-xs font-medium text-muted-foreground">
                                  {i18nService.t('scheduledTasksInputCommand')}
                                </span>
                                <div className="font-mono text-xs whitespace-pre-wrap wrap-break-word text-foreground">
                                  {run.taskPayload}
                                </div>
                              </div>
                            )}

                            <div className="flex flex-col gap-1">
                              <span className="text-xs font-medium text-destructive">
                                {i18nService.t('scheduledTasksFailureReason')}
                              </span>
                              <div className="wrap-break-word text-xs text-foreground">
                                {run.error ? (
                                  <StaticMarkdownContent
                                    content={extractUserFacingErrorMessage(run.error)}
                                    className={compactMarkdownClass('destructive')}
                                  />
                                ) : (
                                  <span className="text-destructive">-</span>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-2 pt-1">
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                onClick={() => void scheduledTaskService.runManually(run.taskId)}
                                className="gap-1"
                              >
                                <Play className="size-3.5" strokeWidth={1.75} />
                                <span>{i18nService.t('scheduledTasksRun')}</span>
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {hasMore && (
              <div className="pt-4">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleLoadMore}
                  className="w-full"
                >
                  {i18nService.t('scheduledTasksLoadMore')}
                </Button>
              </div>
            )}
          </div>
        )}
      </ScrollArea>

      {viewingRun && viewingRun.sessionId && (
        <RunSessionModal
          sessionId={viewingRun.sessionId}
          title={viewingRun.taskName}
          onClose={() => setViewingRun(null)}
        />
      )}
    </aside>
  );
};

export default AllRunsHistory;
