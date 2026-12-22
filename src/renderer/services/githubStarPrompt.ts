import { getBranding } from '../../shared/branding';
import { localStore } from './store';

export const GITHUB_REPO_URL = 'https://github.com/rongxinzy/RongxinAI';
export const GITHUB_STAR_PROMPT_MILESTONE = 3;
export const GITHUB_STAR_PROMPT_STORE_KEY = 'github.starPromptState.v1';

export interface GitHubStarPromptState {
  completedTaskCount: number;
  dismissed: boolean;
  starred: boolean;
}

export const DEFAULT_GITHUB_STAR_PROMPT_STATE: GitHubStarPromptState = {
  completedTaskCount: 0,
  dismissed: false,
  starred: false,
};

export interface GitHubLinksVisibilityInput {
  isEnterpriseBuild: boolean;
  hasEnterpriseConfig: boolean;
  managedModelsOnly: boolean;
  enableCommunityAuth?: boolean;
}

export interface GitHubStarBannerEligibilityInput {
  state: GitHubStarPromptState;
  loaded: boolean;
  showGitHubLinks: boolean;
  isOnboarding: boolean;
  hasError: boolean;
  isTaskRunning: boolean;
}

export function normalizeGitHubStarPromptState(raw: unknown): GitHubStarPromptState {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_GITHUB_STAR_PROMPT_STATE };
  }
  const record = raw as Partial<Record<keyof GitHubStarPromptState, unknown>>;
  const count =
    typeof record.completedTaskCount === 'number' &&
    Number.isFinite(record.completedTaskCount) &&
    record.completedTaskCount > 0
      ? Math.floor(record.completedTaskCount)
      : 0;
  return {
    completedTaskCount: count,
    dismissed: record.dismissed === true,
    starred: record.starred === true,
  };
}

export function shouldShowGitHubLinks(input: GitHubLinksVisibilityInput): boolean {
  const enableCommunityAuth =
    input.enableCommunityAuth ?? getBranding().features.enableCommunityAuth;
  return (
    !input.isEnterpriseBuild &&
    !input.hasEnterpriseConfig &&
    !input.managedModelsOnly &&
    enableCommunityAuth
  );
}

export function shouldShowGitHubStarBanner(input: GitHubStarBannerEligibilityInput): boolean {
  if (!input.loaded || !input.showGitHubLinks) return false;
  if (input.isOnboarding || input.hasError || input.isTaskRunning) return false;
  if (input.state.dismissed || input.state.starred) return false;
  return input.state.completedTaskCount >= GITHUB_STAR_PROMPT_MILESTONE;
}

export function recordCompletedTask(
  state: GitHubStarPromptState,
  delta = 1,
): GitHubStarPromptState {
  if (delta <= 0) return state;
  return {
    ...state,
    completedTaskCount: state.completedTaskCount + Math.floor(delta),
  };
}

export function markStarPromptDismissed(state: GitHubStarPromptState): GitHubStarPromptState {
  return {
    ...state,
    dismissed: true,
  };
}

export function markStarPromptStarred(state: GitHubStarPromptState): GitHubStarPromptState {
  return {
    ...state,
    starred: true,
  };
}

export async function loadGitHubStarPromptState(): Promise<GitHubStarPromptState> {
  const raw = await localStore.getItem<unknown>(GITHUB_STAR_PROMPT_STORE_KEY);
  return normalizeGitHubStarPromptState(raw);
}

export async function saveGitHubStarPromptState(state: GitHubStarPromptState): Promise<void> {
  await localStore.setItem(GITHUB_STAR_PROMPT_STORE_KEY, state);
}

export async function openGitHubRepository(): Promise<void> {
  await window.electron.shell.openExternal(GITHUB_REPO_URL);
}
