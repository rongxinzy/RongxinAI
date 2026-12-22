// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';

import {
  DEFAULT_GITHUB_STAR_PROMPT_STATE,
  GITHUB_REPO_URL,
  GITHUB_STAR_PROMPT_MILESTONE,
  GITHUB_STAR_PROMPT_STORE_KEY,
  loadGitHubStarPromptState,
  markStarPromptDismissed,
  markStarPromptStarred,
  normalizeGitHubStarPromptState,
  openGitHubRepository,
  recordCompletedTask,
  saveGitHubStarPromptState,
  shouldShowGitHubLinks,
  shouldShowGitHubStarBanner,
} from './githubStarPrompt';

const storeGet = vi.fn<(key: string) => Promise<unknown>>();
const storeSet = vi.fn<(key: string, value: unknown) => Promise<void>>();
const openExternal = vi.fn<(url: string) => Promise<void>>();

beforeEach(() => {
  vi.clearAllMocks();
  storeGet.mockResolvedValue(null);
  storeSet.mockResolvedValue(undefined);
  openExternal.mockResolvedValue(undefined);
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      store: {
        get: storeGet,
        set: storeSet,
        remove: vi.fn(),
      },
      shell: {
        openExternal,
      },
    },
  });
});

describe('githubStarPrompt', () => {
  test('normalizes missing or malformed persisted state safely', () => {
    expect(normalizeGitHubStarPromptState(null)).toEqual(DEFAULT_GITHUB_STAR_PROMPT_STATE);
    expect(normalizeGitHubStarPromptState('bad')).toEqual(DEFAULT_GITHUB_STAR_PROMPT_STATE);
    expect(
      normalizeGitHubStarPromptState({
        completedTaskCount: -5,
        dismissed: 'yes',
        starred: 1,
      }),
    ).toEqual(DEFAULT_GITHUB_STAR_PROMPT_STATE);
    expect(
      normalizeGitHubStarPromptState({
        completedTaskCount: 4.9,
        dismissed: true,
        starred: false,
      }),
    ).toEqual({
      completedTaskCount: 4,
      dismissed: true,
      starred: false,
    });
  });

  test('respects enterprise, managed, and branding visibility flags', () => {
    expect(
      shouldShowGitHubLinks({
        isEnterpriseBuild: false,
        hasEnterpriseConfig: false,
        managedModelsOnly: false,
        enableCommunityAuth: true,
      }),
    ).toBe(true);

    expect(
      shouldShowGitHubLinks({
        isEnterpriseBuild: true,
        hasEnterpriseConfig: false,
        managedModelsOnly: false,
        enableCommunityAuth: true,
      }),
    ).toBe(false);

    expect(
      shouldShowGitHubLinks({
        isEnterpriseBuild: false,
        hasEnterpriseConfig: true,
        managedModelsOnly: false,
        enableCommunityAuth: true,
      }),
    ).toBe(false);

    expect(
      shouldShowGitHubLinks({
        isEnterpriseBuild: false,
        hasEnterpriseConfig: false,
        managedModelsOnly: true,
        enableCommunityAuth: true,
      }),
    ).toBe(false);

    expect(
      shouldShowGitHubLinks({
        isEnterpriseBuild: false,
        hasEnterpriseConfig: false,
        managedModelsOnly: false,
        enableCommunityAuth: false,
      }),
    ).toBe(false);
  });

  test('triggers only after reaching milestone and enforces all guardrails', () => {
    let state = { ...DEFAULT_GITHUB_STAR_PROMPT_STATE };
    const baseInput = {
      loaded: true,
      showGitHubLinks: true,
      isOnboarding: false,
      hasError: false,
      isTaskRunning: false,
    };

    for (let i = 0; i < GITHUB_STAR_PROMPT_MILESTONE - 1; i += 1) {
      state = recordCompletedTask(state);
      expect(shouldShowGitHubStarBanner({ ...baseInput, state })).toBe(false);
    }

    state = recordCompletedTask(state);
    expect(state.completedTaskCount).toBe(GITHUB_STAR_PROMPT_MILESTONE);
    expect(shouldShowGitHubStarBanner({ ...baseInput, state })).toBe(true);

    // Guardrails suppress the banner
    expect(shouldShowGitHubStarBanner({ ...baseInput, state, loaded: false })).toBe(false);
    expect(shouldShowGitHubStarBanner({ ...baseInput, state, showGitHubLinks: false })).toBe(false);
    expect(shouldShowGitHubStarBanner({ ...baseInput, state, isOnboarding: true })).toBe(false);
    expect(shouldShowGitHubStarBanner({ ...baseInput, state, hasError: true })).toBe(false);
    expect(shouldShowGitHubStarBanner({ ...baseInput, state, isTaskRunning: true })).toBe(false);

    // Dismissing or starring permanently suppresses the banner
    expect(
      shouldShowGitHubStarBanner({
        ...baseInput,
        state: markStarPromptDismissed(state),
      }),
    ).toBe(false);
    expect(
      shouldShowGitHubStarBanner({
        ...baseInput,
        state: markStarPromptStarred(state),
      }),
    ).toBe(false);
  });

  test('loads and saves state via localStore and opens repository externally', async () => {
    const saved = { completedTaskCount: 3, dismissed: true, starred: false };
    storeGet.mockResolvedValueOnce(saved);

    const loaded = await loadGitHubStarPromptState();
    expect(storeGet).toHaveBeenCalledWith(GITHUB_STAR_PROMPT_STORE_KEY);
    expect(loaded).toEqual(saved);

    await saveGitHubStarPromptState(saved);
    expect(storeSet).toHaveBeenCalledWith(GITHUB_STAR_PROMPT_STORE_KEY, saved);

    await openGitHubRepository();
    expect(openExternal).toHaveBeenCalledWith(GITHUB_REPO_URL);
  });
});
