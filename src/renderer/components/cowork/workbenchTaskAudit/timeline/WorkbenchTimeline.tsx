import type { WorkbenchTaskDetail } from '../../../../../shared/workbenchTask';
import { i18nService } from '../../../../services/i18n';
import type { TrajectoryStageModel } from './stageModel';
import { TrajectoryCueRail } from './TrajectoryCueRail';
import { TrajectoryFilmstrip } from './TrajectoryFilmstrip';
import { TrajectorySpotlightStage } from './TrajectorySpotlightStage';

interface WorkbenchTimelineProps {
  detail: WorkbenchTaskDetail;
  stageModel: TrajectoryStageModel;
  activeCueIndex: number;
  onSelectCue: (index: number) => void;
  onToggleReplay: () => void;
}

export function WorkbenchTimeline({
  detail,
  stageModel,
  activeCueIndex,
  onSelectCue,
  onToggleReplay,
}: WorkbenchTimelineProps) {
  const { acts, cues } = stageModel;

  if (acts.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <p className="text-sm text-muted-foreground">{i18nService.t('workbenchTaskNoRuns')}</p>
      </div>
    );
  }

  const activeCue = cues[activeCueIndex] ?? null;
  const fallbackRun = acts[acts.length - 1]?.run ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TrajectoryFilmstrip
        acts={acts}
        cues={cues}
        activeCueIndex={activeCueIndex}
        onSelectCue={onSelectCue}
        onToggleReplay={onToggleReplay}
      />

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <TrajectoryCueRail
          acts={acts}
          totalCues={cues.length}
          activeCueIndex={activeCueIndex}
          onSelectCue={onSelectCue}
          onToggleReplay={onToggleReplay}
        />

        <TrajectorySpotlightStage
          cue={activeCue}
          totalCues={cues.length}
          runs={detail.runs}
          fallbackRun={fallbackRun}
          onSelectCue={onSelectCue}
        />
      </div>
    </div>
  );
}
