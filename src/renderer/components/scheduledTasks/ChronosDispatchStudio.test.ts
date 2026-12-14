// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { ScheduledTask, ScheduledTaskRunWithName } from '../../../scheduledTask/types';
import AllRunsHistory from './AllRunsHistory';
import TaskList from './TaskList';

const mockRunManually = vi.fn(async () => {});
const mockToggleTask = vi.fn(async () => null);
const mockLoadRuns = vi.fn(async () => {});
const mockLoadAllRuns = vi.fn(async () => {});
const mockPreflight = vi.fn(async () => null);

const sampleTask: ScheduledTask = {
  id: 'task-1',
  name: 'Morning Briefing',
  description: 'Daily summary',
  enabled: true,
  schedule: { kind: 'cron', expr: '0 9 * * *' },
  sessionTarget: 'isolated',
  wakeMode: 'now',
  payload: { kind: 'agentTurn', message: 'Summarize morning updates' },
  delivery: { mode: 'none' },
  workspaceId: 'ws-1',
  sessionKey: null,
  state: {
    nextRunAtMs: null,
    lastRunAtMs: Date.now() - 60_000,
    lastStatus: 'success',
    lastError: null,
    lastDurationMs: 4200,
    runningAtMs: null,
    consecutiveErrors: 0,
  },
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const sampleRuns: ScheduledTaskRunWithName[] = [
  {
    id: 'run-err',
    taskId: 'task-1',
    taskName: 'Morning Briefing',
    taskPayload: 'Summarize morning updates',
    sessionId: null,
    sessionKey: null,
    status: 'error',
    startedAt: '2026-12-01T09:00:00.000Z',
    finishedAt: '2026-12-01T09:00:03.000Z',
    durationMs: 3000,
    error: 'Upstream timeout after 3s',
  },
  {
    id: 'run-ok',
    taskId: 'task-1',
    taskName: 'Morning Briefing',
    taskPayload: 'Summarize morning updates',
    sessionId: 'sess-1',
    sessionKey: null,
    status: 'success',
    startedAt: '2026-11-30T09:00:00.000Z',
    finishedAt: '2026-11-30T09:00:04.200Z',
    durationMs: 4200,
    error: null,
  },
];

const mocks = vi.hoisted(() => ({
  state: {
    scheduledTask: {
      tasks: [] as ScheduledTask[],
      runs: {} as Record<string, ScheduledTaskRunWithName[]>,
      runsHasMore: {} as Record<string, boolean>,
      allRuns: [] as ScheduledTaskRunWithName[],
      allRunsHasMore: false,
      loading: false,
      listError: null as string | null,
    },
    workspace: {
      workspaces: [{ id: 'ws-1', name: 'Workspace One', path: '/projects/ws-one' }],
    },
  },
}));

vi.mock('react-redux', () => ({
  useSelector: (select: (state: unknown) => unknown) => select(mocks.state),
}));

vi.mock('../../services/i18n', () => ({
  i18nService: { t: (key: string) => key, getLanguage: () => 'en' },
}));

vi.mock('../../services/scheduledTask', () => ({
  scheduledTaskService: {
    runManually: (...args: unknown[]) => mockRunManually(...(args as [])),
    toggleTask: (...args: unknown[]) => mockToggleTask(...(args as [])),
    loadRuns: (...args: unknown[]) => mockLoadRuns(...(args as [])),
    loadAllRuns: (...args: unknown[]) => mockLoadAllRuns(...(args as [])),
    preflight: (...args: unknown[]) => mockPreflight(...(args as [])),
  },
}));

vi.mock('../markdown/StaticMarkdownContent', () => ({
  default: ({ content }: { content: string }) => createElement('div', null, content),
}));

vi.mock('./RunSessionModal', () => ({
  default: () => null,
}));

beforeEach(() => {
  Element.prototype.getAnimations ??= () => [];
  mocks.state.scheduledTask.tasks = [sampleTask];
  mocks.state.scheduledTask.allRuns = sampleRuns;
  mocks.state.scheduledTask.runs = { 'task-1': sampleRuns };
  mockRunManually.mockClear();
  mockToggleTask.mockClear();
  mockLoadRuns.mockClear();
  mockLoadAllRuns.mockClear();
});

afterEach(() => {
  cleanup();
});

test('TaskList renders hairline row with cron schedule, 7-dot sparkline, and triggers selection & actions', async () => {
  const user = userEvent.setup();
  const onSelectTask = vi.fn();
  const onRequestEdit = vi.fn();
  const onRequestDelete = vi.fn();

  render(
    createElement(TaskList, {
      selectedTaskId: null,
      onSelectTask,
      onRequestEdit,
      onRequestDelete,
    }),
  );

  expect(screen.getByText('Morning Briefing')).toBeVisible();
  expect(screen.getByTitle('0 9 * * *')).toBeVisible();
  expect(screen.getByLabelText('1/2 scheduledTasksStatusSuccess')).toBeVisible();

  await user.click(screen.getByRole('button', { name: /^Morning Briefing/ }));
  expect(onSelectTask).toHaveBeenCalledWith('task-1');

  await user.click(screen.getByRole('button', { name: 'scheduledTasksRun: Morning Briefing' }));
  expect(mockRunManually).toHaveBeenCalledWith('task-1');

  await user.click(screen.getByRole('button', { name: 'scheduledTasksEdit: Morning Briefing' }));
  expect(onRequestEdit).toHaveBeenCalledWith('task-1');

  await user.click(screen.getByRole('button', { name: 'scheduledTasksDelete: Morning Briefing' }));
  expect(onRequestDelete).toHaveBeenCalledWith('task-1', 'Morning Briefing');
});

test('TaskList empty state shows templates without duplicating top creation buttons', () => {
  mocks.state.scheduledTask.tasks = [];

  render(
    createElement(TaskList, {
      selectedTaskId: null,
      onRequestEdit: vi.fn(),
      onRequestDelete: vi.fn(),
      onSelectTemplate: vi.fn(),
    }),
  );

  expect(screen.getByText('scheduledTasksEmptyState')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'scheduledTasksNewTask' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'scheduledTasksCreateByChat' })).toBeNull();
  expect(screen.getByText('taskTemplateSectionTitle')).toBeVisible();
});

test('AllRunsHistory renders timeline and expands inline failure diagnostics with retry action', async () => {
  const user = userEvent.setup();

  render(createElement(AllRunsHistory));

  expect(mockLoadAllRuns).toHaveBeenCalled();
  expect(screen.getAllByText('Morning Briefing')).toHaveLength(2);

  const diagToggle = screen.getByRole('button', { name: /scheduledTasksViewFailureDetails/ });
  expect(diagToggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText('Upstream timeout after 3s')).toBeNull();

  await user.click(diagToggle);
  expect(diagToggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('Upstream timeout after 3s')).toBeVisible();
  expect(screen.getByText('Summarize morning updates')).toBeVisible();

  await user.click(screen.getByRole('button', { name: 'scheduledTasksRun' }));
  expect(mockRunManually).toHaveBeenCalledWith('task-1');
});
