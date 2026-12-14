import {
  WorkbenchApprovalDecision,
  WorkbenchArtifactVerificationStatus,
  WorkbenchRunEventType,
  type WorkbenchJsonObject,
  type WorkbenchRun,
  type WorkbenchTaskDetail,
} from '../../../../../shared/workbenchTask';
import { artifactKindLabel, decisionLabel, eventLabel } from '../utils';
import { buildTimelineChapters, formatDuration, type TimelineEntry } from './timelineModel';

export type StageCueTone = 'neutral' | 'primary' | 'success' | 'warning' | 'destructive';

export interface StageCue {
  index: number;
  cueNumber: string;
  id: string;
  entry: TimelineEntry;
  run: WorkbenchRun;
  actNumber: number;
  createdAt: number;
  deltaLabel: string;
  title: string;
  subtitle: string | null;
  tone: StageCueTone;
}

export interface StageAct {
  run: WorkbenchRun;
  actNumber: number;
  durationLabel: string | null;
  cues: StageCue[];
}

export interface StageTelemetry {
  totalDuration: string;
  runCount: number;
  eventCount: number;
  approvalCount: number;
  artifactCount: number;
  cueCount: number;
}

export interface TrajectoryStageModel {
  acts: StageAct[];
  cues: StageCue[];
  telemetry: StageTelemetry;
  defaultCueIndex: number;
}

const HIGHLIGHT_KEYS = [
  'toolName',
  'tool',
  'path',
  'filePath',
  'command',
  'name',
  'reason',
  'message',
];

export const formatCueNumber = (index: number): string => String(index + 1).padStart(2, '0');

const formatRelativeDelta = (originMs: number, targetMs: number): string => {
  const deltaMs = Math.max(0, targetMs - originMs);
  if (deltaMs < 10_000) {
    return `+${(deltaMs / 1000).toFixed(1)}s`;
  }
  const totalSeconds = Math.round(deltaMs / 1000);
  if (totalSeconds < 60) return `+${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `+${minutes}m ${String(seconds).padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  return `+${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
};

export const extractPayloadHighlight = (payload: WorkbenchJsonObject): string | null => {
  for (const key of HIGHLIGHT_KEYS) {
    const value = payload[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
};

const getEntryTone = (entry: TimelineEntry): StageCueTone => {
  switch (entry.kind) {
    case 'event': {
      switch (entry.event.type) {
        case WorkbenchRunEventType.RunFailed:
        case WorkbenchRunEventType.HarnessFailure:
          return 'destructive';
        case WorkbenchRunEventType.RunCancelled:
        case WorkbenchRunEventType.RunInterrupted:
        case WorkbenchRunEventType.ApprovalRequested:
          return 'warning';
        case WorkbenchRunEventType.RunSettled:
        case WorkbenchRunEventType.ApprovalResolved:
          return 'success';
        default:
          return 'neutral';
      }
    }
    case 'eventCluster':
      return entry.type === WorkbenchRunEventType.HarnessFailure ? 'destructive' : 'neutral';
    case 'approval': {
      switch (entry.approval.decision) {
        case WorkbenchApprovalDecision.Approved:
          return 'success';
        case WorkbenchApprovalDecision.Denied:
        case WorkbenchApprovalDecision.Expired:
          return 'destructive';
        default:
          return 'warning';
      }
    }
    case 'artifact':
      return entry.artifact.verificationStatus === WorkbenchArtifactVerificationStatus.Failed
        ? 'destructive'
        : 'primary';
  }
};

const getEntryTitle = (entry: TimelineEntry): string => {
  switch (entry.kind) {
    case 'event':
      return eventLabel(entry.event.type);
    case 'eventCluster':
      return eventLabel(entry.type);
    case 'approval':
      return entry.approval.toolName;
    case 'artifact':
      return entry.artifact.reference;
  }
};

const getEntrySubtitle = (entry: TimelineEntry): string | null => {
  switch (entry.kind) {
    case 'event':
      return extractPayloadHighlight(entry.event.payload);
    case 'eventCluster':
      return `×${entry.events.length}`;
    case 'approval':
      return decisionLabel(entry.approval.decision);
    case 'artifact':
      return artifactKindLabel(entry.artifact.kind);
  }
};

const computeTotalDuration = (detail: WorkbenchTaskDetail, cues: StageCue[]): string => {
  const fromTask = formatDuration(detail.task.createdAt, detail.task.endedAt);
  if (fromTask) return fromTask;

  const starts = detail.runs
    .map(run => run.startedAt ?? run.createdAt)
    .filter((value): value is number => value !== null);
  const ends = detail.runs
    .map(run => run.endedAt ?? run.updatedAt)
    .filter((value): value is number => value !== null);

  if (starts.length > 0 && ends.length > 0) {
    const earliest = Math.min(...starts);
    const latest = Math.max(...ends);
    return formatDuration(earliest, latest) ?? '-';
  }
  if (cues.length >= 2) {
    return formatDuration(cues[0].createdAt, cues[cues.length - 1].createdAt) ?? '-';
  }
  return '-';
};

export function buildTrajectoryStageModel(detail: WorkbenchTaskDetail): TrajectoryStageModel {
  const chapters = buildTimelineChapters(detail);
  const allTimestamps = chapters.flatMap(chapter => chapter.entries.map(entry => entry.createdAt));
  const runStarts = chapters
    .map(chapter => chapter.run.startedAt ?? chapter.run.createdAt)
    .filter((value): value is number => value !== null);
  const originMs =
    allTimestamps.length > 0 || runStarts.length > 0
      ? Math.min(...allTimestamps, ...runStarts)
      : detail.task.createdAt;

  const cues: StageCue[] = [];
  const acts: StageAct[] = chapters.map(chapter => {
    const actCues: StageCue[] = chapter.entries.map(entry => {
      const index = cues.length;
      const cue: StageCue = {
        index,
        cueNumber: formatCueNumber(index),
        id: entry.id,
        entry,
        run: chapter.run,
        actNumber: chapter.run.attempt,
        createdAt: entry.createdAt,
        deltaLabel: formatRelativeDelta(originMs, entry.createdAt),
        title: getEntryTitle(entry),
        subtitle: getEntrySubtitle(entry),
        tone: getEntryTone(entry),
      };
      cues.push(cue);
      return cue;
    });

    return {
      run: chapter.run,
      actNumber: chapter.run.attempt,
      durationLabel: formatDuration(chapter.run.startedAt, chapter.run.endedAt),
      cues: actCues,
    };
  });

  let defaultCueIndex = 0;
  if (detail.task.activeRunId) {
    const activeRunFirstCue = cues.findIndex(cue => cue.run.id === detail.task.activeRunId);
    if (activeRunFirstCue >= 0) {
      defaultCueIndex = activeRunFirstCue;
    }
  }

  return {
    acts,
    cues,
    telemetry: {
      totalDuration: computeTotalDuration(detail, cues),
      runCount: detail.runs.length,
      eventCount: detail.events.length,
      approvalCount: detail.approvals.length,
      artifactCount: detail.artifacts.length,
      cueCount: cues.length,
    },
    defaultCueIndex,
  };
}
