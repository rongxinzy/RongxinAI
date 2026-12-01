import { Alert, AlertDescription, AlertTitle } from '@shared/components/ui/alert';
import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { Spinner } from '@shared/components/ui/spinner';
import { Switch } from '@shared/components/ui/switch';
import { cn } from '@shared/lib/utils';
import {
  CalendarClock,
  CircleAlert,
  Folder,
  MessageCirclePlus,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';

import type { ScheduledTask, ScheduledTaskRun } from '../../../scheduledTask/types';
import { i18nService } from '../../services/i18n';
import { scheduledTaskService } from '../../services/scheduledTask';
import { RootState } from '../../store';
import { getLastPathSegment } from '../../utils/path';
import { computeNextRunAtMs } from './nextRun';
import { TASK_TEMPLATES, type TaskTemplateValues } from './TaskTemplateGallery';
import {
  formatDuration,
  formatNextRunRelative,
  formatScheduleLabel,
  getStatusTextClass,
} from './utils';

const SPARKLINE_SLOTS = 7;
const DELIVERY_RECHECK_DELAYS_MS = [3000, 10000];
const EMPTY_RUNS: ScheduledTaskRun[] = [];

type SparkStatus = ScheduledTaskRun['status'] | null;

function computeTaskSparkline(
  taskId: string,
  perTaskRuns: ScheduledTaskRun[],
  allRuns: ScheduledTaskRun[],
): { dots: SparkStatus[]; okCount: number; recordedCount: number } {
  const byId = new Map<string, ScheduledTaskRun>();
  for (const run of allRuns) {
    if (run.taskId === taskId) {
      byId.set(run.id, run);
    }
  }
  for (const run of perTaskRuns) {
    byId.set(run.id, run);
  }

  const recent = Array.from(byId.values())
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .slice(0, SPARKLINE_SLOTS)
    .reverse();

  const okCount = recent.filter(r => r.status === 'success').length;
  const paddingCount = Math.max(0, SPARKLINE_SLOTS - recent.length);
  const dots: SparkStatus[] = [
    ...Array<SparkStatus>(paddingCount).fill(null),
    ...recent.map(r => r.status),
  ];

  return { dots, okCount, recordedCount: recent.length };
}

function getSparkDotClass(status: SparkStatus): string {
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

/**
 * Last notification failure of a task, or null.
 *
 * A Run can succeed while its push silently fails, and the run history shows
 * no delivery column, so the task row has to report it.
 */
function useDeliveryFailure(task: ScheduledTask): string | null {
  const deliverable = task.delivery.mode === 'announce' && Boolean(task.delivery.channel);
  const lastRunAtMs = task.state.lastRunAtMs;
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (!deliverable) {
      setFailure(null);
      return;
    }
    let cancelled = false;
    const check = () => {
      void scheduledTaskService.preflight(task.id).then(result => {
        if (cancelled) return;
        const latest = result?.latestDelivery;
        setFailure(latest && latest.status === 'error' ? latest.error || '' : null);
      });
    };
    check();
    // The finished Run is published before the channel round trip persists its
    // Delivery, so re-check while that call is still in flight.
    const timers = DELIVERY_RECHECK_DELAYS_MS.map(delay => setTimeout(check, delay));
    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
    };
  }, [deliverable, lastRunAtMs, task.id]);

  return failure;
}

// ── TaskListItem ──

interface TaskListItemProps {
  task: ScheduledTask;
  isSelected: boolean;
  nowMs: number;
  onSelect: (taskId: string) => void;
  onRequestDelete: (taskId: string, taskName: string) => void;
  onRequestEdit: (taskId: string) => void;
}

const TaskListItem: React.FC<TaskListItemProps> = ({
  task,
  isSelected,
  nowMs,
  onSelect,
  onRequestDelete,
  onRequestEdit,
}) => {
  const isRunning = task.state.runningAtMs !== null;
  const nextRunLabel = task.enabled
    ? formatNextRunRelative(computeNextRunAtMs(task.schedule, nowMs))
    : null;
  const deliveryFailure = useDeliveryFailure(task);

  const workspaces = useSelector((state: RootState) => state.workspace.workspaces);
  const allRuns = useSelector((state: RootState) => state.scheduledTask.allRuns);
  const perTaskRuns = useSelector(
    (state: RootState) => state.scheduledTask.runs[task.id] ?? EMPTY_RUNS,
  );

  const sparkline = useMemo(
    () => computeTaskSparkline(task.id, perTaskRuns, allRuns),
    [allRuns, perTaskRuns, task.id],
  );

  const workspace = task.workspaceId ? workspaces.find(w => w.id === task.workspaceId) : undefined;
  const workspaceName = workspace
    ? getLastPathSegment(workspace.path) || workspace.name
    : undefined;

  const scheduleLabel = formatScheduleLabel(task.schedule);
  const rawCron = task.schedule.kind === 'cron' ? task.schedule.expr : null;
  const sparkTitle =
    sparkline.recordedCount > 0
      ? `${sparkline.okCount}/${sparkline.recordedCount} ${i18nService.t('scheduledTasksStatusSuccess')}`
      : i18nService.t('scheduledTasksNoRuns');

  return (
    <div
      data-selected={isSelected ? 'true' : undefined}
      data-paused={!task.enabled ? 'true' : undefined}
      className={cn(
        'group flex items-center gap-3 border-b border-border px-4 py-3 transition-colors hover:bg-accent',
        isSelected && 'bg-sidebar-accent hover:bg-sidebar-accent',
      )}
    >
      <div className="shrink-0">
        <Switch
          checked={task.enabled}
          aria-label={`${task.enabled ? i18nService.t('scheduledTasksEnabled') : i18nService.t('scheduledTasksDisabled')}: ${task.name}`}
          onCheckedChange={(checked: boolean) => {
            void scheduledTaskService.toggleTask(task.id, checked);
          }}
        />
      </div>

      <button
        type="button"
        aria-pressed={isSelected}
        onClick={() => onSelect(task.id)}
        className={cn(
          'flex min-w-0 flex-1 flex-col gap-1 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          !task.enabled && 'opacity-60',
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium text-foreground">{task.name}</span>

          {isRunning && <Spinner className="size-3.5 shrink-0 text-primary" />}

          {workspaceName && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-surface px-1.5 py-0.5 text-xs text-muted-foreground">
              <Folder className="size-3" strokeWidth={1.75} />
              <span className="max-w-28 truncate">{workspaceName}</span>
            </span>
          )}

          {deliveryFailure !== null && (
            <Badge
              variant="outline"
              className={cn('shrink-0', getStatusTextClass('error'))}
              title={deliveryFailure || i18nService.t('scheduledTasksDeliveryFailed')}
            >
              {i18nService.t('scheduledTasksDeliveryFailed')}
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
          <span>{scheduleLabel}</span>
          {rawCron && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{rawCron}</span>
            </>
          )}
          {nextRunLabel && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{nextRunLabel}</span>
            </>
          )}
          {task.state.lastDurationMs !== null && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {formatDuration(task.state.lastDurationMs)}
              </span>
            </>
          )}
        </div>
      </button>

      <div className="flex shrink-0 items-center gap-2.5">
        <div
          className="hidden items-center gap-1 px-1 sm:inline-flex"
          title={sparkTitle}
          aria-label={sparkTitle}
        >
          {sparkline.dots.map((status, idx) => (
            <span key={idx} className={cn('size-1.5 rounded-full', getSparkDotClass(status))} />
          ))}
        </div>

        <div className="flex items-center gap-1 opacity-75 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={isRunning}
            onClick={() => void scheduledTaskService.runManually(task.id)}
            className="gap-1"
            aria-label={`${i18nService.t('scheduledTasksRun')}: ${task.name}`}
            title={i18nService.t('scheduledTasksRun')}
          >
            <Play className="size-3.5" strokeWidth={1.75} />
            <span className="hidden xl:inline">{i18nService.t('scheduledTasksRun')}</span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => onRequestEdit(task.id)}
            aria-label={`${i18nService.t('scheduledTasksEdit')}: ${task.name}`}
            title={i18nService.t('scheduledTasksEdit')}
          >
            <Pencil className="size-4" strokeWidth={1.75} />
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => onRequestDelete(task.id, task.name)}
            aria-label={`${i18nService.t('scheduledTasksDelete')}: ${task.name}`}
            title={i18nService.t('scheduledTasksDelete')}
          >
            <Trash2 className="size-4" strokeWidth={1.75} />
          </Button>
        </div>
      </div>
    </div>
  );
};

// ── TaskList ──

interface TaskListProps {
  selectedTaskId?: string | null;
  onSelectTask?: (taskId: string | null) => void;
  onRequestDelete: (taskId: string, taskName: string) => void;
  onRequestEdit: (taskId: string) => void;
  onCreateTask?: () => void;
  onCreateByChat?: () => void;
  onSelectTemplate?: (values: TaskTemplateValues) => void;
  nowMs?: number;
}

const TaskList: React.FC<TaskListProps> = ({
  selectedTaskId = null,
  onSelectTask,
  onRequestDelete,
  onRequestEdit,
  onCreateTask,
  onCreateByChat,
  onSelectTemplate,
  nowMs = Date.now(),
}) => {
  const tasks = useSelector((state: RootState) => state.scheduledTask.tasks);
  const loading = useSelector((state: RootState) => state.scheduledTask.loading);
  const listError = useSelector((state: RootState) => state.scheduledTask.listError);

  const handleToggleSelect = (taskId: string) => {
    onSelectTask?.(selectedTaskId === taskId ? null : taskId);
  };

  return (
    <section
      aria-label={i18nService.t('scheduledTasksTabTasks')}
      className="flex min-h-0 flex-col overflow-hidden border-b border-border lg:border-r lg:border-b-0"
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-4">
        <span className="text-xs font-semibold text-muted-foreground tabular-nums">
          {i18nService.t('scheduledTasksTabTasks')} ({tasks.length})
        </span>
        {selectedTaskId && (
          <Button type="button" variant="ghost" size="xs" onClick={() => onSelectTask?.(null)}>
            {i18nService.t('scheduledTasksFilterClear')}
          </Button>
        )}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        {loading && tasks.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            <Spinner />
            <span>{i18nService.t('loading')}</span>
          </div>
        ) : (
          <>
            {listError && (
              <div className="p-4">
                <Alert variant="destructive">
                  <CircleAlert className="size-4" strokeWidth={1.75} />
                  <AlertTitle>{i18nService.t('scheduledTasksLoadFailed')}</AlertTitle>
                  <AlertDescription className="flex flex-col items-start gap-2">
                    <span>{listError}</span>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void scheduledTaskService.loadTasks()}
                      className="gap-1.5"
                    >
                      <RefreshCw className="size-4" strokeWidth={1.75} />
                      {i18nService.t('tryAgain')}
                    </Button>
                  </AlertDescription>
                </Alert>
              </div>
            )}

            {tasks.length === 0 && !listError ? (
              <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                <div className="mb-3 flex size-10 items-center justify-center rounded-xl bg-surface text-muted-foreground">
                  <CalendarClock className="size-5" strokeWidth={1.75} />
                </div>
                <h3 className="mb-1 text-base font-semibold text-foreground">
                  {i18nService.t('scheduledTasksEmptyState')}
                </h3>
                <p className="mb-5 max-w-md text-sm text-muted-foreground">
                  {i18nService.t('scheduledTasksEmptyHint')}
                </p>

                <div className="mb-8 flex flex-wrap items-center justify-center gap-2">
                  {onCreateTask && (
                    <Button type="button" size="sm" onClick={onCreateTask} className="gap-1.5">
                      <Plus className="size-4" strokeWidth={1.75} />
                      <span>{i18nService.t('scheduledTasksNewTask')}</span>
                    </Button>
                  )}
                  {onCreateByChat && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={onCreateByChat}
                      className="gap-1.5"
                    >
                      <MessageCirclePlus className="size-4" strokeWidth={1.75} />
                      <span>{i18nService.t('scheduledTasksCreateByChat')}</span>
                    </Button>
                  )}
                </div>

                {onSelectTemplate && (
                  <div className="w-full max-w-xl border-t border-border pt-6 text-left">
                    <h4 className="mb-3 text-xs font-medium text-muted-foreground">
                      {i18nService.t('taskTemplateSectionTitle')}
                    </h4>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {TASK_TEMPLATES.map(tpl => (
                        <button
                          type="button"
                          key={tpl.id}
                          onClick={() =>
                            onSelectTemplate({
                              name: i18nService.t(
                                tpl.nameKey as Parameters<typeof i18nService.t>[0],
                              ),
                              description: i18nService.t(
                                tpl.descKey as Parameters<typeof i18nService.t>[0],
                              ),
                              schedule: tpl.schedule,
                              promptText: i18nService.t(
                                tpl.promptTextKey as Parameters<typeof i18nService.t>[0],
                              ),
                            })
                          }
                          className="group flex flex-col justify-between rounded-lg border border-border bg-card p-3 text-left transition-colors hover:border-border-input hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <div className="mb-2 flex items-start gap-2.5">
                            <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-surface text-muted-foreground group-hover:text-foreground">
                              <tpl.icon className="size-4" strokeWidth={1.75} />
                            </div>
                            <div className="min-w-0">
                              <div className="truncate text-sm font-medium text-foreground">
                                {i18nService.t(tpl.nameKey as Parameters<typeof i18nService.t>[0])}
                              </div>
                              <div className="line-clamp-1 text-xs text-muted-foreground">
                                {i18nService.t(tpl.descKey as Parameters<typeof i18nService.t>[0])}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                            <span className="inline-flex items-center gap-1 truncate">
                              <CalendarClock className="size-3.5 shrink-0" strokeWidth={1.75} />
                              <span className="truncate">
                                {i18nService.t(
                                  tpl.scheduleLabelKey as Parameters<typeof i18nService.t>[0],
                                )}
                              </span>
                            </span>
                            <span className="shrink-0 font-mono tabular-nums">
                              {tpl.schedule.expr}
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div>
                {tasks.map(task => (
                  <TaskListItem
                    key={task.id}
                    task={task}
                    isSelected={selectedTaskId === task.id}
                    nowMs={nowMs}
                    onSelect={handleToggleSelect}
                    onRequestDelete={onRequestDelete}
                    onRequestEdit={onRequestEdit}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </ScrollArea>
    </section>
  );
};

export default TaskList;
