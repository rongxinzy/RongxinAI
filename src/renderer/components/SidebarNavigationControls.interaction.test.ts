// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { SidebarNavigationControls } from './SidebarNavigationControls';

const mocks = vi.hoisted(() => ({
  state: {
    activity: { runs: [] as { status: string }[] },
  },
  clearWorkspaceSelection: vi.fn(async () => {}),
}));
vi.mock('react-redux', () => ({
  useSelector: (selector: (state: unknown) => unknown) => selector(mocks.state),
}));
vi.mock('../services/workspace', () => ({
  workspaceService: { clearWorkspaceSelection: mocks.clearWorkspaceSelection },
}));
vi.mock('../services/i18n', () => ({ i18nService: { t: (key: string) => key } }));
beforeEach(() => {
  mocks.state = { activity: { runs: [] } };
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const props = () => ({
  activeView: 'cowork' as const,
  onNewChat: vi.fn(),
  onShowExpert: vi.fn(),
  onShowLocalInference: vi.fn(),
  onShowScheduledTasks: vi.fn(),
  onShowActivity: vi.fn(),
  onPrefetchView: vi.fn(),
});

test('preserves new-task workspace cleanup and view navigation callbacks', async () => {
  const user = userEvent.setup();
  const handlers = props();
  render(createElement(SidebarNavigationControls, { ...handlers, activeView: 'scheduledTasks' }));
  await user.click(screen.getByTestId('sidebar-new-conversation'));
  expect(mocks.clearWorkspaceSelection).toHaveBeenCalledTimes(1);
  expect(handlers.onNewChat).toHaveBeenCalledTimes(1);
  expect(mocks.clearWorkspaceSelection.mock.invocationCallOrder[0]).toBeLessThan(
    handlers.onNewChat.mock.invocationCallOrder[0],
  );
  const views = [
    ['localInferenceTitle', handlers.onShowLocalInference, 'localInference'],
    ['scheduledTasks', handlers.onShowScheduledTasks, 'scheduledTasks'],
    ['activityTitle', handlers.onShowActivity, 'activity'],
    ['expert', handlers.onShowExpert, 'expert'],
  ] as const;
  for (const [label, callback, prefetch] of views) {
    const button = screen.getByRole('button', { name: label });
    handlers.onPrefetchView.mockClear();
    await user.hover(button);
    if (prefetch) expect(handlers.onPrefetchView).toHaveBeenCalledWith(prefetch);
    handlers.onPrefetchView.mockClear();
    button.focus();
    if (prefetch) expect(handlers.onPrefetchView).toHaveBeenCalledWith(prefetch);
    await user.keyboard('{Enter}');
    expect(callback).toHaveBeenCalledTimes(1);
  }
  expect(screen.getByRole('button', { name: 'scheduledTasks' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  expect(screen.getByTestId('sidebar-new-conversation')).not.toHaveAttribute('aria-current');
});

test('keeps managed-only navigation policy', () => {
  const handlers = props();
  render(createElement(SidebarNavigationControls, { ...handlers, managedModelsOnly: true }));
  expect(screen.queryByRole('button', { name: 'localInferenceTitle' })).toBeNull();
  expect(screen.getByRole('button', { name: 'scheduledTasks' })).toBeTruthy();
});

test('preserves activity running indicator and active highlighting', () => {
  mocks.state = {
    activity: { runs: [{ status: 'running' }] },
  };
  const handlers = props();
  render(createElement(SidebarNavigationControls, handlers));
  expect(
    screen.getByTestId('sidebar-view-activity').querySelector('span[aria-hidden="true"]'),
  ).toBeTruthy();
  expect(screen.getByTestId('sidebar-new-conversation')).toHaveAttribute('data-active', 'true');
});
