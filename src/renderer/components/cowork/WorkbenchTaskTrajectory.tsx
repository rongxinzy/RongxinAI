import { Button } from '@shared/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@shared/components/ui/empty';
import { Skeleton } from '@shared/components/ui/skeleton';
import { Activity } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDispatch } from 'react-redux';

import type { WorkbenchTask, WorkbenchTaskDetail } from '../../../shared/workbenchTask';
import { i18nService } from '../../services/i18n';
import { showAppErrorToast } from '../../services/toastNotification';
import type { AppDispatch } from '../../store';
import { setActiveArtifactProjection } from '../../store/slices/artifactSlice';
import { WorkbenchTaskAuditView } from './workbenchTaskAudit/WorkbenchTaskAuditView';
import { getProjectedRun } from './workbenchTaskAudit/utils';

interface WorkbenchTaskTrajectoryProps {
  sessionId?: string;
  active: boolean;
  loadingOverride?: boolean;
  onBackToConversation: () => void;
}

export function WorkbenchTaskTrajectory({
  sessionId,
  active,
  loadingOverride = false,
  onBackToConversation,
}: WorkbenchTaskTrajectoryProps) {
  const dispatch = useDispatch<AppDispatch>();
  const [detail, setDetail] = useState<WorkbenchTaskDetail | null>(null);
  const [auditDetail, setAuditDetail] = useState<WorkbenchTaskDetail | null>(null);
  const [taskHistory, setTaskHistory] = useState<WorkbenchTask[]>([]);
  const [initialLoading, setInitialLoading] = useState(Boolean(sessionId));
  const [auditLoading, setAuditLoading] = useState(false);
  const activeRef = useRef(active);
  const wasActiveRef = useRef(active);

  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  const applyDetail = useCallback(
    (nextDetail: WorkbenchTaskDetail | null) => {
      setDetail(nextDetail);
      setAuditDetail(current => {
        if (!nextDetail) return null;
        return !current || current.task.id === nextDetail.task.id ? nextDetail : current;
      });
      if (!sessionId) return;
      const projectedRun = getProjectedRun(nextDetail);
      dispatch(
        setActiveArtifactProjection({
          sessionId,
          taskId: nextDetail?.task.id ?? null,
          runId: projectedRun?.id ?? null,
        }),
      );
    },
    [dispatch, sessionId],
  );

  const loadCurrent = useCallback(async () => {
    if (!sessionId) return;
    try {
      const result = await window.electron.workbenchTask.getCurrent(sessionId);
      if (!result.success) throw new Error(result.error);
      applyDetail(result.detail ?? null);
    } catch (error) {
      console.error('[WorkbenchTask] Failed to load task audit detail:', error);
      showAppErrorToast(i18nService.t('workbenchTaskLoadFailed'));
    }
  }, [applyDetail, sessionId]);

  const loadTaskHistory = useCallback(async () => {
    if (!sessionId) return;
    setAuditLoading(true);
    try {
      const result = await window.electron.workbenchTask.listForSession(sessionId);
      if (!result.success) throw new Error(result.error);
      setTaskHistory(result.tasks ?? []);
    } catch (error) {
      console.error('[WorkbenchTask] Failed to load task audit history:', error);
      showAppErrorToast(i18nService.t('workbenchTaskHistoryLoadFailed'));
    } finally {
      setAuditLoading(false);
    }
  }, [sessionId]);

  const selectAuditTask = useCallback(async (taskId: string) => {
    setAuditLoading(true);
    try {
      const result = await window.electron.workbenchTask.getDetail(taskId);
      if (!result.success || !result.detail) throw new Error(result.error);
      setAuditDetail(result.detail);
    } catch (error) {
      console.error('[WorkbenchTask] Failed to load historical task detail:', error);
      showAppErrorToast(i18nService.t('workbenchTaskLoadFailed'));
    } finally {
      setAuditLoading(false);
    }
  }, []);

  useEffect(() => {
    applyDetail(null);
    setTaskHistory([]);
    if (!sessionId) {
      setInitialLoading(false);
      return;
    }

    setInitialLoading(true);
    let disposed = false;
    void loadCurrent().finally(() => {
      if (!disposed) setInitialLoading(false);
    });
    const unsubscribe = window.electron.workbenchTask.onChanged(event => {
      if (event.sessionId !== sessionId) return;
      void loadCurrent();
      if (activeRef.current) void loadTaskHistory();
    });
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [applyDetail, loadCurrent, loadTaskHistory, sessionId]);

  useEffect(() => {
    if (active) void loadTaskHistory();
  }, [active, loadTaskHistory]);

  useEffect(() => {
    if (active && !wasActiveRef.current) setAuditDetail(detail);
    wasActiveRef.current = active;
  }, [active, detail]);

  if (loadingOverride || initialLoading) return <WorkbenchTaskTrajectorySkeleton />;

  if (!detail || !auditDetail) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Activity />
          </EmptyMedia>
          <EmptyTitle>{i18nService.t('coworkTraceEmptyTitle')}</EmptyTitle>
          <EmptyDescription>{i18nService.t('coworkTraceEmptyDescription')}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" onClick={onBackToConversation}>
            {i18nService.t('coworkBackToConversation')}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  return (
    <WorkbenchTaskAuditView
      detail={auditDetail}
      tasks={taskHistory}
      loading={auditLoading}
      onSelectTask={taskId => void selectAuditTask(taskId)}
    />
  );
}

function WorkbenchTaskTrajectorySkeleton() {
  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background">
      <div className="flex flex-col gap-3 px-6 pt-5 pb-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Skeleton className="theme-scene-trajectory-loading size-2 rounded-full" />
            <Skeleton className="h-5 w-20" />
            <Skeleton className="h-4 w-32" />
          </div>
          <Skeleton className="h-8 w-24" />
        </div>
        <Skeleton className="h-6 w-2/3 max-w-2xl" />
      </div>
      <div className="flex items-center justify-between gap-3 border-y border-border bg-surface px-6 py-2.5">
        <div className="flex items-center gap-6">
          {[0, 1, 2, 3, 4].map(index => (
            <Skeleton key={index} className="h-4 w-16" />
          ))}
        </div>
        <Skeleton className="h-8 w-20" />
      </div>
      <div className="flex flex-col gap-2 border-b border-border px-6 py-3">
        <Skeleton className="h-3.5 w-48" />
        <div className="flex items-center gap-1.5">
          {[0, 1, 2, 3, 4, 5, 6, 7].map(index => (
            <Skeleton key={index} className="h-8 flex-1" />
          ))}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="flex flex-col gap-2 border-b border-border bg-surface p-4 lg:w-[36%] lg:max-w-md lg:border-r lg:border-b-0">
          {[0, 1, 2, 3, 4].map(index => (
            <Skeleton key={index} className="h-9 w-full" />
          ))}
        </div>
        <div className="flex flex-1 flex-col gap-4 p-6">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-6 w-1/2" />
          <Skeleton className="h-32 w-full rounded-xl" />
        </div>
      </div>
    </div>
  );
}
