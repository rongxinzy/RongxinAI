import { configureStore, type UnknownAction } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import {
  COWORK_SESSION_PAGE_SIZE,
  CoworkSessionMode,
  CoworkSessionSource,
} from '../../shared/cowork/constants';
import coworkReducer, { setHasMoreSessions, setSessions } from '../store/slices/coworkSlice';
import { CoworkSessionStatusValue, type CoworkSessionSummary } from '../types/cowork';
import { coworkService } from './cowork';

vi.mock('../store', () => ({
  store: {
    getState: () => testStore.getState(),
    dispatch: (action: UnknownAction) => testStore.dispatch(action),
  },
}));
vi.mock('./workspace', () => ({
  workspaceService: {
    isWorkspaceApiAvailable: () => true,
    promoteWorkspace: vi.fn(),
    refreshWorkspaces: vi.fn(),
  },
}));
vi.mock('./i18n', () => ({ i18nService: { t: (key: string) => key } }));
vi.mock('./coworkSessionRenderPreparation', () => ({ prepareCoworkSessionRender: vi.fn() }));

const makeStore = () =>
  configureStore({
    reducer: {
      cowork: coworkReducer,
      workspace: () => ({ currentWorkspaceId: 'workspace-default' }),
    },
  });

let testStore: ReturnType<typeof makeStore>;
const listSessions = vi.fn();

const makeSummary = (id: string, mode: CoworkSessionMode): CoworkSessionSummary => ({
  id,
  title: id,
  status: CoworkSessionStatusValue.Completed,
  mode,
  pinned: false,
  workspaceId: 'workspace-default',
  agentId: 'main',
  source: CoworkSessionSource.Manual,
  createdAt: 1,
  updatedAt: 1,
});

beforeEach(() => {
  vi.clearAllMocks();
  testStore = makeStore();
  (globalThis as { window?: unknown }).window = {
    electron: {
      cowork: { listSessions },
    },
  };
});

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

test('loadSessions omits mode filter and stores both work and legacy chat sessions', async () => {
  const mixed = [
    makeSummary('work-1', CoworkSessionMode.Work),
    makeSummary('legacy-chat-1', CoworkSessionMode.Chat),
  ];
  listSessions.mockResolvedValue({ success: true, sessions: mixed, hasMore: false });

  await coworkService.loadSessions(undefined, 'workspace-default');

  expect(listSessions).toHaveBeenCalledWith({
    limit: COWORK_SESSION_PAGE_SIZE,
    offset: 0,
    agentId: undefined,
    workspaceId: 'workspace-default',
  });
  expect(testStore.getState().cowork.sessions.map(session => session.id)).toEqual([
    'work-1',
    'legacy-chat-1',
  ]);
});

test('listSessionsForWorkspacePreview omits mode filter so workspace previews include legacy chat sessions', async () => {
  const sources = [CoworkSessionSource.Manual, CoworkSessionSource.Im];
  const mixed = [
    makeSummary('work-1', CoworkSessionMode.Work),
    makeSummary('legacy-chat-1', CoworkSessionMode.Chat),
  ];
  listSessions.mockResolvedValue({ success: true, sessions: mixed, hasMore: false });

  const result = await coworkService.listSessionsForWorkspacePreview(
    'workspace-default',
    6,
    0,
    sources,
  );

  expect(listSessions).toHaveBeenCalledWith({
    limit: 6,
    offset: 0,
    workspaceId: 'workspace-default',
    sources,
  });
  expect(result.sessions?.map(session => session.id)).toEqual(['work-1', 'legacy-chat-1']);
});

test('loadMoreSessions omits mode filter when paginating unified history', async () => {
  testStore.dispatch(setSessions([makeSummary('work-1', CoworkSessionMode.Work)]));
  testStore.dispatch(setHasMoreSessions(true));
  listSessions.mockResolvedValue({
    success: true,
    sessions: [makeSummary('legacy-chat-2', CoworkSessionMode.Chat)],
    hasMore: false,
  });

  const loaded = await coworkService.loadMoreSessions();

  expect(loaded).toBe(true);
  expect(listSessions).toHaveBeenCalledWith({
    limit: COWORK_SESSION_PAGE_SIZE,
    offset: 1,
    workspaceId: 'workspace-default',
  });
  expect(testStore.getState().cowork.sessions.map(session => session.id)).toEqual([
    'work-1',
    'legacy-chat-2',
  ]);
});
