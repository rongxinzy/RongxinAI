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

test('shows the brand and three About actions without version or update controls', async () => {
  render(
    createElement(AboutSettingsPanel, {
      setError: vi.fn(),
      setNoticeMessage: vi.fn(),
    }),
  );

  const website = 'http://www.shi-res.com/';
  expect(screen.getByText('秦曜政务智能体', { exact: true })).toBeVisible();
  expect(screen.getByText('Qinyao Government Services Agent', { exact: true })).toBeVisible();
  expect(screen.getByText('aboutTagline')).toBeVisible();
  const websiteLink = await screen.findByRole('link', { name: website });
  const instituteLink = screen.getByRole('link', { name: 'aboutCompanyName' });
  expect(websiteLink).toHaveAttribute('href', website);
  expect(instituteLink).toHaveAttribute('href', website);
  expect(screen.queryByRole('link', { name: 'aboutStarOnGithub' })).toBeNull();
  expect(screen.getAllByRole('link')).toHaveLength(2);
  expect(screen.getAllByRole('button')).toEqual([
    screen.getByRole('button', { name: 'aboutExportLogs' }),
  ]);
  expect(screen.queryByText('aboutVersion')).toBeNull();
  expect(screen.queryByText('updateSectionTitle')).toBeNull();
  expect(screen.queryByRole('switch')).toBeNull();
  expect(window.electron.appInfo.getVersion).not.toHaveBeenCalled();
  expect(window.electron.appUpdate.getChannel).not.toHaveBeenCalled();
  fireEvent.click(websiteLink);
  fireEvent.click(instituteLink);
  expect(openExternal.mock.calls).toEqual([[website], [website]]);
});
