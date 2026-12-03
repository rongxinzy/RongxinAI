import { createSlice, PayloadAction } from '@reduxjs/toolkit';

import type { Workspace } from '../../../shared/workspace';

interface WorkspaceState {
  workspaces: Workspace[];
  currentWorkspaceId: string | null;
  loading: boolean;
  pendingSidebarExpansionIds: string[];
}

const initialState: WorkspaceState = {
  workspaces: [],
  currentWorkspaceId: null,
  loading: false,
  pendingSidebarExpansionIds: [],
};

const workspaceSlice = createSlice({
  name: 'workspace',
  initialState,
  reducers: {
    setWorkspaces(state, action: PayloadAction<Workspace[]>) {
      state.workspaces = action.payload;
      if (
        state.currentWorkspaceId &&
        !action.payload.some(workspace => workspace.id === state.currentWorkspaceId)
      ) {
        state.currentWorkspaceId =
          action.payload.find(workspace => !workspace.isHidden)?.id ?? null;
      }
    },
    setCurrentWorkspaceId(state, action: PayloadAction<string | null>) {
      state.currentWorkspaceId = action.payload;
    },
    setWorkspaceLoading(state, action: PayloadAction<boolean>) {
      state.loading = action.payload;
    },
    requestSidebarWorkspaceExpansion(state, action: PayloadAction<string>) {
      const id = action.payload;
      if (state.workspaces.some(workspace => workspace.id === id && workspace.isHidden)) return;
      if (!state.pendingSidebarExpansionIds.includes(id)) state.pendingSidebarExpansionIds.push(id);
    },
    consumeSidebarWorkspaceExpansions(state, action: PayloadAction<string[]>) {
      state.pendingSidebarExpansionIds = state.pendingSidebarExpansionIds.filter(
        id => !action.payload.includes(id),
      );
    },
  },
});

export const {
  setWorkspaces,
  setCurrentWorkspaceId,
  setWorkspaceLoading,
  requestSidebarWorkspaceExpansion,
  consumeSidebarWorkspaceExpansions,
} = workspaceSlice.actions;
export default workspaceSlice.reducer;
