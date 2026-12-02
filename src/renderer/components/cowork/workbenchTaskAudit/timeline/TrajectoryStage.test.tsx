// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import {
  WorkbenchApprovalDecision,
  WorkbenchApprovalEffectStatus,
  WorkbenchApprovalRiskLevel,
  WorkbenchArtifactKind,
  WorkbenchArtifactProvenance,
  WorkbenchArtifactVerificationStatus,
  WorkbenchContractKind,
  WorkbenchExecutionStatus,
  WorkbenchRunEventType,
  WorkbenchRunTrigger,
  type WorkbenchApproval,
  type WorkbenchArtifact,
  type WorkbenchRun,
  type WorkbenchRunEvent,
  type WorkbenchTaskDetail,
} from '../../../../../shared/workbenchTask';
import { i18nService } from '../../../../services/i18n';
import { REPLAY_STEP_INTERVAL_MS } from '../constants';
import { WorkbenchTaskAuditView } from '../WorkbenchTaskAuditView';

const baseTime = Date.UTC(2026, 7, 20, 8, 0, 0);

const createRun = (id: string, attempt: number, status: WorkbenchRun['status']): WorkbenchRun => ({
  id,
  taskId: 'task-stage-1',
  attempt,
  status,
  trigger: WorkbenchRunTrigger.Message,
  startedAt: baseTime,
  endedAt: baseTime + 123_000,
  context: {
    model: 'gpt-5',
    provider: 'openai',
    reasoningProfile: 'high',
    workspaceRoot: '/workspace/demo',
    skillIds: ['office'],
  },
  failure: null,
  createdAt: baseTime,
  updatedAt: baseTime + 123_000,
});

const createEvent = (
  id: string,
  runId: string,
  type: WorkbenchRunEventType,
  sequence: number,
  offsetMs: number,
  payload: Record<string, unknown> = {},
): WorkbenchRunEvent => ({
  id,
  runId,
  sequence,
  type,
  payload,
  createdAt: baseTime + offsetMs,
});

const createApproval = (id: string, runId: string, offsetMs: number): WorkbenchApproval => ({
  id,
  taskId: 'task-stage-1',
  runId,
  toolCallId: `call-${id}`,
  toolName: 'write_file',
  riskLevel: WorkbenchApprovalRiskLevel.Reversible,
  decision: WorkbenchApprovalDecision.Pending,
  decisionSource: null,
  effectStatus: WorkbenchApprovalEffectStatus.NotStarted,
  idempotencyKey: `key-${id}`,
  request: { path: 'output/report.txt' },
  result: null,
  createdAt: baseTime + offsetMs,
  updatedAt: baseTime + offsetMs,
  decidedAt: null,
});

const createArtifact = (
  id: string,
  runId: string,
  reference: string,
  offsetMs: number,
): WorkbenchArtifact => ({
  id,
  taskId: 'task-stage-1',
  runId,
  kind: WorkbenchArtifactKind.File,
  mimeType: 'application/json',
  reference,
  contentHash: 'a249783279ab3e496449534bc5f47a274a3ffe67da7ed46b85f1e052fc2b755d',
  provenance: WorkbenchArtifactProvenance.Workspace,
  verificationStatus: WorkbenchArtifactVerificationStatus.Verified,
  metadata: {},
  createdAt: baseTime + offsetMs,
  updatedAt: baseTime + offsetMs,
});

const createRichDetail = (): WorkbenchTaskDetail => {
  const run1 = createRun('run-1', 1, WorkbenchExecutionStatus.Settled);
  return {
    task: {
      id: 'task-stage-1',
      sessionId: 'session-1',
      goal: 'Analyze quarterly metrics and export report',
      status: WorkbenchExecutionStatus.Settled,
      contract: { kind: WorkbenchContractKind.GenericWork },
      activeRunId: run1.id,
      createdAt: baseTime,
      updatedAt: baseTime + 123_000,
      endedAt: baseTime + 123_000,
    },
    runs: [run1],
    events: [
      createEvent('ev-1', run1.id, WorkbenchRunEventType.RunStarted, 1, 0, { tool: 'planner' }),
      createEvent('ev-2', run1.id, WorkbenchRunEventType.ToolRead, 2, 1200, { path: 'a.json' }),
      createEvent('ev-3', run1.id, WorkbenchRunEventType.ToolRead, 3, 2200, { path: 'b.json' }),
      createEvent('ev-4', run1.id, WorkbenchRunEventType.ToolRead, 4, 3200, { path: 'c.json' }),
    ],
    approvals: [createApproval('app-1', run1.id, 5000)],
    artifacts: [
      createArtifact(
        'art-1',
        run1.id,
        'furmark_analysis/reports/very-long-performance-analysis-result.json',
        8500,
      ),
    ],
  };
};

beforeEach(() => {
  i18nService.setLanguage('zh', { persist: false });
});

afterEach(() => {
  vi.useRealTimers();
});

test('selects cues via filmstrip beats and cue rail and updates spotlight stage', () => {
  const detail = createRichDetail();
  render(
    <WorkbenchTaskAuditView
      detail={detail}
      tasks={[detail.task]}
      loading={false}
      onSelectTask={vi.fn()}
    />,
  );

  // Cue 01 is initially active in the spotlight stage.
  const spotlight = screen.getByRole('region', { name: 'Spotlight stage inspector' });
  expect(within(spotlight).getByText('Cue 01 / 04')).toBeTruthy();

  // Select cue 03 (approval) via the filmstrip listbox options.
  const filmstripOptions = screen.getAllByRole('option');
  expect(filmstripOptions).toHaveLength(4);
  fireEvent.click(filmstripOptions[2]);

  expect(within(spotlight).getByText('Cue 03 / 04')).toBeTruthy();
  expect(within(spotlight).getByRole('heading', { name: 'write_file' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: i18nService.t('workbenchTaskApprove') })).toBeNull();
  expect(screen.queryByRole('button', { name: i18nService.t('workbenchTaskDeny') })).toBeNull();

  // Select cue 04 (artifact) via the cue rail.
  const rail = screen.getByRole('complementary', { name: 'Act and cue rail' });
  const longRef = 'furmark_analysis/reports/very-long-performance-analysis-result.json';
  const railArtifactText = within(rail).getByText(longRef);
  expect(railArtifactText).toHaveClass('truncate');
  fireEvent.click(railArtifactText);

  expect(within(spotlight).getByText('Cue 04 / 04')).toBeTruthy();
  expect(
    within(spotlight).getByRole('button', { name: i18nService.t('workbenchTaskCopyHash') }),
  ).toBeTruthy();
});

test('supports keyboard navigation on the filmstrip and replay toggle advancement', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const detail = createRichDetail();
  render(
    <WorkbenchTaskAuditView
      detail={detail}
      tasks={[detail.task]}
      loading={false}
      onSelectTask={vi.fn()}
    />,
  );

  const spotlight = screen.getByRole('region', { name: 'Spotlight stage inspector' });
  const filmstrip = screen.getByRole('listbox', { name: 'Trajectory cues' });

  // ArrowRight advances from Cue 01 -> Cue 02 (eventCluster).
  fireEvent.keyDown(filmstrip, { key: 'ArrowRight' });
  expect(within(spotlight).getByText('Cue 02 / 04')).toBeTruthy();
  expect(within(spotlight).getByText('a.json')).toBeTruthy();

  // ArrowLeft returns to Cue 01.
  fireEvent.keyDown(filmstrip, { key: 'ArrowLeft' });
  expect(within(spotlight).getByText('Cue 01 / 04')).toBeTruthy();

  // Toggle replay and verify interval advances cues automatically.
  const replayButton = screen.getByRole('button', { name: 'Play replay' });
  fireEvent.click(replayButton);
  expect(screen.getByRole('button', { name: 'Pause replay' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  act(() => {
    vi.advanceTimersByTime(REPLAY_STEP_INTERVAL_MS);
  });
  expect(within(spotlight).getByText('Cue 02 / 04')).toBeTruthy();

  act(() => {
    vi.advanceTimersByTime(REPLAY_STEP_INTERVAL_MS * 2);
  });
  expect(within(spotlight).getByText('Cue 04 / 04')).toBeTruthy();
});
