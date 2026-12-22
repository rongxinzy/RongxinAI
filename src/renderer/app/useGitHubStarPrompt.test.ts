// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ComponentType, type ReactNode } from 'react';
import { Provider } from 'react-redux';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { CoworkExecutionMode, CoworkSessionSource } from '../../shared/cowork/constants';
import { GITHUB_REPO_URL, GITHUB_STAR_PROMPT_STORE_KEY } from '../services/githubStarPrompt';
import { store } from '../store';
import { setCurrentSession, setSessions, updateSessionStatus } from '../store/slices/coworkSlice';
import { setModelServiceState } from '../store/slices/modelSlice';
import { CoworkSessionStatusValue, type CoworkSession } from '../types/cowork';
import { useGitHubStarPrompt } from './useGitHubStarPrompt';

const persistedStore = new Map<string, unknown>();
const openExternal = vi.fn<(url: string) => Promise<void>>();

const makeSession = (id: string, status: CoworkSession['status']): CoworkSession => ({
  id,
  title: `Task ${id}`,
  status,
  pinned: false,
  cwd: '/tmp/work',
  systemPrompt: '',
  modelOverride: '',
  executionMode: CoworkExecutionMode.Local,
  activeSkillIds: [],
  workspaceId: 'ws-1',
  agentId: 'main',
  source: CoworkSessionSource.Manual,
  messages: [],
  messagesOffset: 0,
  totalMessages: 0,
  createdAt: 1000,
  updatedAt: 1000,
});

const StoreProvider = Provider as ComponentType<{ store: typeof store; children?: ReactNode }>;
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(StoreProvider, { store }, children);

beforeEach(() => {
  vi.clearAllMocks();
  persistedStore.clear();
  openExternal.mockResolvedValue(undefined);
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      store: {
        get: vi.fn(async (key: string) => persistedStore.get(key) ?? null),
        set: vi.fn(async (key: string, value: unknown) => {
          persistedStore.set(key, value);
        }),
        remove: vi.fn(async (key: string) => {
          persistedStore.delete(key);
        }),
      },
      shell: {
        openExternal,
      },
    },
  });
  store.dispatch(setSessions([]));
  store.dispatch(setCurrentSession(null));
  store.dispatch(setModelServiceState('running'));
});

describe('useGitHubStarPrompt', () => {
  test('triggers after 3 successful tasks and ignores error/idle completions', async () => {
    const { result } = renderHook(
      () =>
        useGitHubStarPrompt({
          showGitHubLinks: true,
          isInitialized: true,
          bootScreenVisible: false,
          initError: null,
          hasPendingPermission: false,
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.visible).toBe(false));

    const runAndFinish = (id: string, finalStatus: CoworkSession['status']) => {
      act(() => {
        store.dispatch(setCurrentSession(makeSession(id, CoworkSessionStatusValue.Idle)));
        store.dispatch(
          updateSessionStatus({ sessionId: id, status: CoworkSessionStatusValue.Running }),
        );
      });
      act(() => {
        store.dispatch(updateSessionStatus({ sessionId: id, status: finalStatus }));
      });
    };

    // 1st completed task -> still hidden
    runAndFinish('task-1', CoworkSessionStatusValue.Completed);
    expect(result.current.visible).toBe(false);

    // Failed and stopped tasks do not count toward the milestone
    runAndFinish('task-err', CoworkSessionStatusValue.Error);
    runAndFinish('task-stop', CoworkSessionStatusValue.Idle);
    expect(result.current.visible).toBe(false);

    // 2nd completed task -> still hidden
    runAndFinish('task-2', CoworkSessionStatusValue.Completed);
    expect(result.current.visible).toBe(false);

    // 3rd completed task -> banner becomes visible
    runAndFinish('task-3', CoworkSessionStatusValue.Completed);
    await waitFor(() => expect(result.current.visible).toBe(true));

    // Guardrail: starting a new task hides the banner while active
    act(() => {
      store.dispatch(setCurrentSession(makeSession('task-4', CoworkSessionStatusValue.Idle)));
      store.dispatch(
        updateSessionStatus({ sessionId: 'task-4', status: CoworkSessionStatusValue.Running }),
      );
    });
    expect(result.current.visible).toBe(false);

    // Guardrail: error state keeps the banner hidden
    act(() => {
      store.dispatch(
        updateSessionStatus({ sessionId: 'task-4', status: CoworkSessionStatusValue.Error }),
      );
    });
    expect(result.current.visible).toBe(false);

    // Returning to a clean idle state makes it visible again until acted on
    act(() => {
      store.dispatch(setCurrentSession(null));
    });
    expect(result.current.visible).toBe(true);
  });

  test('persists dismissal across remounts (simulated app restart)', async () => {
    persistedStore.set(GITHUB_STAR_PROMPT_STORE_KEY, {
      completedTaskCount: 3,
      dismissed: false,
      starred: false,
    });

    const first = renderHook(
      () =>
        useGitHubStarPrompt({
          showGitHubLinks: true,
          isInitialized: true,
          bootScreenVisible: false,
          initError: null,
          hasPendingPermission: false,
        }),
      { wrapper },
    );

    await waitFor(() => expect(first.result.current.visible).toBe(true));

    act(() => {
      first.result.current.onDismiss();
    });
    expect(first.result.current.visible).toBe(false);
    first.unmount();

    // Simulated restart: hook remounts and reads persisted dismissal
    const second = renderHook(
      () =>
        useGitHubStarPrompt({
          showGitHubLinks: true,
          isInitialized: true,
          bootScreenVisible: false,
          initError: null,
          hasPendingPermission: false,
        }),
      { wrapper },
    );

    await waitFor(() => expect(second.result.current.visible).toBe(false));
    expect(persistedStore.get(GITHUB_STAR_PROMPT_STORE_KEY)).toEqual({
      completedTaskCount: 3,
      dismissed: true,
      starred: false,
    });
  });

  test('clicking Star opens GitHub externally and persists across restarts', async () => {
    persistedStore.set(GITHUB_STAR_PROMPT_STORE_KEY, {
      completedTaskCount: 3,
      dismissed: false,
      starred: false,
    });

    const first = renderHook(
      () =>
        useGitHubStarPrompt({
          showGitHubLinks: true,
          isInitialized: true,
          bootScreenVisible: false,
          initError: null,
          hasPendingPermission: false,
        }),
      { wrapper },
    );

    await waitFor(() => expect(first.result.current.visible).toBe(true));

    act(() => {
      first.result.current.onStar();
    });
    expect(openExternal).toHaveBeenCalledWith(GITHUB_REPO_URL);
    expect(first.result.current.visible).toBe(false);
    first.unmount();

    const second = renderHook(
      () =>
        useGitHubStarPrompt({
          showGitHubLinks: true,
          isInitialized: true,
          bootScreenVisible: false,
          initError: null,
          hasPendingPermission: false,
        }),
      { wrapper },
    );
    await waitFor(() => expect(second.result.current.visible).toBe(false));
  });

  test('respects onboarding, pending permission, and enterprise visibility guardrails', async () => {
    persistedStore.set(GITHUB_STAR_PROMPT_STORE_KEY, {
      completedTaskCount: 5,
      dismissed: false,
      starred: false,
    });

    const { result, rerender } = renderHook(
      (props: {
        showGitHubLinks: boolean;
        bootScreenVisible: boolean;
        hasPendingPermission: boolean;
      }) =>
        useGitHubStarPrompt({
          ...props,
          isInitialized: true,
          initError: null,
        }),
      {
        wrapper,
        initialProps: {
          showGitHubLinks: true,
          bootScreenVisible: true,
          hasPendingPermission: false,
        },
      },
    );

    await waitFor(() => expect(result.current.visible).toBe(false));

    rerender({
      showGitHubLinks: true,
      bootScreenVisible: false,
      hasPendingPermission: true,
    });
    expect(result.current.visible).toBe(false);

    rerender({
      showGitHubLinks: false,
      bootScreenVisible: false,
      hasPendingPermission: false,
    });
    expect(result.current.visible).toBe(false);

    rerender({
      showGitHubLinks: true,
      bootScreenVisible: false,
      hasPendingPermission: false,
    });
    expect(result.current.visible).toBe(true);
  });
});
