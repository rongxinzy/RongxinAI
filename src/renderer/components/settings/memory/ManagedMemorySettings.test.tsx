// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import {
  MemoryDeliveryStatus,
  MemoryKind,
  MemoryLifecycleStatus,
  MemoryScope,
  MemorySensitivity,
  MemorySourceKind,
  type ManagedMemoryRecord,
} from '../../../../shared/memory';
import { i18nService } from '../../../services/i18n';
import { store } from '../../../store';
import { setCurrentWorkspaceId, setWorkspaces } from '../../../store/slices/workspaceSlice';
import { ManagedMemorySettings } from './ManagedMemorySettings';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  resolveSessionTitles: vi.fn(),
  confirmCandidate: vi.fn(),
  createManual: vi.fn(),
  updateManual: vi.fn(),
  forget: vi.fn(),
  retryPending: vi.fn(),
}));

vi.mock('../../../services/memory', () => ({
  memoryService: {
    list: mocks.list,
    resolveSessionTitles: mocks.resolveSessionTitles,
    confirmCandidate: mocks.confirmCandidate,
    createManual: mocks.createManual,
    updateManual: mocks.updateManual,
    forget: mocks.forget,
    retryPending: mocks.retryPending,
  },
}));
vi.mock('../../../services/toastNotification', () => ({
  showAppErrorToast: vi.fn(),
  showAppSuccessToast: vi.fn(),
}));

const workspaceA = {
  id: 'project-a',
  name: 'Project Alpha',
  path: '/project-a',
  isHidden: false,
  createdAt: 1,
  updatedAt: 1,
};

const workspaceB = {
  id: 'project-b',
  name: 'Project Beta',
  path: '/project-b',
  isHidden: false,
  createdAt: 2,
  updatedAt: 2,
};

function record(id: string, overrides: Partial<ManagedMemoryRecord> = {}): ManagedMemoryRecord {
  return {
    id,
    memoryId: 1,
    projectId: workspaceA.id,
    scope: MemoryScope.Personal,
    sessionId: `session-${id}`,
    sourceKind: MemorySourceKind.Explicit,
    taskId: null,
    runId: null,
    artifactId: null,
    approvalId: null,
    status: MemoryLifecycleStatus.Active,
    title: `Title ${id}`,
    content: `Content ${id}`,
    kind: MemoryKind.Preference,
    topicKey: null,
    importance: 0.8,
    confidence: 0.9,
    sensitivity: MemorySensitivity.Normal,
    expiresAt: null,
    supersededBy: null,
    promotedFromLinkId: null,
    promotionSourceProjectId: null,
    promotionSourceSessionId: null,
    createdAt: '2026-08-18T01:00:00.000Z',
    updatedAt: '2026-08-18T01:00:00.000Z',
    deliveryStatus: MemoryDeliveryStatus.Completed,
    deliveryError: null,
    ...overrides,
  };
}

const personalActive = record('personal-active', {
  scope: MemoryScope.Personal,
  status: MemoryLifecycleStatus.Active,
  title: 'Reply style',
  content: 'Prefer concise replies',
});

const candidateRecord = record('candidate', {
  memoryId: null,
  scope: MemoryScope.Personal,
  status: MemoryLifecycleStatus.NeedsReview,
  title: 'Language',
  content: 'Use English for code comments',
});

const projectActive = record('project-active', {
  scope: MemoryScope.Project,
  status: MemoryLifecycleStatus.Active,
  title: 'Package manager',
  content: 'Always use bun in this repo',
});

const dateOptions: Intl.DateTimeFormatOptions = { dateStyle: 'medium' };
const englishDate = new Intl.DateTimeFormat('en-US', dateOptions).format(
  new Date(personalActive.updatedAt),
);
const chineseDate = new Intl.DateTimeFormat('zh-CN', dateOptions).format(
  new Date(personalActive.updatedAt),
);

beforeEach(() => {
  vi.clearAllMocks();
  i18nService.setLanguage('en', { persist: false });
  mocks.list.mockResolvedValue([personalActive, candidateRecord, projectActive]);
  mocks.resolveSessionTitles.mockResolvedValue([
    { sessionId: personalActive.sessionId, title: 'Morning sync' },
  ]);
  mocks.createManual.mockResolvedValue(personalActive);
  mocks.updateManual.mockResolvedValue(personalActive);
  mocks.forget.mockResolvedValue(true);
  mocks.retryPending.mockResolvedValue(1);
  store.dispatch(setWorkspaces([workspaceA]));
  store.dispatch(setCurrentWorkspaceId(workspaceA.id));
});

afterEach(() => {
  cleanup();
  i18nService.setLanguage('en', { persist: false });
  vi.restoreAllMocks();
});

test('shows candidates, switches scopes, updates language, and keeps editor drafts isolated', async () => {
  const NativeDateTimeFormat = Intl.DateTimeFormat;
  const format = vi.fn();
  const dateTimeFormat = vi
    .spyOn(Intl, 'DateTimeFormat')
    .mockImplementation(function DateTimeFormat(locales, options) {
      const formatter = new NativeDateTimeFormat(locales, options);
      const nativeFormat = formatter.format;
      Object.defineProperty(formatter, 'format', {
        value: (date: Date) => {
          format(date);
          return nativeFormat(date);
        },
      });
      return formatter;
    });

  render(
    <Provider store={store}>
      <ManagedMemorySettings workingDirectory={workspaceA.path} />
    </Provider>,
  );

  await screen.findByText(personalActive.content);
  expect(screen.getByText(candidateRecord.content)).toBeTruthy();
  expect(screen.getByText(englishDate)).toBeTruthy();
  expect(screen.queryByText(i18nService.t('managedMemoryRetryPending'))).toBeNull();
  expect(dateTimeFormat.mock.calls.filter(call => call[0] === 'en-US')).toHaveLength(1);

  // Typing in editor dialog must not re-render/reformat the memoized notebook list
  format.mockClear();
  fireEvent.click(screen.getByRole('button', { name: i18nService.t('managedMemoryCreate') }));
  fireEvent.change(screen.getByLabelText(i18nService.t('managedMemoryFieldContent')), {
    target: { value: 'Always run tests before merging' },
  });
  expect(format).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: i18nService.t('save') }));
  await act(async () => {});
  expect(mocks.createManual).toHaveBeenCalledWith(
    expect.objectContaining({
      scope: MemoryScope.Personal,
      title: 'Always run tests before merging',
      content: 'Always run tests before merging',
    }),
  );

  // Language switch updates dates and tab labels
  act(() => i18nService.setLanguage('zh', { persist: false }));
  expect(screen.getByText(chineseDate)).toBeTruthy();
  expect(screen.queryByText(englishDate)).toBeNull();

  // Confirm candidate
  let resolveConfirm: (() => void) | undefined;
  mocks.confirmCandidate.mockImplementation(
    () =>
      new Promise<void>(resolve => {
        resolveConfirm = resolve;
      }),
  );
  mocks.list.mockResolvedValueOnce([
    personalActive,
    { ...candidateRecord, status: MemoryLifecycleStatus.Active },
    projectActive,
  ]);
  const confirmButton = screen.getByRole('button', { name: i18nService.t('managedMemoryConfirm') });
  fireEvent.click(confirmButton);
  expect(confirmButton).toBeDisabled();
  await act(async () => resolveConfirm?.());
  expect(mocks.confirmCandidate).toHaveBeenCalledWith(candidateRecord.id);
});

test('shows retry banner only on failed sync and workspace selector only on Project tab with multiple workspaces', async () => {
  store.dispatch(setWorkspaces([workspaceA, workspaceB]));
  store.dispatch(setCurrentWorkspaceId(workspaceA.id));
  mocks.list.mockResolvedValue([
    personalActive,
    record('failed-project', {
      scope: MemoryScope.Project,
      status: MemoryLifecycleStatus.Active,
      deliveryStatus: MemoryDeliveryStatus.Failed,
      content: 'Needs sync retry',
    }),
  ]);

  render(
    <Provider store={store}>
      <ManagedMemorySettings workingDirectory={workspaceA.path} />
    </Provider>,
  );

  await screen.findByText(personalActive.content);
  const retryButton = screen.getByRole('button', {
    name: i18nService.t('managedMemoryRetryPending'),
  });
  fireEvent.click(retryButton);
  await act(async () => {});
  expect(mocks.retryPending).toHaveBeenCalledTimes(1);

  // Workspace selector hidden on Personal tab
  expect(screen.queryByLabelText(i18nService.t('managedMemoryWorkspaceLabel'))).toBeNull();

  // Switch to Project tab -> workspace selector appears
  fireEvent.click(screen.getByRole('tab', { name: i18nService.t('managedMemoryScopeProject') }));
  expect(screen.getByLabelText(i18nService.t('managedMemoryWorkspaceLabel'))).toBeTruthy();
  expect(screen.getByText('Needs sync retry')).toBeTruthy();
});
