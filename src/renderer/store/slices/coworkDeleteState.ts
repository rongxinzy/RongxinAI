type SessionLike = {
  id: string;
};

type CoworkDeleteStateShape = {
  sessions: SessionLike[];
  unreadSessionIds: string[];
  completedUnreadSessions: Record<string, true | undefined>;
  currentSessionId: string | null;
  currentSession: SessionLike | null;
};

export const removeSessionFromState = (state: CoworkDeleteStateShape, sessionId: string): void => {
  state.sessions = state.sessions.filter(session => session.id !== sessionId);
  state.unreadSessionIds = state.unreadSessionIds.filter(id => id !== sessionId);
  delete state.completedUnreadSessions[sessionId];

  if (state.currentSessionId === sessionId) {
    state.currentSessionId = null;
    state.currentSession = null;
  }
};

export const removeSessionsFromState = (
  state: CoworkDeleteStateShape,
  sessionIds: string[],
): void => {
  const sessionIdSet = new Set(sessionIds);
  state.sessions = state.sessions.filter(session => !sessionIdSet.has(session.id));
  state.unreadSessionIds = state.unreadSessionIds.filter(id => !sessionIdSet.has(id));
  for (const id of sessionIdSet) delete state.completedUnreadSessions[id];

  if (state.currentSessionId && sessionIdSet.has(state.currentSessionId)) {
    state.currentSessionId = null;
    state.currentSession = null;
  }
};
