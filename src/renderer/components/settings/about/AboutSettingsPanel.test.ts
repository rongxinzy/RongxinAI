// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';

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

test('opens the official website and omits GitHub Star promotion', async () => {
  render(
    createElement(AboutSettingsPanel, {
      setError: vi.fn(),
      setNoticeMessage: vi.fn(),
    }),
  );

  const website = 'https://www.rongxzyai.com';
  const link = await screen.findByRole('link', { name: website });
  expect(link).toHaveAttribute('href', website);
  expect(screen.queryByRole('link', { name: 'aboutStarOnGithub' })).toBeNull();
  fireEvent.click(link);
  expect(openExternal).toHaveBeenCalledWith(website);
});
