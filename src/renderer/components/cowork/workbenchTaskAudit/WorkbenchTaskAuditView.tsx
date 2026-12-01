import { useCallback, useEffect, useMemo, useState } from 'react';

import type { WorkbenchTask, WorkbenchTaskDetail } from '../../../../shared/workbenchTask';
import { normalizeError } from '../../../services/errorNormalization';
import { i18nService } from '../../../services/i18n';
import { showAppErrorToast, showAppSuccessToast } from '../../../services/toastNotification';
import { REPLAY_STEP_INTERVAL_MS } from './constants';
import { buildTrajectoryStageModel } from './timeline/stageModel';
import { WorkbenchTimeline } from './timeline/WorkbenchTimeline';
import { TrajectoryStageHeader } from './TrajectoryStageHeader';

interface WorkbenchTaskAuditViewProps {
  detail: WorkbenchTaskDetail;
  tasks: WorkbenchTask[];
  loading: boolean;
  onSelectTask: (taskId: string) => void;
}

export function WorkbenchTaskAuditView({
  detail,
  tasks,
  loading,
  onSelectTask,
}: WorkbenchTaskAuditViewProps) {
  const task = detail.task;
  const stageModel = useMemo(() => buildTrajectoryStageModel(detail), [detail]);
  const [exporting, setExporting] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(stageModel.defaultCueIndex);
  const [replaying, setReplaying] = useState(false);

  useEffect(() => {
    setSelectedIndex(stageModel.defaultCueIndex);
    setReplaying(false);
  }, [task.id, stageModel.defaultCueIndex]);

  const maxIndex = Math.max(0, stageModel.cues.length - 1);
  const activeCueIndex = Math.min(selectedIndex, maxIndex);

  useEffect(() => {
    if (!replaying) return;
    if (stageModel.cues.length <= 1) {
      setReplaying(false);
      return;
    }
    const timer = window.setInterval(() => {
      setSelectedIndex(current => {
        if (current >= maxIndex) {
          setReplaying(false);
          return maxIndex;
        }
        return current + 1;
      });
    }, REPLAY_STEP_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [maxIndex, replaying, stageModel.cues.length]);

  const handleSelectCue = useCallback(
    (index: number) => {
      setReplaying(false);
      setSelectedIndex(Math.max(0, Math.min(maxIndex, index)));
    },
    [maxIndex],
  );

  const handleToggleReplay = useCallback(() => {
    if (stageModel.cues.length <= 1) return;
    setReplaying(current => {
      if (!current && activeCueIndex >= maxIndex) {
        setSelectedIndex(0);
      }
      return !current;
    });
  }, [activeCueIndex, maxIndex, stageModel.cues.length]);

  const exportAudit = async () => {
    setExporting(true);
    try {
      const result = await window.electron.workbenchTask.exportAudit(task.id);
      if (!result.success) {
        showAppErrorToast(
          i18nService
            .t('workbenchTaskExportFailed')
            .replace('{error}', normalizeError(result.error || i18nService.t('unknownError'))),
        );
      } else if (!result.canceled) {
        showAppSuccessToast(i18nService.t('workbenchTaskExported'));
      }
    } catch (error) {
      showAppErrorToast(
        i18nService.t('workbenchTaskExportFailed').replace('{error}', normalizeError(error)),
      );
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background">
      <TrajectoryStageHeader
        task={task}
        tasks={tasks}
        loading={loading}
        exporting={exporting}
        telemetry={stageModel.telemetry}
        activeCueIndex={activeCueIndex}
        replaying={replaying}
        goalClassName="max-w-4xl"
        onSelectTask={onSelectTask}
        onExportAudit={() => void exportAudit()}
        onToggleReplay={handleToggleReplay}
      />

      <WorkbenchTimeline
        detail={detail}
        stageModel={stageModel}
        activeCueIndex={activeCueIndex}
        onSelectCue={handleSelectCue}
        onToggleReplay={handleToggleReplay}
      />
    </div>
  );
}
