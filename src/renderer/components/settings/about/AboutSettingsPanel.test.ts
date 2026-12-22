// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { GITHUB_REPO_URL } from '../../../services/githubStarPrompt';
import AboutSettingsPanel from './AboutSettingsPanel';

const openExternal = vi.fn<(url: string) => Promise<void>>();
const isEnterprise = vi.fn<() => Promise<boolean>>();

vi.mock('../../../services/i18n', () => ({
  i18nService: {
    t: (key: string) => key,
  },
}));

vi.mock('../../../services/store', () => ({
  localStore: {
    getItem: vi.fn(async () => true),
    setItem: vi.fn(async () => undefined),
  },
}));

vi.mock('../../../app/useAppUpdateState', () => ({
  useAppUpdateState: () => ({
    status: 'idle',
    info: null,
    progress: null,
    errorMessage: null,
    failureStage: null,
    lastCheckedAt: null,
    lastInstallResult: null,
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  openExternal.mockResolvedValue(undefined);
  isEnterprise.mockResolvedValue(false);
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      appInfo: {
        getVersion: vi.fn(async () => '2026.7.16'),
        isEnterprise,
      },
      appUpdate: {
        getChannel: vi.fn(async () => 'stable'),
        setChannel: vi.fn(async () => 'stable'),
        checkNow: vi.fn(async () => undefined),
      },
      shell: {
        openExternal,
        showItemInFolder: vi.fn(async () => undefined),
      },
      log: {
        exportZip: vi.fn(async () => ({ success: true, canceled: true })),
      },
    },
  });
});

describe('AboutSettingsPanel GitHub Star link', () => {
  test('renders localized Star label and opens GitHub via shell.openExternal', async () => {
    render(
      createElement(AboutSettingsPanel, {
        setError: vi.fn(),
        setNoticeMessage: vi.fn(),
      }),
    );

    const link = await screen.findByRole('link', { name: 'aboutStarOnGithub' });
    expect(link.getAttribute('href')).toBe(GITHUB_REPO_URL);

    fireEvent.click(link);
    expect(openExternal).toHaveBeenCalledWith(GITHUB_REPO_URL);
  });

  test('hides GitHub Star link in enterprise or managed builds', async () => {
    isEnterprise.mockResolvedValue(true);

    const { rerender } = render(
      createElement(AboutSettingsPanel, {
        setError: vi.fn(),
        setNoticeMessage: vi.fn(),
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('link', { name: 'aboutStarOnGithub' })).toBeNull();
    });

    isEnterprise.mockResolvedValue(false);
    rerender(
      createElement(AboutSettingsPanel, {
        setError: vi.fn(),
        setNoticeMessage: vi.fn(),
        managedModelsOnly: true,
      }),
    );

    expect(screen.queryByRole('link', { name: 'aboutStarOnGithub' })).toBeNull();
  });
});
