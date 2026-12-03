import { CoworkSessionStatusValue, type CoworkSessionSummary } from '../../types/cowork';
import { AgentSidebarIndicator } from './constants';

/**
 * A session shows the running indicator only while its Pi event stream is
 * registered as live. Persisted status is historical and may be stale.
 */
const isSessionExecuting = (
  session: CoworkSessionSummary,
  streamingSessionIds?: ReadonlySet<string>,
): boolean => streamingSessionIds?.has(session.id) ?? false;

export const deriveAgentSidebarIndicator = (
  session: CoworkSessionSummary,
  unreadSessionIds: Set<string>,
  streamingSessionIds?: ReadonlySet<string>,
) => {
  if (isSessionExecuting(session, streamingSessionIds)) return AgentSidebarIndicator.Running;
  if (session.status === CoworkSessionStatusValue.Completed && unreadSessionIds.has(session.id)) {
    return AgentSidebarIndicator.CompletedUnread;
  }
  return AgentSidebarIndicator.None;
};
