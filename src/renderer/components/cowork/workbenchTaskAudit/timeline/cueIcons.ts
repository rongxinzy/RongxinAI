import {
  Activity,
  BookOpen,
  CircleAlert,
  CircleCheck,
  CircleOff,
  FileText,
  FlaskConical,
  Gauge,
  MessageSquare,
  Play,
  ShieldCheck,
  ShieldQuestion,
  ShieldX,
  Wrench,
  XCircle,
  Zap,
  type LucideIcon,
} from 'lucide-react';

import {
  WorkbenchApprovalDecision,
  WorkbenchArtifactKind,
  WorkbenchRunEventType,
} from '../../../../../shared/workbenchTask';
import type { TimelineEntry } from './timelineModel';

const eventIcons: Partial<Record<WorkbenchRunEventType, LucideIcon>> = {
  [WorkbenchRunEventType.RunStarted]: Play,
  [WorkbenchRunEventType.ToolRead]: BookOpen,
  [WorkbenchRunEventType.ApprovalRequested]: ShieldQuestion,
  [WorkbenchRunEventType.ApprovalResolved]: ShieldCheck,
  [WorkbenchRunEventType.ToolEffectStarted]: Zap,
  [WorkbenchRunEventType.ToolEffectFinished]: Wrench,
  [WorkbenchRunEventType.RunSettled]: CircleCheck,
  [WorkbenchRunEventType.RunCancelled]: CircleOff,
  [WorkbenchRunEventType.RunInterrupted]: CircleAlert,
  [WorkbenchRunEventType.RunFailed]: XCircle,
  [WorkbenchRunEventType.HarnessProfiled]: Gauge,
  [WorkbenchRunEventType.HarnessActivation]: Gauge,
  [WorkbenchRunEventType.HarnessFailure]: Gauge,
  [WorkbenchRunEventType.HarnessQualityMeasured]: Gauge,
};

const artifactIcons: Record<WorkbenchArtifactKind, LucideIcon> = {
  [WorkbenchArtifactKind.File]: FileText,
  [WorkbenchArtifactKind.MessageBlock]: MessageSquare,
  [WorkbenchArtifactKind.Evidence]: FlaskConical,
};

export function getEntryIcon(entry: TimelineEntry): LucideIcon {
  switch (entry.kind) {
    case 'event':
      return eventIcons[entry.event.type] ?? Activity;
    case 'eventCluster':
      return eventIcons[entry.type] ?? Activity;
    case 'approval': {
      if (entry.approval.decision === WorkbenchApprovalDecision.Approved) return ShieldCheck;
      if (
        entry.approval.decision === WorkbenchApprovalDecision.Denied ||
        entry.approval.decision === WorkbenchApprovalDecision.Expired
      ) {
        return ShieldX;
      }
      return ShieldQuestion;
    }
    case 'artifact':
      return artifactIcons[entry.artifact.kind] ?? FileText;
  }
}
