// @vitest-environment jsdom
import { configureStore } from '@reduxjs/toolkit';
import { cleanup, render, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { CoworkSessionMode, CoworkSessionSource } from '../../../shared/cowork/constants';
import type { Workspace } from '../../../shared/workspace';
import coworkReducer, { setSessions } from '../../store/slices/coworkSlice';
import workspaceReducer, { setWorkspaces } from '../../store/slices/workspaceSlice';
import { WorkMode } from '../../store/workMode/constants';
import { CoworkSessionStatusValue, type CoworkSessionSummary } from '../../types/cowork';
import type { WorkspaceSidebarNode } from './types';
import { useWorkspaceSidebarState } from './useWorkspaceSidebarState';

const mocks = vi.hoisted(() => ({
  listSessionsForWorkspacePreview: vi.fn(),
  getItem: vi.fn(),
  setItem: vi.fn(),
}));

vi.mock('../../services/cowork', () => ({
  coworkService: {
    listSessionsForWorkspacePreview: (...args: unknown[]) =>
      mocks.listSessionsForWorkspacePreview(...args),
  },
}));
vi.mock('../../services/store', () => ({
  localStore: {
    getItem: (...args: unknown[]) => mocks.getItem(...args),
    setItem: (...args: unknown[]) => mocks.setItem(...args),
  },
}));
vi.mock('../../services/i18n', () => ({
  i18nService: {
    t: (key: string) => key,
    getLanguage: () => 'en',
    subscribe: () => () => {},
  },
}));

const workspace: Workspace = {
  id: 'workspace-default',
  name: 'Default',
  path: '/Users/test/.zhiyuan/scratch',
  folders: [],
  pinned: false,
  isHidden: false,
  createdAt: 1,
  updatedAt: 1,
};

const makeSummary = (
  id: string,
  mode: CoworkSessionMode,
  title: string,
  updatedAt: number,
): CoworkSessionSummary => ({
  id,
  title,
  status: CoworkSessionStatusValue.Completed,
  mode,
  pinned: false,
  workspaceId: workspace.id,
  agentId: 'main',
  source: CoworkSessionSource.Manual,
  createdAt: updatedAt,
  updatedAt,
});

function createTestStore(sessions: CoworkSessionSummary[]) {
  const testStore = configureStore({
    reducer: {
      cowork: coworkReducer,
      workspace: workspaceReducer,
    },
  });
  testStore.dispatch(setWorkspaces([workspace]));
  testStore.dispatch(setSessions(sessions));
  return testStore;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getItem.mockResolvedValue(null);
  mocks.setItem.mockResolvedValue(undefined);
});

afterEach(cleanup);

test('includes both work and legacy chat sessions in workspaceNodes and search results', async () => {
  const workSession = makeSummary('work-1', CoworkSessionMode.Work, 'Work task', 200);
  const legacyChatSession = makeSummary(
    'legacy-chat-1',
    CoworkSessionMode.Chat,
    'Legacy chat task',
    100,
  );
  mocks.listSessionsForWorkspacePreview.mockImplementation(
    async (
      _workspaceId: string,
      _limit: number,
      _offset: number,
      sources: CoworkSessionSource[],
    ) => ({
      success: true,
      sessions: sources.includes(CoworkSessionSource.Manual)
        ? [workSession, legacyChatSession]
        : [],
      hasMore: false,
    }),
  );

  let latestNodes: WorkspaceSidebarNode[] = [];
  const Harness = ({
    searchQuery = '',
    searchCorpus = [],
  }: {
    searchQuery?: string;
    searchCorpus?: CoworkSessionSummary[];
  }) => {
    const { workspaceNodes } = useWorkspaceSidebarState(WorkMode.Work, searchQuery, searchCorpus);
    latestNodes = workspaceNodes;
    return null;
  };

  const testStore = createTestStore([workSession, legacyChatSession]);
  const view = render(
    <Provider store={testStore}>
      <Harness />
    </Provider>,
  );

  await waitFor(() => {
    expect(latestNodes[0]?.tasks.map(task => task.id)).toEqual(['work-1', 'legacy-chat-1']);
  });

  view.rerender(
    <Provider store={testStore}>
      <Harness searchQuery="legacy" searchCorpus={[workSession, legacyChatSession]} />
    </Provider>,
  );

  await waitFor(() => {
    expect(latestNodes[0]?.tasks.map(task => task.id)).toEqual(['legacy-chat-1']);
  });
});
