import type Database from 'better-sqlite3';
import type { SqliteScheduledTaskStore } from '../../scheduledTask/sqliteScheduledTaskStore';
import type { ActivityService } from '../activity/activityService';
import { interruptPendingCompanionReplies } from '../companion/chatPersistence';
import { type CoworkMessageStore, interruptedToolResult } from '../coworkStore/messageStore';
import { t } from '../i18n';
import type { WorkbenchTaskService } from '../workbenchTask/taskService';

export function recoverInterruptedWork(
  db: Database.Database,
  workbench: Pick<WorkbenchTaskService, 'recoverInterruptedRuns'>,
  scheduled: Pick<SqliteScheduledTaskStore, 'recoverInterruptedRuns'>,
  activity: Pick<ActivityService, 'pruneExpired' | 'recoverInterruptedRuns'>,
  _coding?: unknown,
  messages?: Pick<CoworkMessageStore, 'listOpenToolUseIds' | 'addMessage'>,
) {
  return db.transaction(() => {
    const companionReplies = interruptPendingCompanionReplies(db);
    const runs = workbench.recoverInterruptedRuns((sessionId, startedAt) => {
      if (!messages) return;
      for (const id of messages.listOpenToolUseIds(sessionId, startedAt)) {
        messages.addMessage(
          sessionId,
          interruptedToolResult(id, t('coworkToolInterruptedByRestart')),
        );
      }
    });
    const scheduledRuns = scheduled.recoverInterruptedRuns();
    const prunedActivity = activity.pruneExpired();
    const activityRuns = activity.recoverInterruptedRuns();
    return { runs, companionReplies, scheduledRuns, activityRuns, prunedActivity };
  })();
}
