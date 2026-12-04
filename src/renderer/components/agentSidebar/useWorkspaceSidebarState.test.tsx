// @vitest-environment jsdom
import { configureStore, type UnknownAction } from '@reduxjs/toolkit';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import {
  CoworkExecutionMode,
  CoworkSessionMode,
  CoworkSessionSource,
} from '../../../shared/cowork/constants';
import type { Workspace } from '../../../shared/workspace';
import { coworkService } from '../../services/cowork';
import coworkReducer, {
  addSession,
  deleteSessions,
  setCurrentSession,
  setSessions,
} from '../../store/slices/coworkSlice';
import workspaceReducer, { setWorkspaces } from '../../store/slices/workspaceSlice';
import { WorkMode } from '../../store/workMode/constants';
import {
  CoworkSessionStatusValue,
  type CoworkSession,
  type CoworkSessionSummary,
} from '../../types/cowork';
import type { WorkspaceSidebarNode } from './types';
import { useWorkspaceSidebarState, WORKSPACE_SIDEBAR_STATE_KEY } from './useWorkspaceSidebarState';

const mocks = vi.hoisted(() => ({
  listSessionsForWorkspacePreview: vi.fn(),
  getItem: vi.fn(),
  setItem: vi.fn(),
  startSession: vi.fn(),
}));

let serviceStore: ReturnType<typeof createTestStore>;

vi.mock('../../store', () => ({
  store: {
    dispatch: (action: UnknownAction) => serviceStore.dispatch(action),
    getState: () => serviceStore.getState(),
  },
}));
vi.mock('../../services/workspace', () => ({
  workspaceService: {
    isWorkspaceApiAvailable: () => true,
    promoteWorkspace: vi.fn(),
    refreshWorkspaces: vi.fn(),
  },
}));
vi.mock('../../services/toastNotification', () => ({ showAppToast: vi.fn() }));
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
  mocks.listSessionsForWorkspacePreview.mockResolvedValue({
    success: true,
    sessions: [],
    hasMore: false,
  });
  vi.spyOn(coworkService, 'listSessionsForWorkspacePreview').mockImplementation(
    mocks.listSessionsForWorkspacePreview,
  );
  vi.stubGlobal('electron', { cowork: { startSession: mocks.startSession } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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

const storedEmptyPreference = {
  expandedWorkspaceIds: [],
  expandedTaskListWorkspaceIds: [],
};
const otherWorkspace = { ...workspace, id: 'workspace-other', path: '/other' };

const makeWorkSession = (id: string): CoworkSession => ({
  ...makeSummary(id, CoworkSessionMode.Work, 'Work task', 200),
  workspaceId: workspace.id,
  agentId: 'main',
  cwd: workspace.path,
  executionMode: CoworkExecutionMode.Local,
  systemPrompt: '',
  modelOverride: '',
  activeSkillIds: [],
  messages: [],
  messagesOffset: 0,
  totalMessages: 0,
});

const renderHarness = () => {
  let latest!: ReturnType<typeof useWorkspaceSidebarState>;
  const Harness = () => {
    latest = useWorkspaceSidebarState();
    return null;
  };
  const view = render(
    <Provider store={serviceStore}>
      <Harness />
    </Provider>,
  );
  return {
    get state() {
      return latest;
    },
    get target() {
      return latest.workspaceNodes.find(node => node.id === workspace.id);
    },
    view,
  };
};

test('reloads both session groups when a removed workspace is reopened with the same ID', async () => {
  const oldSession = {
    ...makeSummary('old-work', CoworkSessionMode.Work, 'Old task', 100),
    source: CoworkSessionSource.Manual,
  };
  const oldScheduled = {
    ...oldSession,
    id: 'old-scheduled',
    source: CoworkSessionSource.Scheduled,
  };
  const keptSession = { ...oldSession, id: 'kept-work', workspaceId: otherWorkspace.id };
  serviceStore = createTestStore([oldSession, oldScheduled, keptSession]);
  serviceStore.dispatch(setWorkspaces([otherWorkspace, workspace]));
  let removed = false;
  mocks.listSessionsForWorkspacePreview.mockImplementation(
    async (id: string, _limit: number, _offset: number, sources: CoworkSessionSource[]) => {
      const sessions = id === otherWorkspace.id ? [keptSession] : [oldSession, oldScheduled];
      const isRemoved = id === workspace.id && removed;
      return {
        success: true,
        sessions: isRemoved ? [] : sessions.filter(session => sources.includes(session.source)),
        hasMore: id === workspace.id && !removed,
      };
    },
  );
  const sidebar = renderHarness();
  await waitFor(() => {
    expect(sidebar.target?.tasks.map(task => task.id)).toEqual([oldSession.id]);
    expect(sidebar.target?.canExpandTasks).toBe(true);
    expect(sidebar.state.scheduledWorkspaceNodes[0]?.tasks.map(task => task.id)).toEqual([
      oldScheduled.id,
    ]);
  });

  removed = true;
  mocks.listSessionsForWorkspacePreview.mockClear();
  await act(async () => {
    serviceStore.dispatch(deleteSessions([oldSession.id, oldScheduled.id]));
    serviceStore.dispatch(setWorkspaces([otherWorkspace]));
    serviceStore.dispatch(setWorkspaces([otherWorkspace, workspace]));
  });

  expect(
    mocks.listSessionsForWorkspacePreview.mock.calls.map(([id, , offset, sources]) => [
      id,
      offset,
      sources,
    ]),
  ).toEqual([
    [workspace.id, 0, [CoworkSessionSource.Manual, CoworkSessionSource.Im]],
    [workspace.id, 0, [CoworkSessionSource.Scheduled]],
  ]);
  expect(sidebar.target?.tasks).toEqual([]);
  expect(sidebar.target?.canExpandTasks).toBe(false);
  expect(sidebar.state.scheduledWorkspaceNodes).toEqual([]);
  const other = sidebar.state.workspaceNodes.find(node => node.id === otherWorkspace.id);
  expect(other?.tasks.map(task => task.id)).toEqual([keptSession.id]);
  expect(other?.isExpanded).toBe(true);

  act(() => serviceStore.dispatch(addSession(makeWorkSession('new-work'))));
  expect(sidebar.target?.tasks.map(task => task.id)).toEqual(['new-work']);
});

test('ignores an old preview response while the reopened workspace is loading', async () => {
  const oldSession = makeSummary('old-work', CoworkSessionMode.Work, 'Old task', 100);
  const newSession = makeSummary('new-work', CoworkSessionMode.Work, 'New task', 200);
  const oldPreview = Promise.withResolvers<{ success: true; sessions: CoworkSessionSummary[] }>();
  const newPreview = Promise.withResolvers<{ success: true; sessions: CoworkSessionSummary[] }>();
  mocks.listSessionsForWorkspacePreview
    .mockReturnValueOnce(oldPreview.promise)
    .mockResolvedValueOnce({ success: true, sessions: [] })
    .mockReturnValueOnce(newPreview.promise);
  serviceStore = createTestStore([]);
  const sidebar = renderHarness();
  expect(sidebar.target?.isLoadingTasks).toBe(true);

  await act(async () => serviceStore.dispatch(setWorkspaces([])));
  await act(async () => serviceStore.dispatch(setWorkspaces([workspace])));
  expect(mocks.listSessionsForWorkspacePreview).toHaveBeenCalledTimes(4);

  await act(async () => oldPreview.resolve({ success: true, sessions: [oldSession] }));
  expect(sidebar.target?.isLoadingTasks).toBe(true);
  expect(sidebar.target?.tasks).toEqual([]);

  await act(async () => newPreview.resolve({ success: true, sessions: [newSession] }));
  expect(sidebar.target?.isLoadingTasks).toBe(false);
  expect(sidebar.target?.tasks.map(task => task.id)).toEqual([newSession.id]);
});

test('reveals the new session in its own workspace after sidebar preferences load', async () => {
  serviceStore = createTestStore([]);
  serviceStore.dispatch(setWorkspaces([otherWorkspace, workspace]));
  const preferences = Promise.withResolvers<null>();
  mocks.getItem.mockReturnValue(preferences.promise);
  const sidebar = renderHarness();
  const temporary = makeWorkSession('temp-work');
  const started = makeWorkSession('work-1');
  mocks.startSession.mockResolvedValue({ success: true, session: started });

  await act(async () => {
    serviceStore.dispatch(addSession(temporary));
    await coworkService.startSession({ prompt: 'Work task' }, temporary.id);
  });
  expect(sidebar.target?.isExpanded).toBe(false);
  expect(serviceStore.getState().workspace.pendingSidebarExpansionIds).toEqual([workspace.id]);

  preferences.resolve(null);
  await waitFor(() => {
    expect(sidebar.target?.isExpanded).toBe(true);
    expect(sidebar.target?.tasks.map(task => task.id)).toEqual([started.id]);
  });
  expect(sidebar.state.workspaceNodes.filter(node => node.isExpanded).map(node => node.id)).toEqual(
    [workspace.id],
  );
  expect(serviceStore.getState().workspace.pendingSidebarExpansionIds).toEqual([]);

  act(() => sidebar.state.toggleExpanded(workspace.id));
  expect(sidebar.target?.isExpanded).toBe(false);
  expect(mocks.setItem).toHaveBeenLastCalledWith(
    WORKSPACE_SIDEBAR_STATE_KEY,
    expect.objectContaining(storedEmptyPreference),
  );
  const [, persisted] = mocks.setItem.mock.lastCall!;
  sidebar.view.unmount();
  mocks.setItem.mockClear();
  mocks.getItem.mockResolvedValue(persisted);
  const remounted = renderHarness();
  await waitFor(() => expect(mocks.setItem).toHaveBeenCalled());
  expect(remounted.target?.isExpanded).toBe(false);
});

test('preserves the collapsed folder on startup failure and when opening an existing session', async () => {
  serviceStore = createTestStore([]);
  mocks.getItem.mockResolvedValue(storedEmptyPreference);
  const sidebar = renderHarness();
  await waitFor(() => expect(mocks.setItem).toHaveBeenCalled());
  const temporary = makeWorkSession('temp-work');
  const startup = Promise.withResolvers<{ success: false; error: string }>();
  mocks.startSession.mockReturnValue(startup.promise);

  let pending!: ReturnType<typeof coworkService.startSession>;
  act(() => {
    serviceStore.dispatch(addSession(temporary));
    pending = coworkService.startSession({ prompt: 'Work task' }, temporary.id);
  });
  expect(sidebar.target?.isExpanded).toBe(false);

  startup.resolve({ success: false, error: 'Startup failed' });
  await act(async () => {
    await expect(pending).resolves.toEqual({ session: null, error: 'Startup failed' });
  });
  expect(sidebar.target?.isExpanded).toBe(false);
  expect(sidebar.target?.tasks).toEqual([]);

  const scheduled = { ...makeWorkSession('old-scheduled'), source: CoworkSessionSource.Scheduled };
  act(() => serviceStore.dispatch(setCurrentSession(scheduled)));
  expect(sidebar.target?.isExpanded).toBe(false);
  expect(sidebar.state.scheduledWorkspaceNodes[0]?.tasks[0]?.isSelected).toBe(true);
  expect(sidebar.state.scheduledWorkspaceNodes[0]?.isExpanded).toBe(false);
});
