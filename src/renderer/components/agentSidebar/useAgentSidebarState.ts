import { AgentSidebarIndicator } from './constants';

// Workspace summaries can lag behind live run events, especially for background sessions.
export const deriveAgentSidebarIndicator = (
  sessionId: string,
  completedUnreadSessions: Readonly<Record<string, true | undefined>>,
  streamingSessionIds: ReadonlySet<string>,
) => {
  if (streamingSessionIds.has(sessionId)) return AgentSidebarIndicator.Running;
  if (completedUnreadSessions[sessionId] === true) {
    return AgentSidebarIndicator.CompletedUnread;
  }
  return AgentSidebarIndicator.None;
};
