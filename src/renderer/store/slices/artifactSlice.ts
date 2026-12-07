import { createSlice, PayloadAction } from '@reduxjs/toolkit';

import { ArtifactStageAction, type ArtifactStageEvent } from '../../../shared/cowork/artifacts';
import { normalizeFilePathForDedup } from '../../services/artifactPaths';
import { ArtifactRole, type Artifact } from '../../types/artifact';
import type { RootState } from '../index';

const DEFAULT_PANEL_WIDTH = 580;
const MIN_PANEL_WIDTH = 180;
/** Keep file-backed artifact bodies in memory only for the most recent sessions; older ones reload from disk on demand. */
const MAX_RETAINED_ARTIFACT_CONTENT_SESSIONS = 2;

export const ArtifactPanelView = {
  Files: 'files',
  Preview: 'preview',
} as const;
export type ArtifactPanelView = (typeof ArtifactPanelView)[keyof typeof ArtifactPanelView];
export type ArtifactActiveTab = 'preview' | 'code';
export const ArtifactLayoutMode = {
  Split: 'split',
  Workspace: 'workspace',
} as const;
export type ArtifactLayoutMode = (typeof ArtifactLayoutMode)[keyof typeof ArtifactLayoutMode];

interface ArtifactSessionViewState {
  selectedArtifactId: string | null;
  isPanelOpen: boolean;
  /** The user closed the panel explicitly in this session; only a newly added
   *  artifact may open it again by itself. */
  panelSuppressed: boolean;
  /** The user manually collapsed the panel or switched the active artifact
   *  during the current turn; subsequent model `present` calls update the list
   *  silently until the next user turn resets this flag. */
  userManualOverride: boolean;
  activeTab: ArtifactActiveTab;
  panelView: ArtifactPanelView;
  layoutMode: ArtifactLayoutMode;
}

interface ArtifactState {
  artifactsBySession: Record<string, Artifact[]>;
  recentSessionOrder: string[];
  activeProjectionBySession: Record<string, { taskId: string; runId: string | null } | undefined>;
  activeSessionId: string | null;
  viewStateBySession: Record<string, ArtifactSessionViewState>;
  selectedArtifactId: string | null;
  isPanelOpen: boolean;
  panelSuppressed: boolean;
  userManualOverride: boolean;
  activeTab: ArtifactActiveTab;
  panelView: ArtifactPanelView;
  panelWidth: number;
  layoutMode: ArtifactLayoutMode;
}

const initialState: ArtifactState = {
  artifactsBySession: {},
  recentSessionOrder: [],
  activeProjectionBySession: {},
  activeSessionId: null,
  viewStateBySession: {},
  selectedArtifactId: null,
  isPanelOpen: false,
  panelSuppressed: false,
  userManualOverride: false,
  activeTab: 'preview',
  panelView: ArtifactPanelView.Files,
  panelWidth: DEFAULT_PANEL_WIDTH,
  layoutMode: ArtifactLayoutMode.Split,
};

const DEFAULT_SESSION_VIEW_STATE: ArtifactSessionViewState = {
  selectedArtifactId: null,
  isPanelOpen: false,
  panelSuppressed: false,
  userManualOverride: false,
  activeTab: 'preview',
  panelView: ArtifactPanelView.Files,
  layoutMode: ArtifactLayoutMode.Split,
};

function getDefaultSessionViewState(): ArtifactSessionViewState {
  return { ...DEFAULT_SESSION_VIEW_STATE };
}

function saveActiveSessionView(state: ArtifactState) {
  if (!state.activeSessionId) return;

  state.viewStateBySession[state.activeSessionId] = {
    selectedArtifactId: state.selectedArtifactId,
    isPanelOpen: state.isPanelOpen,
    panelSuppressed: state.panelSuppressed,
    userManualOverride: state.userManualOverride,
    activeTab: state.activeTab,
    panelView: state.panelView,
    layoutMode: state.layoutMode,
  };
}

function restoreSessionView(state: ArtifactState, viewState: ArtifactSessionViewState) {
  state.selectedArtifactId = viewState.selectedArtifactId;
  state.isPanelOpen = viewState.isPanelOpen;
  state.panelSuppressed = viewState.panelSuppressed;
  state.userManualOverride = viewState.userManualOverride;
  state.activeTab = viewState.activeTab;
  state.panelView = viewState.panelView;
  state.layoutMode = viewState.layoutMode;
}

/** Field equality that treats absent (`undefined`) and explicit `null` anchors alike. */
function sameArtifactValue(a: unknown, b: unknown): boolean {
  return a === b || (a == null && b == null);
}

/** True when every field matches, ignoring key-presence differences. */
function sameArtifact(a: Artifact, b: Artifact): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (!sameArtifactValue(a[key as keyof Artifact], b[key as keyof Artifact])) return false;
  }
  return true;
}

/** Inline artifacts carry no declaration flag at all; keep them key-clean. */
function mergeDeclared(
  existing: boolean | undefined,
  incoming: boolean | undefined,
): boolean | undefined {
  if (existing === true || incoming === true) return true;
  if (existing === undefined && incoming === undefined) return undefined;
  return false;
}

/**
 * The one merge rule for artifact upserts, mirroring the main-process ledger
 * (`mergeLedgerRow` in src/main/artifactLedger/artifactLedger.ts):
 *
 * - Every touching event moves the anchor (id, messageId, toolCallId, runId)
 *   forward to that event; createdAt stays at first sighting.
 * - A file event refreshes file metadata and observed content, and may refresh
 *   the type only while the row is undeclared; it never touches declared
 *   metadata (declared flag, role, title).
 * - A declaration (incoming.declared) sets declared, the role, the type and
 *   the title when one was given.
 * - Observed content only replaces stored content when it is non-empty.
 */
function mergeArtifact(existing: Artifact, incoming: Artifact): Artifact {
  const isDeclaration = incoming.declared === true;
  const merged: Artifact = {
    ...existing,
    id: incoming.id,
    messageId: incoming.messageId,
    toolCallId: incoming.toolCallId ?? existing.toolCallId ?? null,
    runId: incoming.runId ?? existing.runId ?? null,
    taskId: incoming.taskId ?? existing.taskId,
    type: isDeclaration ? incoming.type : existing.declared ? existing.type : incoming.type,
    title: isDeclaration ? incoming.title || existing.title : existing.title,
    content: incoming.content !== '' ? incoming.content : existing.content,
    language: incoming.language ?? existing.language,
    fileName: incoming.fileName ?? existing.fileName,
    filePath: incoming.filePath ?? existing.filePath,
    source: incoming.source,
    role: isDeclaration ? incoming.role : existing.role,
    declared: mergeDeclared(existing.declared, incoming.declared),
    createdAt: existing.createdAt,
  };
  return sameArtifact(existing, merged) ? existing : merged;
}

/**
 * A merge reveals when the caller certified a live delivery (the artifact may
 * already be in the store from the persisted-seeding pass, in which case the
 * merge is a no-op), or when the merge itself completed a delivery: an
 * intermediate became a deliverable, or its previewable content arrived.
 */
function shouldRevealMergedArtifact(
  previous: Artifact,
  next: Artifact,
  revealRequested: boolean,
): boolean {
  // Only deliverables may open the panel by themselves, whatever the caller's
  // event says: a merged code block or an intermediate file never does.
  if (!revealRequested || next.role !== ArtifactRole.Deliverable) return false;
  if (next.declared === true) return true;
  return previous.role !== ArtifactRole.Deliverable || (!previous.content && Boolean(next.content));
}

/** What kind of event asked for the reveal; suppression only mutes promotions. */
const RevealKind = {
  /** The artifact was just added to the session. */
  New: 'new',
  /** An existing artifact grew (content, or a declaration arrived later). */
  Promotion: 'promotion',
} as const;
type RevealKind = (typeof RevealKind)[keyof typeof RevealKind];

function revealArtifactInPanel(
  state: ArtifactState,
  sessionId: string,
  kind: RevealKind,
  fallbackArtifactId: string,
) {
  // Only the artifact view the user is actually looking at may open itself; a
  // background session must not steal the panel.
  if (state.activeSessionId !== sessionId) return;
  // Respect an explicit close: only a newly added artifact opens the panel again,
  // a later merge into an artifact the user already dismissed does not.
  if (kind === RevealKind.Promotion && state.panelSuppressed) return;

  const artifacts = state.artifactsBySession[sessionId] ?? [];
  const deliverables = artifacts.filter(artifact => artifact.role === ArtifactRole.Deliverable);
  const selectedId =
    kind === RevealKind.Promotion
      ? fallbackArtifactId
      : // Newest first: a run may add several deliverables and the last one is the
        // one the user is waiting for.
        (deliverables[deliverables.length - 1]?.id ?? fallbackArtifactId);

  const wasOpen = state.isPanelOpen;
  state.panelSuppressed = false;
  state.selectedArtifactId = selectedId;
  state.isPanelOpen = true;
  // Keep the view the user is already in — a reveal must not pull them out of the
  // code tab or out of a previously chosen panel view.
  if (!wasOpen) {
    state.panelView = ArtifactPanelView.Preview;
    state.activeTab = 'preview';
  }
}

function pruneInactiveArtifactContents(state: ArtifactState, activeSessionId: string | null) {
  if (activeSessionId) {
    state.recentSessionOrder = [
      activeSessionId,
      ...state.recentSessionOrder.filter(id => id !== activeSessionId),
    ];
  }
  const retained = new Set(
    state.recentSessionOrder.slice(0, MAX_RETAINED_ARTIFACT_CONTENT_SESSIONS),
  );
  for (const [sessionId, artifacts] of Object.entries(state.artifactsBySession)) {
    if (retained.has(sessionId)) continue;
    for (const artifact of artifacts) {
      if (artifact.filePath && artifact.content) {
        artifact.content = '';
      }
    }
  }
}

const artifactSlice = createSlice({
  name: 'artifact',
  initialState,
  reducers: {
    activateSessionArtifactView(state, action: PayloadAction<string | null>) {
      const sessionId = action.payload;
      if (state.activeSessionId === sessionId) return;

      saveActiveSessionView(state);
      state.activeSessionId = sessionId;
      pruneInactiveArtifactContents(state, sessionId);
      restoreSessionView(
        state,
        sessionId
          ? (state.viewStateBySession[sessionId] ?? getDefaultSessionViewState())
          : getDefaultSessionViewState(),
      );
    },

    /**
     * `reveal` means the caller certifies this event as a delivery worth showing
     * (cowork: live ledger upserts of declared deliverables). The slice does not re-derive that
     * policy, so every surface states its own: cowork only reveals live declared
     * deliverables, the coding page keeps revealing its own stream artifacts.
     */
    addArtifact(
      state,
      action: PayloadAction<{ sessionId: string; artifact: Artifact; reveal?: boolean }>,
    ) {
      const { sessionId, artifact, reveal = false } = action.payload;
      const projection = state.activeProjectionBySession[sessionId];
      const projectedArtifact =
        projection?.runId && !artifact.taskId && !artifact.runId
          ? { ...artifact, taskId: projection.taskId, runId: projection.runId }
          : artifact;
      if (!state.artifactsBySession[sessionId]) {
        state.artifactsBySession[sessionId] = [];
      }
      const existing = state.artifactsBySession[sessionId].findIndex(
        candidate => candidate.id === projectedArtifact.id,
      );
      if (existing >= 0) {
        const old = state.artifactsBySession[sessionId][existing];
        const merged = mergeArtifact(old, projectedArtifact);
        if (merged !== old) {
          state.artifactsBySession[sessionId][existing] = merged;
        }
        if (shouldRevealMergedArtifact(old, merged, reveal)) {
          revealArtifactInPanel(state, sessionId, RevealKind.Promotion, merged.id);
        }
        return;
      }

      // Deduplicate by filePath: if another artifact with same filePath already exists, update it
      if (projectedArtifact.filePath) {
        const normalizedPath = normalizeFilePathForDedup(projectedArtifact.filePath);
        const dupIndex = state.artifactsBySession[sessionId].findIndex(
          a => a.filePath && normalizeFilePathForDedup(a.filePath) === normalizedPath,
        );
        if (dupIndex >= 0) {
          const old = state.artifactsBySession[sessionId][dupIndex];
          const merged = mergeArtifact(old, projectedArtifact);
          if (merged !== old) {
            state.artifactsBySession[sessionId][dupIndex] = merged;
          }
          if (shouldRevealMergedArtifact(old, merged, reveal)) {
            revealArtifactInPanel(state, sessionId, RevealKind.Promotion, merged.id);
          }
          return;
        }
      }

      state.artifactsBySession[sessionId].push(projectedArtifact);
      if (reveal && projectedArtifact.role === ArtifactRole.Deliverable) {
        revealArtifactInPanel(state, sessionId, RevealKind.New, projectedArtifact.id);
      }
    },

    setActiveArtifactProjection(
      state,
      action: PayloadAction<{
        sessionId: string;
        taskId: string | null;
        runId: string | null;
      }>,
    ) {
      const { sessionId, taskId, runId } = action.payload;
      state.activeProjectionBySession[sessionId] = taskId ? { taskId, runId } : undefined;
    },

    selectArtifact(state, action: PayloadAction<string | null>) {
      state.selectedArtifactId = action.payload;
      if (action.payload) {
        state.panelSuppressed = false;
        state.userManualOverride = true;
        state.panelView = ArtifactPanelView.Preview;
        state.isPanelOpen = true;
        state.activeTab = 'preview';
      }
    },

    togglePanel(state) {
      state.isPanelOpen = !state.isPanelOpen;
      if (!state.isPanelOpen) {
        state.layoutMode = ArtifactLayoutMode.Split;
        state.panelSuppressed = true;
        state.userManualOverride = true;
        return;
      }

      state.panelSuppressed = false;
      // 2026/09/17 lixiang  打开面板且仅有一个交付物时，直接进入该文件预览
      if (!state.activeSessionId) return;
      const sessionArtifacts = state.artifactsBySession[state.activeSessionId] ?? [];
      const deliverables = sessionArtifacts.filter(
        artifact => artifact.role === ArtifactRole.Deliverable,
      );
      const candidates = deliverables.length > 0 ? deliverables : sessionArtifacts;
      if (candidates.length === 1) {
        state.selectedArtifactId = candidates[0].id;
        state.panelView = ArtifactPanelView.Preview;
        state.activeTab = 'preview';
      }
    },

    closePanel(state) {
      state.isPanelOpen = false;
      state.panelSuppressed = true;
      state.userManualOverride = true;
      state.layoutMode = ArtifactLayoutMode.Split;
    },

    resetArtifactStageUserOverride(state, action: PayloadAction<string>) {
      const sessionId = action.payload;
      if (state.activeSessionId === sessionId) {
        state.userManualOverride = false;
        state.panelSuppressed = false;
      }
      const saved = state.viewStateBySession[sessionId];
      if (saved) {
        saved.userManualOverride = false;
        saved.panelSuppressed = false;
      }
    },

    applyArtifactStageEvent(state, action: PayloadAction<ArtifactStageEvent>) {
      const event = action.payload;
      const sessionId = event.scopeId;
      switch (event.action) {
        case ArtifactStageAction.Present: {
          if (state.activeSessionId !== sessionId) return;
          if (state.userManualOverride) return;
          const artifacts = state.artifactsBySession[sessionId] ?? [];
          if (artifacts.length === 0) return;

          let target: Artifact | undefined;
          if (event.activeArtifactId) {
            target = artifacts.find(a => a.id === event.activeArtifactId);
          }
          if (!target && event.activePath) {
            const normalizedTarget = normalizeFilePathForDedup(event.activePath);
            target = artifacts.find(
              a => a.filePath && normalizeFilePathForDedup(a.filePath) === normalizedTarget,
            );
          }
          if (!target) {
            const deliverables = artifacts.filter(a => a.role === ArtifactRole.Deliverable);
            target = deliverables[deliverables.length - 1] ?? artifacts[artifacts.length - 1];
          }
          if (!target) return;

          const wasOpen = state.isPanelOpen;
          state.panelSuppressed = false;
          state.selectedArtifactId = target.id;
          state.isPanelOpen = true;
          if (!wasOpen) {
            state.panelView = ArtifactPanelView.Preview;
            state.activeTab = 'preview';
          }
          return;
        }

        case ArtifactStageAction.Remove: {
          const existing = state.artifactsBySession[sessionId];
          if (!existing || existing.length === 0 || event.filePaths.length === 0) return;
          const removeKeys = new Set(event.filePaths.map(normalizeFilePathForDedup));
          const removedIds = new Set<string>();
          const remaining = existing.filter(artifact => {
            if (artifact.filePath && removeKeys.has(normalizeFilePathForDedup(artifact.filePath))) {
              removedIds.add(artifact.id);
              return false;
            }
            return true;
          });
          if (removedIds.size === 0) return;
          state.artifactsBySession[sessionId] = remaining;

          if (
            state.activeSessionId === sessionId &&
            state.selectedArtifactId &&
            removedIds.has(state.selectedArtifactId)
          ) {
            state.selectedArtifactId = null;
            state.panelView = ArtifactPanelView.Files;
          }
          const saved = state.viewStateBySession[sessionId];
          if (saved?.selectedArtifactId && removedIds.has(saved.selectedArtifactId)) {
            saved.selectedArtifactId = null;
            saved.panelView = ArtifactPanelView.Files;
          }
          return;
        }

        case ArtifactStageAction.Collapse: {
          if (state.activeSessionId === sessionId) {
            if (state.userManualOverride) return;
            state.isPanelOpen = false;
            state.layoutMode = ArtifactLayoutMode.Split;
            return;
          }
          const saved = state.viewStateBySession[sessionId];
          if (saved && !saved.userManualOverride) {
            saved.isPanelOpen = false;
            saved.layoutMode = ArtifactLayoutMode.Split;
          }
          return;
        }
      }
    },

    setActiveTab(state, action: PayloadAction<ArtifactActiveTab>) {
      state.activeTab = action.payload;
    },

    setPanelView(state, action: PayloadAction<ArtifactPanelView>) {
      state.panelView = action.payload;
    },

    setPanelWidth(state, action: PayloadAction<number>) {
      state.panelWidth = Math.max(MIN_PANEL_WIDTH, action.payload);
    },

    setArtifactLayoutMode(state, action: PayloadAction<ArtifactLayoutMode>) {
      state.layoutMode = action.payload;
    },

    clearSessionArtifacts(state, action: PayloadAction<string>) {
      const sessionId = action.payload;
      delete state.artifactsBySession[sessionId];
      delete state.activeProjectionBySession[sessionId];
      delete state.viewStateBySession[sessionId];
      state.recentSessionOrder = state.recentSessionOrder.filter(id => id !== sessionId);
      if (state.activeSessionId === sessionId) {
        restoreSessionView(state, getDefaultSessionViewState());
      }
    },
  },
});

export const {
  activateSessionArtifactView,
  addArtifact,
  applyArtifactStageEvent,
  setActiveArtifactProjection,
  selectArtifact,
  togglePanel,
  closePanel,
  resetArtifactStageUserOverride,
  setActiveTab,
  setPanelView,
  setPanelWidth,
  setArtifactLayoutMode,
  clearSessionArtifacts,
} = artifactSlice.actions;

export const EMPTY_ARTIFACTS: Artifact[] = [];

export const selectSessionArtifacts = (state: RootState, sessionId: string): Artifact[] =>
  state.artifact.artifactsBySession[sessionId] ?? EMPTY_ARTIFACTS;

export const selectSelectedArtifact = (state: RootState): Artifact | null => {
  const id = state.artifact.selectedArtifactId;
  if (!id) return null;
  const activeSessionId = state.artifact.activeSessionId;
  if (activeSessionId) {
    return (
      state.artifact.artifactsBySession[activeSessionId]?.find(artifact => artifact.id === id) ??
      null
    );
  }
  for (const artifacts of Object.values(state.artifact.artifactsBySession)) {
    const found = artifacts.find(a => a.id === id);
    if (found) return found;
  }
  return null;
};

export const selectSessionSelectedArtifact = (
  state: RootState,
  sessionId: string | null,
): Artifact | null => {
  if (!sessionId) return null;
  const selectedArtifactId =
    state.artifact.activeSessionId === sessionId
      ? state.artifact.selectedArtifactId
      : state.artifact.viewStateBySession[sessionId]?.selectedArtifactId;
  if (!selectedArtifactId) return null;
  return (
    state.artifact.artifactsBySession[sessionId]?.find(
      artifact => artifact.id === selectedArtifactId,
    ) ?? null
  );
};

export const selectIsPanelOpen = (state: RootState): boolean => state.artifact.isPanelOpen;
const selectSessionViewState = (state: RootState, sessionId: string | undefined) => {
  if (!sessionId) return DEFAULT_SESSION_VIEW_STATE;
  if (state.artifact.activeSessionId === sessionId) {
    return state.artifact;
  }
  return state.artifact.viewStateBySession[sessionId] ?? DEFAULT_SESSION_VIEW_STATE;
};
export const selectIsSessionArtifactPanelOpen = (state: RootState, sessionId: string | undefined) =>
  selectSessionViewState(state, sessionId).isPanelOpen;
export const selectSessionArtifactLayoutMode = (state: RootState, sessionId: string | undefined) =>
  selectSessionViewState(state, sessionId).layoutMode;
export const selectPanelWidth = (state: RootState): number => state.artifact.panelWidth;
export const selectPanelView = (state: RootState): ArtifactPanelView => state.artifact.panelView;
export const selectActiveTab = (state: RootState): ArtifactActiveTab => state.artifact.activeTab;
export const selectArtifactLayoutMode = (state: RootState): ArtifactLayoutMode =>
  state.artifact.layoutMode;

export { DEFAULT_PANEL_WIDTH, MIN_PANEL_WIDTH };

export default artifactSlice.reducer;
