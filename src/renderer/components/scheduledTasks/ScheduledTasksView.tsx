import { Button } from '@shared/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@shared/components/ui/dialog';
import { Spinner } from '@shared/components/ui/spinner';
import { cn } from '@shared/lib/utils';
import { Layers, MessageCirclePlus, Plus } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import type { ScheduledTaskRunWithName } from '../../../scheduledTask/types';
import { i18nService } from '../../services/i18n';
import { scheduledTaskService } from '../../services/scheduledTask';
import { RootState } from '../../store';
import { setDraftPrompt } from '../../store/slices/coworkSlice';
import PageHeader from '../PageHeader';
import AllRunsHistory from './AllRunsHistory';
import { subscribeScheduledTaskCreateRequest } from './createRequest';
import DeleteConfirmModal from './DeleteConfirmModal';
import { computeNextRunAtMs } from './nextRun';
import TaskForm from './TaskForm';
import TaskList from './TaskList';
import TaskTemplateGallery, { type TaskTemplateValues } from './TaskTemplateGallery';
import { formatNextRunRelative } from './utils';

const EMPTY_ALL_RUNS: ScheduledTaskRunWithName[] = [];
const CLOCK_TICK_MS = 30_000;

interface ScheduledTasksViewProps {
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  updateBadge?: React.ReactNode;
}

const ScheduledTasksView: React.FC<ScheduledTasksViewProps> = ({
  isSidebarCollapsed,
  onToggleSidebar,
  onNewChat,
  updateBadge,
}) => {
  const dispatch = useDispatch();
  const tasks = useSelector((state: RootState) => state.scheduledTask.tasks);
  const allRuns = useSelector((state: RootState) => state.scheduledTask.allRuns ?? EMPTY_ALL_RUNS);
  const [initialDataLoaded, setInitialDataLoaded] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [templateShelfOpen, setTemplateShelfOpen] = useState(false);
  const [deleteTaskInfo, setDeleteTaskInfo] = useState<{ id: string; name: string } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Create-task modal (template-prefilled or blank custom)
  const [createOpen, setCreateOpen] = useState(false);
  const [createPrefill, setCreatePrefill] = useState<TaskTemplateValues | undefined>();
  const [createWorkspaceId, setCreateWorkspaceId] = useState<string | undefined>();
  const [createFormKey, setCreateFormKey] = useState(0);

  // The list's edit action owns the only per-task modal. Detail views are intentionally omitted.
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const editingTask = editingTaskId ? (tasks.find(t => t.id === editingTaskId) ?? null) : null;
  const selectedTask = selectedTaskId ? (tasks.find(t => t.id === selectedTaskId) ?? null) : null;

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const handleRequestDelete = useCallback((taskId: string, taskName: string) => {
    setDeleteTaskInfo({ id: taskId, name: taskName });
  }, []);

  const handleRequestEdit = useCallback((taskId: string) => {
    setEditingTaskId(taskId);
  }, []);

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTaskInfo) return;
    const taskId = deleteTaskInfo.id;
    setDeleteTaskInfo(null);
    await scheduledTaskService.deleteTask(taskId);
    if (editingTaskId === taskId) {
      setEditingTaskId(null);
    }
    if (selectedTaskId === taskId) {
      setSelectedTaskId(null);
    }
  }, [deleteTaskInfo, editingTaskId, selectedTaskId]);

  const handleCancelDelete = useCallback(() => {
    setDeleteTaskInfo(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadTasks = scheduledTaskService.isInitialized
      ? scheduledTaskService.loadTasks()
      : scheduledTaskService.init();

    void loadTasks.finally(() => {
      if (!cancelled) {
        setInitialDataLoaded(true);
      }
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const openCreateModal = useCallback((prefill?: TaskTemplateValues, workspaceId?: string) => {
    setCreatePrefill(prefill);
    setCreateWorkspaceId(workspaceId);
    setCreateFormKey(k => k + 1);
    setCreateOpen(true);
  }, []);

  // The sidebar's folder action asks for this dialog. While this view is mounted
  // the subscription delivers requests directly; a request parked before it
  // mounted is flushed on subscribe, so both orders behave the same.
  useEffect(
    () =>
      subscribeScheduledTaskCreateRequest(request => {
        openCreateModal(undefined, request.workspaceId);
      }),
    [openCreateModal],
  );

  const handleCreateSaved = useCallback(() => {
    setCreateOpen(false);
    setCreatePrefill(undefined);
    setTemplateShelfOpen(false);
  }, []);

  const handleCreateByChat = useCallback(() => {
    dispatch(
      setDraftPrompt({
        sessionId: '__home__',
        draft: i18nService.t('scheduledTasksCreateByChatPrompt'),
      }),
    );
    onNewChat?.();
  }, [dispatch, onNewChat]);

  const pulseMetrics = useMemo(() => {
    const activeTasks = tasks.filter(t => t.enabled);
    let earliest: { taskName: string; nextRunAtMs: number; label: string } | null = null;

    for (const task of activeTasks) {
      const nextAt = computeNextRunAtMs(task.schedule, nowMs);
      if (nextAt === null) continue;
      if (earliest === null || nextAt < earliest.nextRunAtMs) {
        const label = formatNextRunRelative(nextAt);
        if (label) {
          earliest = { taskName: task.name, nextRunAtMs: nextAt, label };
        }
      }
    }

    const completedRuns = allRuns.filter(r => r.status === 'success' || r.status === 'error');
    const okRuns = completedRuns.filter(r => r.status === 'success').length;

    return {
      activeCount: activeTasks.length,
      totalCount: tasks.length,
      earliest,
      okRuns,
      completedCount: completedRuns.length,
    };
  }, [allRuns, nowMs, tasks]);

  if (!initialDataLoaded) {
    return (
      <div className="flex h-full items-center justify-center bg-background">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          <span>{i18nService.t('scheduledTasksLoading')}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-background">
      <PageHeader
        title={i18nService.t('scheduledTasksTitle')}
        isSidebarCollapsed={isSidebarCollapsed}
        onToggleSidebar={onToggleSidebar}
        onNewChat={onNewChat}
        updateBadge={updateBadge}
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleCreateByChat}
            className="gap-1.5"
            aria-label={i18nService.t('scheduledTasksCreateByChat')}
          >
            <MessageCirclePlus className="size-4" strokeWidth={1.75} />
            <span className="hidden xl:inline">{i18nService.t('scheduledTasksCreateByChat')}</span>
          </Button>
        }
      />

      {/* Top single-row Dispatch Pulse Strip */}
      <div
        role="status"
        className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border bg-background px-4 py-1.5 text-xs text-muted-foreground"
      >
        <span
          aria-hidden="true"
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            pulseMetrics.activeCount > 0 ? 'bg-primary' : 'bg-input',
          )}
        />
        <span className="tabular-nums">
          <strong className="font-semibold text-foreground">{pulseMetrics.activeCount}</strong>
          <span>/{pulseMetrics.totalCount} </span>
          <span>{i18nService.t('scheduledTasksEnabled')}</span>
        </span>

        <span aria-hidden="true">·</span>

        <span className="flex min-w-0 items-center gap-1">
          <span>{i18nService.t('scheduledTasksNextRun')}:</span>
          {pulseMetrics.earliest ? (
            <>
              <strong className="font-mono font-semibold text-foreground tabular-nums">
                {pulseMetrics.earliest.label}
              </strong>
              <span className="max-w-44 truncate">({pulseMetrics.earliest.taskName})</span>
            </>
          ) : (
            <span>{i18nService.t('scheduledTasksNone')}</span>
          )}
        </span>

        {pulseMetrics.completedCount > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              <strong className="font-mono font-semibold text-foreground">
                {pulseMetrics.okRuns}/{pulseMetrics.completedCount}
              </strong>{' '}
              <span>{i18nService.t('scheduledTasksStatusSuccess')}</span>
            </span>
          </>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-pressed={templateShelfOpen}
            onClick={() => setTemplateShelfOpen(open => !open)}
            className="gap-1.5"
          >
            <Layers className="size-3.5" strokeWidth={1.75} />
            <span>{i18nService.t('taskTemplateSectionTitle')}</span>
          </Button>
          <Button
            type="button"
            size="xs"
            onClick={() => openCreateModal()}
            className="gap-1.5"
            aria-label={i18nService.t('scheduledTasksNewTask')}
          >
            <Plus className="size-3.5" strokeWidth={1.75} />
            <span>{i18nService.t('scheduledTasksNewTask')}</span>
          </Button>
        </div>
      </div>

      {/* Collapsible inline Template Gallery shelf */}
      {templateShelfOpen && (
        <TaskTemplateGallery
          onSelectTemplate={values => openCreateModal(values)}
          onCustom={() => openCreateModal(undefined)}
          onClose={() => setTemplateShelfOpen(false)}
        />
      )}

      {/* Main split workspace: Left 56% Schedule Dispatch List + Right 44% Live Run Timeline */}
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[56%_minmax(0,1fr)]">
        <TaskList
          selectedTaskId={selectedTaskId}
          onSelectTask={setSelectedTaskId}
          onRequestDelete={handleRequestDelete}
          onRequestEdit={handleRequestEdit}
          onCreateTask={() => openCreateModal(undefined)}
          onCreateByChat={handleCreateByChat}
          onSelectTemplate={values => openCreateModal(values)}
          nowMs={nowMs}
        />

        <AllRunsHistory
          task={selectedTask ?? undefined}
          onClearTask={selectedTask ? () => setSelectedTaskId(null) : undefined}
        />
      </div>

      {/* Create-task modal */}
      <Dialog
        open={createOpen}
        onOpenChange={open => {
          setCreateOpen(open);
          if (!open) {
            setCreatePrefill(undefined);
            setCreateWorkspaceId(undefined);
            setCreateFormKey(key => key + 1);
          }
        }}
      >
        <DialogContent className="theme-control-sizing-4 flex max-h-[85vh] flex-col gap-0 overflow-hidden sm:max-w-2xl">
          <DialogHeader className="shrink-0 px-6 pt-6 pr-12 pb-2">
            <DialogTitle>{i18nService.t('scheduledTasksNewTask')}</DialogTitle>
            <DialogDescription className="sr-only">
              {i18nService.t('scheduledTasksNewTask')}
            </DialogDescription>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col px-6 pb-4">
            <TaskForm
              key={createFormKey}
              mode="create"
              prefill={createPrefill}
              initialWorkspaceId={createWorkspaceId}
              onCancel={() => setCreateOpen(false)}
              onSaved={handleCreateSaved}
              onDirtyChange={() => {}}
            />
          </div>
        </DialogContent>
      </Dialog>

      {/* Task edit modal */}
      <Dialog
        open={editingTask !== null}
        onOpenChange={open => {
          if (!open) {
            setEditingTaskId(null);
          }
        }}
      >
        <DialogContent className="theme-control-sizing-4 flex max-h-[85vh] flex-col gap-0 overflow-hidden sm:max-w-2xl">
          <DialogHeader className="shrink-0 px-6 pt-6 pr-12 pb-2">
            <DialogTitle>{editingTask?.name ?? i18nService.t('scheduledTasksTitle')}</DialogTitle>
            <DialogDescription className="sr-only">{editingTask?.name ?? ''}</DialogDescription>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col px-6 pb-4">
            {editingTask && (
              <TaskForm
                mode="edit"
                task={editingTask}
                onCancel={() => setEditingTaskId(null)}
                onSaved={() => setEditingTaskId(null)}
                onDirtyChange={() => {}}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation modal */}
      {deleteTaskInfo && (
        <DeleteConfirmModal
          taskName={deleteTaskInfo.name}
          onConfirm={handleConfirmDelete}
          onCancel={handleCancelDelete}
        />
      )}
    </div>
  );
};

export default ScheduledTasksView;
