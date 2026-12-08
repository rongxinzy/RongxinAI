import { expectRunStart } from '../store/slices/coworkRunSlice';
import {
  classifyCoworkError,
  type CoworkError,
  CoworkErrorKind,
  ENGINE_NOT_READY_CODE,
  getUserErrorI18nKey,
} from '../../common/coworkError';
import { classifyErrorKey } from '../../common/coworkErrorClassify';
import {
  COWORK_MESSAGE_HISTORY_PAGE_SIZE,
  COWORK_SESSION_PAGE_SIZE,
  CoworkSessionMode,
  CoworkSubmissionErrorCode,
  type CoworkSessionSource,
} from '../../shared/cowork/constants';
import type { ArtifactStageEvent, CoworkPersistedArtifact } from '../../shared/cowork/artifacts';
import { store } from '../store';
import { setCurrentAgentId } from '../store/slices/agentSlice';
import { setModelServiceState } from '../store/slices/modelSlice';
import {
  clearSessionArtifacts,
  addArtifact,
  applyArtifactStageEvent,
  resetArtifactStageUserOverride,
} from '../store/slices/artifactSlice';
import {
  addMessage,
  addSession,
  appendSessions,
  applyMessageReplacement,
  clearCurrentSession,
  clearPendingPermissionsForSession,
  deleteSession as deleteSessionAction,
  deleteSessions as deleteSessionsAction,
  dequeuePendingPermission,
  prependMessages,
  recoverSession,
  setConfig,
  setChatSessions,
  setCurrentSession,
  setHasMoreSessions,
  setSessions,
  updateSessionPinned,
  updateCurrentSessionModelOverride,
  updateSessionStatus,
  updateSessionTitle,
} from '../store/slices/coworkSlice';
import { clearActiveSkills } from '../store/slices/skillSlice';
import { requestSidebarWorkspaceExpansion } from '../store/slices/workspaceSlice';
import type {
  CoworkConfigUpdate,
  CoworkContinueOptions,
  CoworkPermissionRequest,
  CoworkPermissionResult,
  CoworkSession,
  CoworkSessionListResult,
  CoworkStartOptions,
} from '../types/cowork';
import { i18nService } from './i18n';
import { showAppToast } from './toastNotification';
import { respondToPermissionByOrigin } from './coworkPermissionRouting';
import { prepareCoworkSessionRender } from './coworkSessionRenderPreparation';
import {
  createCoworkTerminalErrorMessage,
  hasMatchingLatestTerminalError,
  resolveCoworkTerminalError,
} from './coworkTerminalError';
import { workspaceService } from './workspace';
import { coworkLiveTextStore } from './liveTextStore';
import { CoworkRunSync } from './coworkRunSync';
import { PiUiRecovery } from './piUiRecovery';
import { createCoworkStreamPipeline, type CoworkStreamPipeline } from './coworkStreamPipeline';

/** Live ledger upsert payload shape (see ArtifactsApi.onUpsert). */
type ArtifactUpsertPayload = { scopeId: string; artifact: CoworkPersistedArtifact };

/**
 * Lands one ledger upsert in the artifact store silently. Panel expansion is
 * explicitly controlled via `dispatchArtifactStage` (`artifact_stage` tool).
 */
export function dispatchArtifactUpsert(event: ArtifactUpsertPayload): void {
  store.dispatch(
    addArtifact({
      sessionId: event.scopeId,
      artifact: { ...event.artifact, sessionId: event.scopeId },
      reveal: false,
    }),
  );
}

/** Applies a model-driven `artifact_stage` control event (present, remove, collapse). */
export function dispatchArtifactStage(event: ArtifactStageEvent): void {
  store.dispatch(applyArtifactStageEvent(event));
}

const classifyError = (error: string | CoworkError): string => {
  if (typeof error === 'object' && 'kind' in error) {
    const key = getUserErrorI18nKey(error.kind);
    return key ? i18nService.t(key) : error.message;
  }
  const key = classifyErrorKey(error);
  return key ? i18nService.t(key) : error;
};

class CoworkService {
  private streamListenerCleanups: Array<() => void> = [];
  private streamPipeline: CoworkStreamPipeline | null = null;
  private initialized = false;
  private runSync?: CoworkRunSync;
  private latestLoadSessionsRequestId = 0;
  private latestLoadChatSessionsRequestId = 0;
  private latestLoadSessionRequestId = 0;
  private readonly historyRevisions = new Map<string, number>();

  async init(): Promise<void> {
    if (this.initialized) return;

    this.setupStreamListeners();

    // Load initial config
    await this.loadConfig();

    // Load workspaces and the sessions belonging to the selected workspace.
    await workspaceService.loadWorkspaces();
    await Promise.all([
      this.loadSessions(undefined, store.getState().workspace.currentWorkspaceId ?? undefined),
      this.loadChatSessions(),
    ]);

    if (import.meta.env.DEV && typeof window !== 'undefined') {
      const { readStreamReplayFixtureId, getStreamReplayTrace } =
        await import('../browserMock/streamReplay');
      const streamReplayFixtureId = readStreamReplayFixtureId();
      if (streamReplayFixtureId) {
        await this.loadSession(getStreamReplayTrace(streamReplayFixtureId).sessionId);
      }
    }

    if (import.meta.env.DEV && typeof window !== 'undefined') {
      window.__previewCoworkStreamReady = true;
    }

    this.initialized = true;
  }

  private setupStreamListeners(): void {
    const cowork = window.electron?.cowork;
    if (!cowork) return;
    if (typeof cowork.onStreamUiEvent !== 'function') {
      console.error(
        '[CoworkService] onStreamUiEvent is unavailable; restart the app to reload preload',
      );
      return;
    }

    // Clean up any existing listeners
    this.cleanupListeners();

    // Recovery flushes the pipeline's pending batches, while the pipeline
    // reports gaps/content gaps back into recovery through its deps callbacks.
    // Declare the pipeline first so both sides can reference it safely.
    let pipeline: CoworkStreamPipeline | undefined;

    const recoveryRevisions = new WeakMap<CoworkSession['messages'], number>();
    const recovery = new PiUiRecovery({
      readRuntime: sessionId => cowork.getRuntimeSnapshots(sessionId),
      readSession: async sessionId => {
        const revision = this.historyRevisions.get(sessionId) ?? 0;
        const result = await cowork.getSession(sessionId);
        if (!result.success) throw new Error(result.error || 'Failed to recover session');
        if (!result.session) return null;
        const messages = [...result.session.messages];
        recoveryRevisions.set(messages, revision);
        return { ...result.session, messages };
      },
      prepare: prepareCoworkSessionRender,
      applyStatus: snapshot =>
        store.dispatch(updateSessionStatus({ ...snapshot, recovered: true })),
      applySession: (session, preserveLiveContent) => {
        if (
          recoveryRevisions.get(session.messages) === (this.historyRevisions.get(session.id) ?? 0)
        ) {
          store.dispatch(recoverSession({ session, preserveLiveContent }));
        }
      },
      flush: () => {
        pipeline?.flush();
      },
    });
    this.streamListenerCleanups.push(() => recovery.dispose());
    const runSync = new CoworkRunSync(
      () => {
        pipeline?.flush();
      },
      id => recovery.recover(id),
    );
    this.runSync = runSync;

    pipeline = createCoworkStreamPipeline({
      dispatch: action => store.dispatch(action),
      getCoworkState: () => store.getState().cowork,
      liveText: coworkLiveTextStore,
      requestStreamResync: (sessionId, resyncId) => cowork.requestStreamResync(sessionId, resyncId),
      shouldApply: event => recovery.observe(event),
      onSequenceGap: sessionId => {
        console.warn('[CoworkService] detected a Pi UI event sequence gap, reloading the session');
        void recovery
          .recover(sessionId)
          .catch(error =>
            console.error(
              '[CoworkService] failed to recover after a UI event sequence gap:',
              error,
            ),
          );
      },
      onContentGap: sessionId => runSync.requestRecovery(sessionId),
      onUnknownSession: () => {
        void Promise.all([this.loadSessions(), this.loadChatSessions()]).catch(error =>
          console.error('[CoworkService] failed to refresh an unknown stream session:', error),
        );
      },
    });
    this.streamPipeline = pipeline;
    this.streamListenerCleanups.push(() => {
      pipeline?.dispose();
      if (this.streamPipeline === pipeline) this.streamPipeline = null;
    });
    this.streamListenerCleanups.push(runSync.start());
    this.streamListenerCleanups.push(
      cowork.onStreamUiEvent(event => pipeline?.handleUiEvent(event)),
    );

    // Event-time artifact ledger upserts: recorded by the main process at
    // tool/diff time and dispatched through the same reducer the persisted
    // seed uses, so delivery paths stay idempotent.
    const artifactsApi = window.electron?.artifacts;
    if (typeof artifactsApi?.onUpsert === 'function') {
      this.streamListenerCleanups.push(artifactsApi.onUpsert(dispatchArtifactUpsert));
    }
    if (typeof artifactsApi?.onStage === 'function') {
      this.streamListenerCleanups.push(artifactsApi.onStage(dispatchArtifactStage));
    }
    void recovery
      .bootstrap()
      .catch(error =>
        console.error('[CoworkService] failed to recover Pi runtime state on attach:', error),
      );
  }

  private cleanupListeners(): void {
    this.streamListenerCleanups.forEach(cleanup => cleanup());
    this.streamListenerCleanups = [];
  }

  async loadSessions(agentId?: string, workspaceId?: string): Promise<void> {
    const requestId = ++this.latestLoadSessionsRequestId;
    const effectiveWorkspaceId =
      workspaceId ?? store.getState().workspace.currentWorkspaceId ?? undefined;
    const result = await window.electron?.cowork?.listSessions({
      limit: COWORK_SESSION_PAGE_SIZE,
      offset: 0,
      agentId:
        workspaceService.isWorkspaceApiAvailable() && effectiveWorkspaceId ? undefined : agentId,
      workspaceId: workspaceService.isWorkspaceApiAvailable() ? effectiveWorkspaceId : undefined,
    });
    if (result?.success && result.sessions) {
      // High-frequency IM traffic can trigger overlapping list refreshes.
      // Ignore stale responses so an older snapshot does not hide newer sessions.
      if (requestId !== this.latestLoadSessionsRequestId) {
        return;
      }
      store.dispatch(setSessions(result.sessions));
      store.dispatch(setHasMoreSessions(result.hasMore ?? false));
    }
  }

  async loadChatSessions(): Promise<void> {
    const requestId = ++this.latestLoadChatSessionsRequestId;
    const result = await window.electron?.cowork?.listSessions({
      limit: COWORK_SESSION_PAGE_SIZE,
      offset: 0,
      mode: CoworkSessionMode.Chat,
    });
    if (result?.success && result.sessions && requestId === this.latestLoadChatSessionsRequestId) {
      store.dispatch(setChatSessions(result.sessions));
    }
  }

  async listSessionsForAgentPreview(
    agentId: string,
    limit: number,
    offset: number,
  ): Promise<CoworkSessionListResult> {
    const result = await window.electron?.cowork?.listSessions({ limit, offset, agentId });
    return result ?? { success: false, error: 'Cowork IPC is unavailable' };
  }

  async listSessionsForWorkspacePreview(
    workspaceId: string,
    limit: number,
    offset: number,
    sources: CoworkSessionSource[],
  ): Promise<CoworkSessionListResult> {
    const result = await window.electron?.cowork?.listSessions({
      limit,
      offset,
      workspaceId: workspaceService.isWorkspaceApiAvailable() ? workspaceId : undefined,
      sources,
    });
    return result ?? { success: false, error: 'Cowork IPC is unavailable' };
  }

  async listSessionsForSearch(limit: number, offset: number): Promise<CoworkSessionListResult> {
    const result = await window.electron?.cowork?.listSessions({ limit, offset });
    return result ?? { success: false, error: 'Cowork IPC is unavailable' };
  }

  async loadMoreSessions(): Promise<boolean> {
    const state = store.getState().cowork;
    if (!state.hasMoreSessions) return false;

    const offset = state.sessions.length;
    const result = await window.electron?.cowork?.listSessions({
      limit: COWORK_SESSION_PAGE_SIZE,
      offset,
      workspaceId: workspaceService.isWorkspaceApiAvailable()
        ? (store.getState().workspace.currentWorkspaceId ?? undefined)
        : undefined,
    });
    if (result?.success && result.sessions) {
      store.dispatch(
        appendSessions({ sessions: result.sessions, hasMore: result.hasMore ?? false }),
      );
      return true;
    }
    return false;
  }

  async loadConfig(): Promise<void> {
    const coworkResult = await window.electron?.cowork?.getConfig();

    if (coworkResult?.success && coworkResult.config) {
      store.dispatch(setConfig(coworkResult.config));
    }
  }

  async startSession(
    options: CoworkStartOptions,
    temporarySessionId?: string,
  ): Promise<{ session: CoworkSession | null; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork) {
      console.error('Cowork API not available');
      return { session: null, error: 'Cowork API not available' };
    }

    const result = await cowork.startSession({
      ...options,
      workspaceId: workspaceService.isWorkspaceApiAvailable()
        ? (options.workspaceId ?? store.getState().workspace.currentWorkspaceId ?? undefined)
        : undefined,
    });
    if (result.success && result.session) {
      const { session } = result;
      store.dispatch(addSession(session, temporarySessionId));
      store.dispatch(resetArtifactStageUserOverride(session.id));
      workspaceService.promoteWorkspace(session.workspaceId);
      if (session.workspaceId && session.mode !== CoworkSessionMode.Chat) {
        store.dispatch(requestSidebarWorkspaceExpansion(session.workspaceId));
      }
      await workspaceService.refreshWorkspaces();
      return { session };
    }

    // Show a user-visible error when session start fails
    if (result.error) {
      if (classifyCoworkError(result.error).kind === CoworkErrorKind.GatewayStartFailed) {
        store.dispatch(setModelServiceState('failed'));
      }
      const errorContent =
        result.code === ENGINE_NOT_READY_CODE
          ? i18nService.t('coworkErrorEngineNotReady')
          : classifyError(result.error);
      showAppToast(errorContent);
    }

    console.error('Failed to start session:', result.error);
    return { session: null, error: result.error };
  }

  async continueSession(options: CoworkContinueOptions): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) {
      console.error('Cowork API not available');
      return false;
    }

    if (!options.replaceMessageId) {
      store.dispatch(expectRunStart({ sessionId: options.sessionId, startedAt: Date.now() }));
      store.dispatch(resetArtifactStageUserOverride(options.sessionId));
    }

    const result = await cowork.continueSession({
      sessionId: options.sessionId,
      replaceMessageId: options.replaceMessageId,
      prompt: options.prompt,
      systemPrompt: options.systemPrompt,
      activeSkillIds: options.activeSkillIds,
      goalMode: options.goalMode,
      expertIds: options.expertIds,
      permissionMode: options.permissionMode,
      imageAttachments: options.imageAttachments,
      fileAttachments: options.fileAttachments,
    });
    if (!result.success) {
      if (result.code === CoworkSubmissionErrorCode.Compacting) {
        showAppToast(i18nService.t('coworkRunCompacting'));
        return false;
      }
      if (options.replaceMessageId) {
        showAppToast({ message: i18nService.t('coworkMessageEditFailed'), isError: true });
        return false;
      }
      const terminalError = result.error
        ? resolveCoworkTerminalError(result.error, result.code)
        : null;
      // Runtime status is owned by Pi UI events.  A synchronous IPC failure is
      // surfaced as a terminal message, but cannot synthesize an execution
      // state that Pi never emitted.
      if (terminalError) {
        if (terminalError.kind === CoworkErrorKind.GatewayStartFailed) {
          store.dispatch(setModelServiceState('failed'));
        }
        const state = store.getState().cowork;
        const alreadyReceived = hasMatchingLatestTerminalError(
          [state.currentSession, state.streamingSessions[options.sessionId]],
          options.sessionId,
          terminalError,
        );
        if (!alreadyReceived) {
          store.dispatch(
            addMessage({
              sessionId: options.sessionId,
              message: createCoworkTerminalErrorMessage(terminalError),
            }),
          );
        }
      }
      console.error('Failed to continue session:', result.error);
      return false;
    }

    if (options.replaceMessageId) {
      if (!result.replacement) {
        showAppToast({ message: i18nService.t('coworkMessageEditFailed'), isError: true });
        return false;
      }
      const id = options.sessionId;
      this.historyRevisions.set(id, (this.historyRevisions.get(id) ?? 0) + 1);
      store.dispatch(applyMessageReplacement({ sessionId: id, ...result.replacement }));
      store.dispatch(resetArtifactStageUserOverride(id));
      this.runSync?.requestRecovery(id);
      return true;
    }
    if (result.session?.workspaceId) {
      workspaceService.promoteWorkspace(result.session.workspaceId);
    }
    await workspaceService.refreshWorkspaces();
    return true;
  }

  async stopSession(sessionId: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const result = await cowork.stopSession(sessionId);
    if (result.success) return true;

    console.error('Failed to stop session:', result.error);
    return false;
  }

  forgetSessions(sessionIds: string[]): void {
    if (sessionIds.length === 0) return;
    store.dispatch(deleteSessionsAction(sessionIds));
    for (const sessionId of sessionIds) {
      this.streamPipeline?.clearSession(sessionId);
      coworkLiveTextStore.clearSession(sessionId);
      store.dispatch(clearPendingPermissionsForSession(sessionId));
      store.dispatch(clearSessionArtifacts(sessionId));
    }
  }

  async deleteSession(sessionId: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const result = await cowork.deleteSession(sessionId);
    if (result.success) {
      this.forgetSessions([sessionId]);
      const permissionModeBySession = { ...store.getState().cowork.config.permissionModeBySession };
      if (permissionModeBySession?.[sessionId]) {
        delete permissionModeBySession[sessionId];
        await this.updateConfig({ permissionModeBySession });
      }
      return true;
    }

    console.error('Failed to delete session:', result.error);
    return false;
  }

  async deleteSessions(sessionIds: string[]): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const result = await cowork.deleteSessions(sessionIds);
    if (result.success) {
      this.forgetSessions(sessionIds);
      const permissionModeBySession = { ...store.getState().cowork.config.permissionModeBySession };
      let changed = false;
      for (const sessionId of sessionIds) {
        if (permissionModeBySession?.[sessionId]) {
          delete permissionModeBySession[sessionId];
          changed = true;
        }
      }
      if (changed) await this.updateConfig({ permissionModeBySession });
      return true;
    }

    console.error('Failed to batch delete sessions:', result.error);
    return false;
  }

  async setSessionPinned(
    sessionId: string,
    pinned: boolean,
  ): Promise<{ success: boolean; pinOrder: number | null }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.setSessionPinned) return { success: false, pinOrder: null };

    const result = await cowork.setSessionPinned({ sessionId, pinned });
    if (result.success) {
      const pinOrder = result.pinOrder ?? null;
      store.dispatch(updateSessionPinned({ sessionId, pinned, pinOrder }));
      return { success: true, pinOrder };
    }

    console.error('Failed to update session pin:', result.error);
    return { success: false, pinOrder: null };
  }

  async renameSession(sessionId: string, title: string): Promise<string | null> {
    const cowork = window.electron?.cowork;
    if (!cowork?.renameSession) return null;

    const normalizedTitle = title.trim();
    if (!normalizedTitle) return null;

    const result = await cowork.renameSession({ sessionId, title: normalizedTitle });
    if (result.success) {
      // The main process owns the stored form — a scheduled rename re-adds the
      // canonical prefix — so echo its value instead of the typed one.
      const storedTitle = result.title?.trim() || normalizedTitle;
      store.dispatch(updateSessionTitle({ sessionId, title: storedTitle }));
      return storedTitle;
    }

    console.error('Failed to rename session:', result.error);
    return null;
  }

  /**
   * Projects the session's ledger rows (read with the session) into the
   * artifact store. Idempotent — the slice's path-dedupe merge makes this a
   * no-op for rows already landed by live upserts — and silent, so opening
   * history never pops the panel. Missing files are reported when opened.
   */
  private projectLedgerArtifacts(sessionId: string, artifacts: CoworkPersistedArtifact[]): void {
    for (const artifact of artifacts) {
      store.dispatch(addArtifact({ sessionId, artifact: { ...artifact, sessionId } }));
    }
  }

  async loadSession(sessionId: string): Promise<CoworkSession | null> {
    const cowork = window.electron?.cowork;
    if (!cowork) return null;
    const requestId = ++this.latestLoadSessionRequestId;
    const revision = this.historyRevisions.get(sessionId) ?? 0;
    const isCurrent = () =>
      requestId === this.latestLoadSessionRequestId &&
      revision === (this.historyRevisions.get(sessionId) ?? 0);

    const result = await cowork.getSession(sessionId);
    if (result.success && result.session) {
      // Keep only the latest session load result to avoid stale async overwrites.
      if (!isCurrent()) {
        return result.session;
      }
      await prepareCoworkSessionRender(result.session);
      if (!isCurrent()) {
        return result.session;
      }
      if (result.session.workspaceId) {
        const preserveSessionLoading = store.getState().cowork.loadingSessionId === sessionId;
        await workspaceService.selectWorkspace(result.session.workspaceId, {
          preserveSessionLoading,
        });
        if (!isCurrent()) return result.session;
      }
      if (result.session.agentId) {
        store.dispatch(setCurrentAgentId(result.session.agentId));
      }
      const wasCurrentSession = store.getState().cowork.currentSessionId === sessionId;
      store.dispatch(setCurrentSession(result.session));
      this.projectLedgerArtifacts(sessionId, result.session.artifacts ?? []);
      this.runSync?.requestRecovery(sessionId);
      // Only restore streaming for running sessions — never clear it here.
      // Clearing is the responsibility of complete/error stream events.
      // loadSession can be called reactively while a task
      // is still executing; the backend may report a transitional 'idle' status
      // that would prematurely hide the stop button.
      // Session skills describe already-sent messages. Never reattach them to
      // the next prompt when reactive session loading runs during a stream.
      // Re-edit explicitly restores a message's skills in CoworkSessionDetail.
      if (!wasCurrentSession) {
        store.dispatch(clearActiveSkills());
      }

      return result.session;
    }

    // The session no longer exists in the backend (e.g. a stale temp-* entry
    // leaked into the sidebar). Remove it from Redux so the ghost disappears
    // instead of surfacing a load error on every click.
    store.dispatch(deleteSessionAction(sessionId));
    console.error('Failed to load session:', result.error);
    return null;
  }

  /** Load older messages for the current session (for scroll-up history). */
  async loadMoreMessages(sessionId: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.getSessionMessages) return false;

    const state = store.getState().cowork;
    if (state.currentSession?.id !== sessionId) return false;

    const currentOffset = state.currentSession.messagesOffset;
    if (currentOffset <= 0) return false;

    const newOffset = Math.max(0, currentOffset - COWORK_MESSAGE_HISTORY_PAGE_SIZE);
    const limit = currentOffset - newOffset;

    const revision = this.historyRevisions.get(sessionId) ?? 0;
    const result = await cowork.getSessionMessages({ sessionId, limit, offset: newOffset });
    if (revision !== (this.historyRevisions.get(sessionId) ?? 0)) return false;
    if (result.success && result.messages && result.messages.length > 0) {
      store.dispatch(
        prependMessages({
          sessionId,
          messages: result.messages,
          newOffset,
        }),
      );
      return true;
    }
    return false;
  }

  async updateSessionModel(
    sessionId: string,
    modelOverride: string,
  ): Promise<CoworkSession | null> {
    const sessionApi = window.electron?.cowork?.updateSessionModel;
    if (!sessionApi) {
      console.error('Session model update API is not available');
      return null;
    }

    const result = await sessionApi({ sessionId, modelOverride });
    if (result.success && result.session) {
      const currentSessionId = store.getState().cowork.currentSessionId;
      if (currentSessionId === sessionId) {
        // Model updates return a metadata-only session snapshot. Patch just
        // the model field so the in-memory transcript, draft and streaming
        // state are not replaced while the user is switching models.
        store.dispatch(
          updateCurrentSessionModelOverride({
            sessionId,
            modelOverride: result.session.modelOverride,
          }),
        );
      }
      return result.session;
    }

    console.error('Failed to patch session:', result.error);
    return null;
  }

  async respondToPermission(requestId: string, result: CoworkPermissionResult): Promise<boolean> {
    const permission = store
      .getState()
      .cowork.pendingPermissions.find(
        (pending: CoworkPermissionRequest) => pending.requestId === requestId,
      );
    if (!permission) return false;

    const response = await respondToPermissionByOrigin(permission, result, {
      respondToPi: window.electron?.cowork?.respondToPermission,
    });
    if (response.success) {
      store.dispatch(dequeuePendingPermission({ requestId }));
      return true;
    }

    console.error('Failed to respond to permission:', response.error);
    return false;
  }

  async updateConfig(config: CoworkConfigUpdate): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const currentConfig = store.getState().cowork.config;
    const result = await cowork.setConfig(config);
    if (result.success) {
      store.dispatch(setConfig({ ...currentConfig, ...config }));
      return true;
    }

    console.error('Failed to update config:', result.error);
    return false;
  }

  async checkApiConfig(options?: {
    probeModel?: boolean;
  }): Promise<{ hasConfig: boolean; config: null; error?: string } | null> {
    if (!window.electron?.checkApiConfig) {
      return null;
    }
    return window.electron.checkApiConfig(options);
  }

  async generateSessionTitle(prompt: string | null): Promise<string | null> {
    if (!window.electron?.generateSessionTitle) {
      return null;
    }
    return window.electron.generateSessionTitle(prompt);
  }

  async getRecentCwds(limit?: number): Promise<string[]> {
    if (!window.electron?.getRecentCwds) {
      return [];
    }
    return window.electron.getRecentCwds(limit);
  }

  clearSession(): void {
    store.dispatch(clearCurrentSession());
  }

  destroy(): void {
    this.cleanupListeners();
    this.initialized = false;
  }
}

export const coworkService = new CoworkService();
