import { createSlice, nanoid, PayloadAction } from '@reduxjs/toolkit';

import {
  type CoworkConfig,
  type CoworkMessage,
  type CoworkPermissionRequest,
  type CoworkSession,
  type CoworkSessionStatus,
  CoworkSessionStatusValue,
  type CoworkSessionSummary,
} from '../../types/cowork';
import {
  CoworkExecutionMode,
  DEFAULT_COWORK_PERMISSION_MODE,
  CoworkSessionMode,
} from '../../../shared/cowork/constants';
import {
  type CoworkToolActivity,
  type CoworkToolActivityEvent,
  CoworkToolActivityEventType,
} from '../../../shared/cowork/toolActivity';
import { removeSessionFromState, removeSessionsFromState } from './coworkDeleteState';
import { mergeMessageHistory } from './mergeMessageHistory';

export interface DraftAttachment {
  path: string;
  name: string;
  isImage?: boolean;
  dataUrl?: string;
}

interface PromptFocusRequest {
  draftKey: string;
  clear?: boolean;
  clearExperts?: boolean;
  text?: string;
}

interface CoworkState {
  sessions: CoworkSessionSummary[];
  /** Whether more sessions exist on the server beyond what is currently loaded. */
  hasMoreSessions: boolean;
  chatSessions: CoworkSessionSummary[];
  chatSessionsLoaded: boolean;
  currentSessionId: string | null;
  currentSession: CoworkSession | null;
  loadingSessionId: string | null;
  draftPrompts: Record<string, string>;
  /** Keyed by draftKey (sessionId or '__home__'), stores serialized Tiptap JSON documents. */
  draftPromptDocs: Record<string, Record<string, unknown>>;
  /** Keyed by draftKey (sessionId or '__home__'), stores pending attachments */
  draftAttachments: Record<string, DraftAttachment[]>;
  promptFocusRequest: (PromptFocusRequest & { id: string }) | null;
  unreadSessionIds: string[];
  /** Unread completions survive changes to the active workspace's session list. */
  completedUnreadSessions: Record<string, true | undefined>;
  /** Session-scoped streaming state survives stale SQLite reloads during a live stream. */
  streamingSessionIds: string[];
  /** Live message snapshots for active streams, including sessions not currently open. */
  streamingSessions: Record<string, CoworkSession>;
  /** Non-persistent tool preparation state, isolated by session and tool call. */
  toolActivitiesBySession: Record<string, Record<string, CoworkToolActivity>>;
  isCoworkActive: boolean;
  pendingPermissions: CoworkPermissionRequest[];
  config: CoworkConfig;
}

const initialState: CoworkState = {
  sessions: [],
  hasMoreSessions: false,
  chatSessions: [],
  chatSessionsLoaded: false,
  currentSessionId: null,
  currentSession: null,
  loadingSessionId: null,
  draftPrompts: {},
  draftPromptDocs: {},
  draftAttachments: {},
  promptFocusRequest: null,
  unreadSessionIds: [],
  completedUnreadSessions: {},
  streamingSessionIds: [],
  streamingSessions: {},
  toolActivitiesBySession: {},
  isCoworkActive: false,
  pendingPermissions: [],
  config: {
    workingDirectory: '',
    systemPrompt: '',
    executionMode: CoworkExecutionMode.Local,
    permissionMode: DEFAULT_COWORK_PERMISSION_MODE,
    permissionModeBySession: {},
    embeddingEnabled: false,
    embeddingProvider: 'openai',
    embeddingModel: '',
    embeddingLocalModelPath: '',
    embeddingVectorWeight: 0.7,
    embeddingRemoteBaseUrl: '',
    embeddingRemoteApiKey: '',
    codemodeEnabled: false,
  },
};

const markSessionRead = (state: CoworkState, sessionId: string | null) => {
  if (!sessionId) return;
  state.unreadSessionIds = state.unreadSessionIds.filter(id => id !== sessionId);
  delete state.completedUnreadSessions[sessionId];
};

const markSessionUnread = (state: CoworkState, sessionId: string) => {
  if (state.currentSessionId === sessionId) return;
  if (state.unreadSessionIds.includes(sessionId)) return;
  state.unreadSessionIds.push(sessionId);
};

const setSessionStreaming = (state: CoworkState, sessionId: string, streaming: boolean) => {
  const isTracked = state.streamingSessionIds.includes(sessionId);
  if (streaming && !isTracked) {
    state.streamingSessionIds.push(sessionId);
  } else if (!streaming && isTracked) {
    state.streamingSessionIds = state.streamingSessionIds.filter(id => id !== sessionId);
  }
  if (!streaming) {
    delete state.streamingSessions[sessionId];
    delete state.toolActivitiesBySession[sessionId];
  }
};

const cacheStreamingSession = (state: CoworkState, session: CoworkSession) => {
  // A persisted `running` status is only a historical snapshot.  Active
  // execution is established by the Pi `started` event in updateSessionStatus;
  // loading or selecting a session must never manufacture a live stream.
  if (!state.streamingSessionIds.includes(session.id)) return;
  state.streamingSessions[session.id] = {
    ...session,
    messages: [...session.messages],
  };
};

const mergeSessionWithLiveSnapshot = (
  session: CoworkSession,
  liveSession: CoworkSession,
): CoworkSession => {
  const mergedMessages = mergeMessageHistory(session.messages, liveSession.messages);

  return {
    ...session,
    ...liveSession,
    remoteManaged: session.remoteManaged ?? liveSession.remoteManaged,
    messages: mergedMessages,
    messagesOffset: Math.min(session.messagesOffset ?? 0, liveSession.messagesOffset ?? 0),
    totalMessages: Math.max(
      session.totalMessages ?? session.messages.length,
      liveSession.totalMessages ?? liveSession.messages.length,
      mergedMessages.length,
    ),
  };
};

const toSessionSummary = (session: CoworkSession): CoworkSessionSummary => ({
  id: session.id,
  title: session.title,
  status: session.status,
  mode: session.mode,
  pinned: session.pinned ?? false,
  pinOrder: session.pinOrder ?? null,
  workspaceId: session.workspaceId,
  agentId: session.agentId,
  source: session.source,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
});

const upsertSessionSummary = (
  sessions: CoworkSessionSummary[],
  summary: CoworkSessionSummary,
): void => {
  const index = sessions.findIndex(session => session.id === summary.id);
  if (index === -1) {
    sessions.unshift(summary);
    return;
  }
  sessions[index] = {
    ...sessions[index],
    ...summary,
    runStartedAt:
      summary.status === CoworkSessionStatusValue.Running
        ? (sessions[index].runStartedAt ?? null)
        : null,
  };
};

const updateSessionSummary = (
  sessions: CoworkSessionSummary[],
  sessionId: string,
  update: (session: CoworkSessionSummary) => void,
): void => {
  const session = sessions.find(item => item.id === sessionId);
  if (session) update(session);
};

/**
 * Applies a status change and keeps `runStartedAt` in step with the run
 * lifecycle: stamped when a run starts, frozen while it lasts, cleared once it
 * ends. Sidebar ordering reads it so an executing conversation holds its slot
 * instead of drifting with every streamed message.
 */
const applySessionStatus = (
  session: CoworkSessionSummary,
  status: CoworkSessionStatus,
  at: number,
): void => {
  session.status = status;
  session.updatedAt = at;
  session.runStartedAt =
    status === CoworkSessionStatusValue.Running ? (session.runStartedAt ?? at) : null;
};

/**
 * A session list refreshed from SQLite carries no run timing, so keep the run
 * start we already know for sessions that are still running.
 */
const carryRunStartedAt = (
  previous: CoworkSessionSummary[],
  incoming: CoworkSessionSummary[],
): CoworkSessionSummary[] => {
  const runStarts = new Map(
    previous
      .filter(session => session.runStartedAt != null)
      .map(session => [session.id, session.runStartedAt as number]),
  );
  if (runStarts.size === 0) return incoming;
  return incoming.map(session =>
    session.status === CoworkSessionStatusValue.Running
      ? { ...session, runStartedAt: runStarts.get(session.id) ?? null }
      : session,
  );
};

type MessageContentUpdate = {
  sessionId: string;
  messageId: string;
  /**
   * Full message content. Absent on metadata-only updates (terminal
   * dedup): those merge metadata alone and never replace the committed body.
   */
  content?: string;
  metadata?: Record<string, unknown>;
  /** True when only metadata should be applied (no content replacement). */
  metadataOnly?: boolean;
};

/**
 * `metadataOnly` is main→renderer transport bookkeeping for the terminal
 * dedup; it must never be persisted onto message.metadata.
 */
const omitTransportFlag = (metadata: Record<string, unknown>): Record<string, unknown> => {
  if (metadata.metadataOnly === undefined) return metadata;
  const copy = { ...metadata };
  delete copy.metadataOnly;
  return copy;
};

/**
 * Applies a streaming content delta to the streaming cache and the current
 * session. Session summaries and unread state intentionally stay untouched:
 * token-frequency updates must not invalidate the sidebar list (issue #141)
 * — summaries refresh on message add / status change / completion instead.
 */
const applyMessageContentUpdate = (state: CoworkState, update: MessageContentUpdate): void => {
  const { sessionId, messageId, content, metadata } = update;
  const metadataOnly = update.metadataOnly === true;
  const metadataToMerge = metadata === undefined ? undefined : omitTransportFlag(metadata);
  const updatedAt = Date.now();

  const streamingSession = state.streamingSessions[sessionId];
  if (streamingSession) {
    const messageIndex = streamingSession.messages.findIndex(m => m.id === messageId);
    if (messageIndex !== -1) {
      // 禁止 metadata-only 终态更新清空已提交正文。
      if (content !== undefined && !metadataOnly) {
        streamingSession.messages[messageIndex].content = content;
      }
      if (metadataToMerge) {
        streamingSession.messages[messageIndex].metadata = {
          ...streamingSession.messages[messageIndex].metadata,
          ...metadataToMerge,
        };
      }
      streamingSession.updatedAt = updatedAt;
    }
  }

  if (state.currentSession?.id === sessionId) {
    const messageIndex = state.currentSession.messages.findIndex(m => m.id === messageId);
    if (messageIndex !== -1) {
      if (content !== undefined && !metadataOnly) {
        state.currentSession.messages[messageIndex].content = content;
      }
      if (metadataToMerge) {
        state.currentSession.messages[messageIndex].metadata = {
          ...state.currentSession.messages[messageIndex].metadata,
          ...metadataToMerge,
        };
      }
      state.currentSession.updatedAt = updatedAt;
    }
  }
};

const retainUnreadSessionIds = (state: CoworkState): void => {
  const validSessionIds = new Set([
    ...state.sessions.map(session => session.id),
    ...state.chatSessions.map(session => session.id),
  ]);
  state.unreadSessionIds = state.unreadSessionIds.filter(
    id => validSessionIds.has(id) && id !== state.currentSessionId,
  );
};

const isSameRecord = (
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) return false;
  }
  return true;
};

const isSameMessageList = (prevMsgs: CoworkMessage[], newMsgs: CoworkMessage[]): boolean => {
  if (prevMsgs.length !== newMsgs.length) return false;
  for (let i = 0; i < prevMsgs.length; i += 1) {
    const prev = prevMsgs[i];
    const next = newMsgs[i];
    if (
      prev.id !== next.id ||
      prev.type !== next.type ||
      prev.content !== next.content ||
      prev.timestamp !== next.timestamp ||
      !isSameRecord(prev.metadata, next.metadata)
    ) {
      return false;
    }
  }
  return true;
};

const coworkSlice = createSlice({
  name: 'cowork',
  initialState,
  reducers: {
    setCoworkActive(state, action: PayloadAction<boolean>) {
      state.isCoworkActive = action.payload;
    },

    setSessions(state, action: PayloadAction<CoworkSessionSummary[]>) {
      state.sessions = carryRunStartedAt(state.sessions, action.payload);
      retainUnreadSessionIds(state);
    },

    setHasMoreSessions(state, action: PayloadAction<boolean>) {
      state.hasMoreSessions = action.payload;
    },

    appendSessions(
      state,
      action: PayloadAction<{ sessions: CoworkSessionSummary[]; hasMore: boolean }>,
    ) {
      const { sessions, hasMore } = action.payload;
      const existingIds = new Set(state.sessions.map(s => s.id));
      const newSessions = sessions.filter(s => !existingIds.has(s.id));
      state.sessions = [...state.sessions, ...newSessions];
      state.hasMoreSessions = hasMore;
    },

    setChatSessions(state, action: PayloadAction<CoworkSessionSummary[]>) {
      state.chatSessions = carryRunStartedAt(state.chatSessions, action.payload);
      state.chatSessionsLoaded = true;
      retainUnreadSessionIds(state);
    },

    setCurrentSessionId(state, action: PayloadAction<string | null>) {
      state.currentSessionId = action.payload;
      markSessionRead(state, action.payload);
    },

    setLoadingSessionId(state, action: PayloadAction<string>) {
      state.loadingSessionId = action.payload;
    },

    clearLoadingSessionId(state, action: PayloadAction<string>) {
      if (state.loadingSessionId === action.payload) {
        state.loadingSessionId = null;
      }
    },

    setCurrentSession(state, action: PayloadAction<CoworkSession | null>) {
      if (action.payload) {
        const session = action.payload;

        // Guard: skip store mutation if session data is identical to current.
        // Prevents unnecessary React re-renders when loadSession is called
        // but the backend returns unchanged data.
        if (
          !state.streamingSessions[session.id] &&
          state.currentSession &&
          state.currentSession.id === session.id
        ) {
          const prev = state.currentSession;
          if (
            prev.status === session.status &&
            prev.title === session.title &&
            prev.remoteManaged === session.remoteManaged &&
            prev.modelOverride === session.modelOverride &&
            prev.messagesOffset === (session.messagesOffset ?? 0) &&
            prev.totalMessages === (session.totalMessages ?? session.messages.length) &&
            isSameMessageList(prev.messages, session.messages)
          ) {
            return;
          }
        }

        // Ensure pagination fields are always present (guard against stale IPC data).
        // If the in-memory session is still streaming, preserve its messages.
        // The DB snapshot may be stale (messages not yet persisted). Replacing
        // messages would cause streaming content and user messages to vanish
        // when switching sessions and coming back.
        const liveSession = state.streamingSessions[session.id];
        const effectiveSession = liveSession
          ? mergeSessionWithLiveSnapshot(session, liveSession)
          : session;

        state.currentSession = {
          ...effectiveSession,
          messages: [...effectiveSession.messages],
          messagesOffset: effectiveSession.messagesOffset ?? 0,
          totalMessages: effectiveSession.totalMessages ?? effectiveSession.messages.length,
        };
      } else {
        state.currentSession = null;
      }
      if (action.payload) {
        state.currentSessionId = action.payload.id;
        cacheStreamingSession(state, state.currentSession!);
        if (!action.payload.id.startsWith('temp-')) {
          const summary = toSessionSummary(action.payload);
          if (summary.mode === CoworkSessionMode.Chat) {
            upsertSessionSummary(state.chatSessions, summary);
          } else {
            upsertSessionSummary(state.sessions, summary);
          }
        }
        markSessionRead(state, action.payload.id);
      }
    },

    setDraftPrompt(
      state,
      action: PayloadAction<{
        sessionId: string;
        draft: string;
        doc?: Record<string, unknown> | null;
      }>,
    ) {
      const { sessionId, draft, doc } = action.payload;
      if (draft) {
        state.draftPrompts[sessionId] = draft;
        if (doc) {
          state.draftPromptDocs[sessionId] = doc;
        } else {
          delete state.draftPromptDocs[sessionId];
        }
      } else {
        delete state.draftPrompts[sessionId];
        delete state.draftPromptDocs[sessionId];
      }
    },

    requestPromptFocus: {
      prepare(request: PromptFocusRequest) {
        return { payload: { ...request, id: nanoid() } };
      },
      reducer(state, action: PayloadAction<PromptFocusRequest & { id: string }>) {
        state.promptFocusRequest = action.payload;
      },
    },

    consumePromptFocus(state, action: PayloadAction<string>) {
      if (state.promptFocusRequest?.id === action.payload) state.promptFocusRequest = null;
    },

    recoverSession(
      state,
      action: PayloadAction<{ session: CoworkSession; preserveLiveContent: boolean }>,
    ) {
      const { session, preserveLiveContent } = action.payload;
      const previous =
        state.currentSession?.id === session.id
          ? state.currentSession
          : state.streamingSessions[session.id];
      // Preserve older loaded pages. A raced IPC response fills missing messages
      // without replacing newer live text; otherwise persisted content wins.
      const recovered = previous
        ? {
            ...session,
            messages: preserveLiveContent
              ? mergeMessageHistory(session.messages, previous.messages)
              : mergeMessageHistory(previous.messages, session.messages),
            messagesOffset: Math.min(previous.messagesOffset ?? 0, session.messagesOffset ?? 0),
            totalMessages: Math.max(previous.totalMessages, session.totalMessages),
          }
        : session;
      setSessionStreaming(state, session.id, session.status === CoworkSessionStatusValue.Running);
      cacheStreamingSession(state, recovered);
      if (state.currentSession?.id === session.id) state.currentSession = recovered;
      const summaries =
        session.mode === CoworkSessionMode.Chat ? state.chatSessions : state.sessions;
      // Do not insert a background session into another workspace's list.
      updateSessionSummary(summaries, session.id, summary =>
        applySessionStatus(summary, session.status, session.updatedAt),
      );
      if (session.status !== CoworkSessionStatusValue.Running) {
        state.pendingPermissions = state.pendingPermissions.filter(
          item => item.sessionId !== session.id,
        );
      }
    },

    addSession: {
      prepare: (session: CoworkSession, temporarySessionId?: string) => ({
        payload: session,
        meta: { temporarySessionId },
      }),
      reducer(
        state,
        action: PayloadAction<CoworkSession, string, { temporarySessionId?: string }>,
      ) {
        // Publish replacement as one state transition, before any asynchronous refresh.
        const temporarySessionId = action.meta.temporarySessionId;
        if (temporarySessionId && temporarySessionId !== action.payload.id) {
          if (state.draftPrompts[temporarySessionId] && !state.draftPrompts[action.payload.id]) {
            state.draftPrompts[action.payload.id] = state.draftPrompts[temporarySessionId];
          }
          delete state.draftPrompts[temporarySessionId];
          if (
            state.draftPromptDocs[temporarySessionId] &&
            !state.draftPromptDocs[action.payload.id]
          ) {
            state.draftPromptDocs[action.payload.id] = state.draftPromptDocs[temporarySessionId];
          }
          delete state.draftPromptDocs[temporarySessionId];
          if (
            state.draftAttachments[temporarySessionId] &&
            !state.draftAttachments[action.payload.id]
          ) {
            state.draftAttachments[action.payload.id] = state.draftAttachments[temporarySessionId];
          }
          delete state.draftAttachments[temporarySessionId];
          removeSessionFromState(state, temporarySessionId);
          state.chatSessions = state.chatSessions.filter(
            session => session.id !== temporarySessionId,
          );
          setSessionStreaming(state, temporarySessionId, false);
        }
        const summary = toSessionSummary(action.payload);
        if (summary.mode === CoworkSessionMode.Chat) {
          upsertSessionSummary(state.chatSessions, summary);
        } else {
          upsertSessionSummary(state.sessions, summary);
        }
        state.currentSession = {
          ...action.payload,
          messagesOffset: action.payload.messagesOffset ?? 0,
          totalMessages: action.payload.totalMessages ?? action.payload.messages.length,
        };
        state.currentSessionId = action.payload.id;
        cacheStreamingSession(state, state.currentSession);
        markSessionRead(state, action.payload.id);
      },
    },

    updateSessionStatus(
      state,
      action: PayloadAction<{
        sessionId: string;
        status: CoworkSessionStatus;
        recovered?: boolean;
      }>,
    ) {
      const { sessionId, status } = action.payload;
      setSessionStreaming(state, sessionId, status === CoworkSessionStatusValue.Running);

      const updatedAt = Date.now();
      updateSessionSummary(state.sessions, sessionId, session =>
        applySessionStatus(
          session,
          status,
          action.payload.recovered ? session.updatedAt : updatedAt,
        ),
      );
      updateSessionSummary(state.chatSessions, sessionId, session =>
        applySessionStatus(
          session,
          status,
          action.payload.recovered ? session.updatedAt : updatedAt,
        ),
      );

      // Update current session if applicable
      if (state.currentSession?.id === sessionId) {
        state.currentSession.status = status;
        if (!action.payload.recovered) state.currentSession.updatedAt = updatedAt;
        if (status === CoworkSessionStatusValue.Running) {
          cacheStreamingSession(state, state.currentSession);
        }
      }

      if (status !== CoworkSessionStatusValue.Completed) {
        delete state.completedUnreadSessions[sessionId];
      } else if (!action.payload.recovered && state.currentSessionId !== sessionId) {
        state.completedUnreadSessions[sessionId] = true;
        markSessionUnread(state, sessionId);
      }
    },

    deleteSession(state, action: PayloadAction<string>) {
      delete state.draftAttachments[action.payload];
      delete state.draftPrompts[action.payload];
      delete state.draftPromptDocs[action.payload];
      removeSessionFromState(state, action.payload);
      state.chatSessions = state.chatSessions.filter(session => session.id !== action.payload);
      setSessionStreaming(state, action.payload, false);
    },

    deleteSessions(state, action: PayloadAction<string[]>) {
      removeSessionsFromState(state, action.payload);
      const sessionIdSet = new Set(action.payload);
      state.chatSessions = state.chatSessions.filter(session => !sessionIdSet.has(session.id));
      for (const sessionId of action.payload) {
        delete state.draftAttachments[sessionId];
        delete state.draftPrompts[sessionId];
        delete state.draftPromptDocs[sessionId];
        setSessionStreaming(state, sessionId, false);
      }
    },

    addMessage(state, action: PayloadAction<{ sessionId: string; message: CoworkMessage }>) {
      const { sessionId, message } = action.payload;

      if (message.type === 'tool_use') {
        const toolUseId = message.metadata?.toolUseId;
        if (typeof toolUseId === 'string') {
          delete state.toolActivitiesBySession[sessionId]?.[toolUseId];
          if (Object.keys(state.toolActivitiesBySession[sessionId] ?? {}).length === 0) {
            delete state.toolActivitiesBySession[sessionId];
          }
        }
      }

      const streamingSession = state.streamingSessions[sessionId];
      if (streamingSession) {
        const exists = streamingSession.messages.some(item => item.id === message.id);
        if (!exists) {
          streamingSession.messages.push(message);
          streamingSession.updatedAt = message.timestamp;
          streamingSession.totalMessages += 1;
        }
      }

      if (state.currentSession?.id === sessionId) {
        const exists = state.currentSession.messages.some(item => item.id === message.id);
        if (!exists) {
          state.currentSession.messages.push(message);
          state.currentSession.updatedAt = message.timestamp;
          state.currentSession.totalMessages += 1;
        }
      }

      const applyMessageTime = (session: CoworkSessionSummary) => {
        session.updatedAt = message.timestamp;
      };
      updateSessionSummary(state.sessions, sessionId, applyMessageTime);
      updateSessionSummary(state.chatSessions, sessionId, applyMessageTime);

      markSessionUnread(state, sessionId);
    },

    /** Apply a committed edit without discarding messages from the newly-started turn. */
    applyMessageReplacement(
      state,
      action: PayloadAction<{
        sessionId: string;
        removedMessageIds: string[];
        message: CoworkMessage;
        totalMessages: number;
      }>,
    ) {
      const { sessionId, removedMessageIds, message, totalMessages } = action.payload;
      const removed = new Set(removedMessageIds);
      const apply = (session: CoworkSession | null | undefined) => {
        if (session?.id !== sessionId) return;
        const firstRemoved = session.messages.findIndex(row => removed.has(row.id));
        const replacementIndex = session.messages.findIndex(row => row.id === message.id);
        const retained = session.messages.filter(
          (row, index) =>
            !removed.has(row.id) &&
            row.id !== message.id &&
            (firstRemoved < 0 ||
              index < firstRemoved ||
              row.sequence !== undefined ||
              (replacementIndex >= 0
                ? index > replacementIndex
                : row.timestamp > message.timestamp)),
        );
        const newRunIndex = retained.findIndex(row =>
          row.sequence !== undefined && message.sequence !== undefined
            ? row.sequence > message.sequence
            : row.timestamp > message.timestamp,
        );
        const position = newRunIndex < 0 ? retained.length : newRunIndex;
        retained.splice(position, 0, message);
        session.messages = retained;
        session.messagesOffset = Math.min(session.messagesOffset ?? 0, totalMessages - 1);
        session.totalMessages = totalMessages + retained.length - position - 1;
      };
      apply(state.currentSession);
      apply(state.streamingSessions[sessionId]);
    },

    /** Prepend older messages when user scrolls up to load more history. */
    prependMessages(
      state,
      action: PayloadAction<{ sessionId: string; messages: CoworkMessage[]; newOffset: number }>,
    ) {
      const { sessionId, messages, newOffset } = action.payload;
      if (state.currentSession?.id !== sessionId) return;
      if (messages.length === 0) return;
      const existingIds = new Set(state.currentSession.messages.map(m => m.id));
      const toInsert = messages.filter(m => !existingIds.has(m.id));
      state.currentSession.messages = [...toInsert, ...state.currentSession.messages];
      state.currentSession.messagesOffset = newOffset;
      cacheStreamingSession(state, state.currentSession);
    },

    updateMessageContent(state, action: PayloadAction<MessageContentUpdate>) {
      applyMessageContentUpdate(state, action.payload);
    },

    /**
     * Applies one RAF frame of stream deltas with a single store
     * notification, instead of one reducer pass per message (issue #141).
     */
    updateMessageContents(state, action: PayloadAction<MessageContentUpdate[]>) {
      for (const update of action.payload) {
        applyMessageContentUpdate(state, update);
      }
    },

    removeMessage(state, action: PayloadAction<{ sessionId: string; messageId: string }>) {
      const { sessionId, messageId } = action.payload;
      const dropFromSession = (session: CoworkSession | null | undefined): void => {
        if (!session || session.id !== sessionId) return;
        session.messages = session.messages.filter(message => message.id !== messageId);
        session.updatedAt = Date.now();
      };
      dropFromSession(state.currentSession);
      dropFromSession(state.streamingSessions[sessionId]);
    },

    updateToolActivity(
      state,
      action: PayloadAction<{ sessionId: string; event: CoworkToolActivityEvent }>,
    ) {
      const { sessionId, event } = action.payload;
      if (event.type === CoworkToolActivityEventType.Clear) {
        delete state.toolActivitiesBySession[sessionId];
        return;
      }
      if (event.type === CoworkToolActivityEventType.Remove) {
        delete state.toolActivitiesBySession[sessionId]?.[event.toolCallId];
        if (Object.keys(state.toolActivitiesBySession[sessionId] ?? {}).length === 0) {
          delete state.toolActivitiesBySession[sessionId];
        }
        return;
      }
      const sessionActivities = state.toolActivitiesBySession[sessionId] ?? {};
      sessionActivities[event.activity.toolCallId] = event.activity;
      state.toolActivitiesBySession[sessionId] = sessionActivities;
    },

    updateSessionPinned(
      state,
      action: PayloadAction<{ sessionId: string; pinned: boolean; pinOrder?: number | null }>,
    ) {
      const { sessionId, pinned, pinOrder } = action.payload;
      const patchSummary = (session: CoworkSessionSummary) => {
        session.pinned = pinned;
        session.pinOrder = pinned ? (pinOrder ?? session.pinOrder ?? null) : null;
      };
      updateSessionSummary(state.sessions, sessionId, patchSummary);
      updateSessionSummary(state.chatSessions, sessionId, patchSummary);
      if (state.currentSession?.id === sessionId) {
        state.currentSession.pinned = pinned;
        state.currentSession.pinOrder = pinned
          ? (pinOrder ?? state.currentSession.pinOrder ?? null)
          : null;
      }
    },

    updateSessionTitle(state, action: PayloadAction<{ sessionId: string; title: string }>) {
      const { sessionId, title } = action.payload;
      const updatedAt = Date.now();
      updateSessionSummary(state.sessions, sessionId, session => {
        session.title = title;
        session.updatedAt = updatedAt;
      });
      updateSessionSummary(state.chatSessions, sessionId, session => {
        session.title = title;
        session.updatedAt = updatedAt;
      });
      if (state.currentSession?.id === sessionId) {
        state.currentSession.title = title;
        state.currentSession.updatedAt = Date.now();
      }
    },

    updateCurrentSessionModelOverride(
      state,
      action: PayloadAction<{ sessionId: string; modelOverride: string }>,
    ) {
      const { sessionId, modelOverride } = action.payload;
      if (state.currentSession?.id !== sessionId) return;
      state.currentSession.modelOverride = modelOverride;
    },

    enqueuePendingPermission(state, action: PayloadAction<CoworkPermissionRequest>) {
      const alreadyQueued = state.pendingPermissions.some(
        permission => permission.requestId === action.payload.requestId,
      );
      if (alreadyQueued) return;
      state.pendingPermissions.push(action.payload);
    },

    dequeuePendingPermission(state, action: PayloadAction<{ requestId?: string } | undefined>) {
      const requestId = action.payload?.requestId;
      if (!requestId) {
        state.pendingPermissions.shift();
        return;
      }
      state.pendingPermissions = state.pendingPermissions.filter(
        permission => permission.requestId !== requestId,
      );
    },

    clearPendingPermissions(state) {
      state.pendingPermissions = [];
    },

    clearPendingPermissionsForSession(state, action: PayloadAction<string>) {
      state.pendingPermissions = state.pendingPermissions.filter(
        permission => permission.sessionId !== action.payload,
      );
    },

    setConfig(state, action: PayloadAction<CoworkConfig>) {
      state.config = action.payload;
    },

    updateConfig(state, action: PayloadAction<Partial<CoworkConfig>>) {
      state.config = { ...state.config, ...action.payload };
    },

    clearCurrentSession(state) {
      state.currentSessionId = null;
      state.currentSession = null;
      state.loadingSessionId = null;
    },

    clearCurrentSessionForWorkspaceChange(state) {
      state.currentSessionId = null;
      state.currentSession = null;
    },

    setDraftAttachments(
      state,
      action: PayloadAction<{ draftKey: string; attachments: DraftAttachment[] }>,
    ) {
      const { draftKey, attachments } = action.payload;
      if (attachments.length === 0) {
        delete state.draftAttachments[draftKey];
      } else {
        state.draftAttachments[draftKey] = attachments;
      }
    },

    addDraftAttachment(
      state,
      action: PayloadAction<{ draftKey: string; attachment: DraftAttachment }>,
    ) {
      const { draftKey, attachment } = action.payload;
      const existing = state.draftAttachments[draftKey] || [];
      if (existing.some(a => a.path === attachment.path)) return;
      state.draftAttachments[draftKey] = [...existing, attachment];
    },

    clearDraftAttachments(state, action: PayloadAction<string>) {
      delete state.draftAttachments[action.payload];
    },
  },
});

export const {
  setSessions,
  setHasMoreSessions,
  appendSessions,
  setChatSessions,
  setCurrentSessionId,
  setLoadingSessionId,
  clearLoadingSessionId,
  setCurrentSession,
  setDraftPrompt,
  requestPromptFocus,
  consumePromptFocus,
  recoverSession,
  setDraftAttachments,
  addDraftAttachment,
  clearDraftAttachments,
  addSession,
  updateSessionStatus,
  deleteSession,
  deleteSessions,
  addMessage,
  prependMessages,
  applyMessageReplacement,
  updateMessageContents,
  removeMessage,
  updateToolActivity,
  updateSessionPinned,
  updateSessionTitle,
  updateCurrentSessionModelOverride,
  clearCurrentSessionForWorkspaceChange,
  enqueuePendingPermission,
  dequeuePendingPermission,
  clearPendingPermissionsForSession,
  setConfig,
  updateConfig,
  clearCurrentSession,
} = coworkSlice.actions;

export default coworkSlice.reducer;
