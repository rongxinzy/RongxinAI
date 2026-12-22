import { useCallback, useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import {
  DEFAULT_GITHUB_STAR_PROMPT_STATE,
  type GitHubStarPromptState,
  loadGitHubStarPromptState,
  markStarPromptDismissed,
  markStarPromptStarred,
  openGitHubRepository,
  recordCompletedTask,
  saveGitHubStarPromptState,
  shouldShowGitHubStarBanner,
} from '../services/githubStarPrompt';
import type { RootState } from '../store';
import {
  selectCurrentSession,
  selectStreamingSessionIds,
} from '../store/selectors/coworkSelectors';
import { CoworkSessionStatusValue } from '../types/cowork';

interface UseGitHubStarPromptOptions {
  showGitHubLinks: boolean;
  isInitialized: boolean;
  bootScreenVisible: boolean;
  initError: string | null;
  hasPendingPermission: boolean;
}

interface GitHubStarPromptController {
  visible: boolean;
  onStar: () => void;
  onDismiss: () => void;
}

export function useGitHubStarPrompt({
  showGitHubLinks,
  isInitialized,
  bootScreenVisible,
  initError,
  hasPendingPermission,
}: UseGitHubStarPromptOptions): GitHubStarPromptController {
  const [promptState, setPromptState] = useState<GitHubStarPromptState>(
    DEFAULT_GITHUB_STAR_PROMPT_STATE,
  );
  const [loaded, setLoaded] = useState(false);

  const stateRef = useRef<GitHubStarPromptState>(DEFAULT_GITHUB_STAR_PROMPT_STATE);
  const loadedRef = useRef(false);
  const pendingCompletionsRef = useRef(0);
  const prevStreamingIdsRef = useRef<Set<string>>(new Set());

  const streamingSessionIds = useSelector(selectStreamingSessionIds);
  const sessions = useSelector((state: RootState) => state.cowork.sessions);
  const chatSessions = useSelector((state: RootState) => state.cowork.chatSessions);
  const currentSession = useSelector(selectCurrentSession);
  const modelServiceState = useSelector((state: RootState) => state.model.serviceState);
  const hasActiveRun = useSelector((state: RootState) =>
    Object.values(state.coworkRun?.bySession ?? {}).some(snapshot => snapshot?.running === true),
  );

  const persistState = useCallback((next: GitHubStarPromptState) => {
    stateRef.current = next;
    setPromptState(next);
    void saveGitHubStarPromptState(next).catch(error => {
      console.warn('[GitHubStarPrompt] Failed to persist star prompt state:', error);
    });
  }, []);

  useEffect(() => {
    let active = true;
    void loadGitHubStarPromptState()
      .then(persisted => {
        if (!active) return;
        const pending = pendingCompletionsRef.current;
        pendingCompletionsRef.current = 0;
        const merged =
          pending > 0 && !persisted.dismissed && !persisted.starred
            ? recordCompletedTask(persisted, pending)
            : persisted;
        loadedRef.current = true;
        stateRef.current = merged;
        setPromptState(merged);
        setLoaded(true);
        if (merged !== persisted) {
          void saveGitHubStarPromptState(merged).catch(error => {
            console.warn('[GitHubStarPrompt] Failed to persist merged completion count:', error);
          });
        }
      })
      .catch(error => {
        if (!active) return;
        console.warn('[GitHubStarPrompt] Failed to load star prompt state:', error);
        loadedRef.current = true;
        setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const currentStreaming = new Set(streamingSessionIds);
    const previousStreaming = prevStreamingIdsRef.current;
    prevStreamingIdsRef.current = currentStreaming;

    if (previousStreaming.size === 0) return;

    let completedCount = 0;
    for (const sessionId of previousStreaming) {
      if (currentStreaming.has(sessionId)) continue;
      const status =
        currentSession?.id === sessionId
          ? currentSession.status
          : (sessions.find(session => session.id === sessionId)?.status ??
            chatSessions.find(session => session.id === sessionId)?.status);
      if (status === CoworkSessionStatusValue.Completed) {
        completedCount += 1;
      }
    }

    if (completedCount === 0) return;
    if (!loadedRef.current) {
      pendingCompletionsRef.current += completedCount;
      return;
    }
    if (stateRef.current.dismissed || stateRef.current.starred) return;
    persistState(recordCompletedTask(stateRef.current, completedCount));
  }, [chatSessions, currentSession, persistState, sessions, streamingSessionIds]);

  const onStar = useCallback(() => {
    persistState(markStarPromptStarred(stateRef.current));
    void openGitHubRepository().catch(error => {
      console.warn('[GitHubStarPrompt] Failed to open GitHub repository:', error);
    });
  }, [persistState]);

  const onDismiss = useCallback(() => {
    persistState(markStarPromptDismissed(stateRef.current));
  }, [persistState]);

  const isOnboarding = !isInitialized || bootScreenVisible;
  const hasError =
    Boolean(initError) ||
    modelServiceState === 'failed' ||
    currentSession?.status === CoworkSessionStatusValue.Error;
  const isTaskRunning =
    streamingSessionIds.length > 0 ||
    hasActiveRun ||
    currentSession?.status === CoworkSessionStatusValue.Running ||
    hasPendingPermission;

  const visible = shouldShowGitHubStarBanner({
    state: promptState,
    loaded,
    showGitHubLinks,
    isOnboarding,
    hasError,
    isTaskRunning,
  });

  return { visible, onStar, onDismiss };
}
