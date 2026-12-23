import {
  createTestPiRuntime,
  adapter,
  mockSession,
  setupPiRuntimeAdapterSuite,
} from './piRuntimeAdapter.testHarness';
import { expect, test, vi } from 'vitest';
import { CoworkErrorKind } from '../../../common/coworkError';
import { PiAssistantStopReason, PiContentBlockType } from './piToolConstants';
import { t } from '../../i18n';
import Database from 'better-sqlite3';
import { WorkbenchTaskService } from '../../workbenchTask/taskService';
import { initializeWorkbenchTaskSchema } from '../../workbenchTask/schema';
import { WorkbenchExecutionStatus } from '../../../shared/workbenchTask';

setupPiRuntimeAdapterSuite();

test.each([
  ...[
    PiAssistantStopReason.Aborted,
    PiAssistantStopReason.ToolUse,
    PiAssistantStopReason.Length,
  ].map(stopReason => ({ stopReason, thinkingOnly: false })),
  { stopReason: PiAssistantStopReason.Stop, thinkingOnly: true },
  { stopReason: PiAssistantStopReason.Aborted, thinkingOnly: true },
])(
  'settling with $stopReason thinkingOnly=$thinkingOnly reports interruption without harness continuation',
  async ({ stopReason, thinkingOnly }) => {
    const complete = vi.fn();
    const error = vi.fn();
    adapter.on('complete', complete);
    adapter.on('error', error);
    await adapter.startSession('terminal-failure', 'Finish the task', { sessionMode: 'work' });
    const listener = mockSession.subscribe.mock.calls.at(-1)![0];
    // An earlier normal answer cannot make a later interrupted turn successful.
    for (const [index, reason] of [PiAssistantStopReason.Stop, stopReason].entries()) {
      listener({ type: 'turn_start' });
      listener({
        type: 'message_end',
        message: {
          role: 'assistant',
          content:
            index === 1 && thinkingOnly
              ? [{ type: PiContentBlockType.Thinking, thinking: 'Still thinking.' }]
              : [{ type: PiContentBlockType.Text, text: 'Partial result' }],
          stopReason: reason,
        },
      });
      listener({ type: 'agent_end' });
    }
    expect(error).not.toHaveBeenCalled();
    listener({ type: 'agent_settled' });
    await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
    expect(error.mock.calls[0][1].kind).toBe(
      stopReason === PiAssistantStopReason.Length
        ? CoworkErrorKind.OutputTruncated
        : stopReason === PiAssistantStopReason.Stop
          ? CoworkErrorKind.EmptyResponse
          : CoworkErrorKind.StreamInterrupted,
    );
    expect(error.mock.calls[0][1].message).toBe(
      t(
        stopReason === PiAssistantStopReason.Length
          ? 'coworkErrorOutputTruncated'
          : stopReason === PiAssistantStopReason.Stop
            ? 'taskThinkingOnly'
            : 'modelPoolStreamInterrupted',
      ),
    );
    expect(complete).not.toHaveBeenCalled();
    expect(mockSession.prompt).toHaveBeenCalledOnce();
  },
);

test('settling with length reports OutputTruncated rather than StreamInterrupted', async () => {
  const complete = vi.fn();
  const error = vi.fn();
  adapter.on('complete', complete);
  adapter.on('error', error);
  await adapter.startSession('terminal-length', 'Finish the task', { sessionMode: 'work' });
  const listener = mockSession.subscribe.mock.calls.at(-1)![0];
  listener({ type: 'turn_start' });
  listener({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'Truncated result' }],
      stopReason: PiAssistantStopReason.Length,
    },
  });
  listener({ type: 'agent_end' });
  listener({ type: 'agent_settled' });
  await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
  expect(error.mock.calls[0][1].kind).toBe(CoworkErrorKind.OutputTruncated);
  expect(error.mock.calls[0][1].message).toBe(t('coworkErrorOutputTruncated'));
  expect(complete).not.toHaveBeenCalled();
});

test('a native continuation can recover length before settlement', async () => {
  const complete = vi.fn();
  const error = vi.fn();
  adapter.on('complete', complete);
  adapter.on('error', error);
  await adapter.startSession('terminal-recovered', 'Finish the task', { sessionMode: 'work' });
  const listener = mockSession.subscribe.mock.calls.at(-1)![0];
  for (const stopReason of [PiAssistantStopReason.Length, PiAssistantStopReason.Stop]) {
    listener({ type: 'turn_start' });
    listener({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Result' }], stopReason },
    });
    listener({ type: 'agent_end' });
    expect(complete).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  }
  listener({ type: 'agent_settled' });
  await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce());
  expect(error).not.toHaveBeenCalled();
  expect(mockSession.prompt).toHaveBeenCalledOnce();
});

test('a settled response completes directly without a workbench verification gate', async () => {
  const db = new Database(':memory:');
  initializeWorkbenchTaskSchema(db);
  const service = new WorkbenchTaskService(db);
  const adapter = createTestPiRuntime({ workbenchTaskService: service });
  const complete = vi.fn();
  const error = vi.fn();
  adapter.on('complete', complete);
  adapter.on('error', error);
  try {
    await adapter.startSession('direct-completion', 'Finish the task', { sessionMode: 'work' });
    const listener = mockSession.subscribe.mock.calls.at(-1)![0];
    listener({ type: 'turn_start' });
    listener({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: PiContentBlockType.Text, text: 'Task finished.' }],
        stopReason: PiAssistantStopReason.Stop,
      },
    });
    listener({ type: 'agent_settled' });
    await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce());
    expect(error).not.toHaveBeenCalled();
    expect(service.getCurrent('direct-completion')!.runs[0].status).toBe(
      WorkbenchExecutionStatus.Settled,
    );
  } finally {
    adapter.stopAllSessions();
    db.close();
  }
});

test.each([
  { label: 'empty array', content: [] },
  { label: 'undefined', content: undefined },
  { label: 'whitespace-only text', content: [{ type: PiContentBlockType.Text, text: '  \n\t' }] },
])(
  'settling with stopReason=stop and $label content without thinking reports EmptyResponse and logs diagnostic',
  async ({ content }) => {
    const db = new Database(':memory:');
    initializeWorkbenchTaskSchema(db);
    const service = new WorkbenchTaskService(db);
    const runtime = createTestPiRuntime({ workbenchTaskService: service });
    const complete = vi.fn();
    const error = vi.fn();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    runtime.on('complete', complete);
    runtime.on('error', error);
    try {
      await runtime.startSession('empty-stop', 'Finish the task', { sessionMode: 'work' });
      const listener = mockSession.subscribe.mock.calls.at(-1)![0];
      listener({ type: 'turn_start' });
      listener({
        type: 'message_end',
        message: {
          role: 'assistant',
          model: 'glm-5.3-flash',
          content,
          stopReason: PiAssistantStopReason.Stop,
          rawStopReason: 'stop',
          usage: {
            input: 44,
            output: 0,
            cacheRead: 31,
            cacheWrite: 0,
            totalTokens: 44,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        },
      });
      listener({ type: 'agent_end' });
      listener({ type: 'agent_settled' });
      await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
      expect(error.mock.calls[0][1].kind).toBe(CoworkErrorKind.EmptyResponse);
      expect(error.mock.calls[0][1].message).toBe(t('coworkErrorEmptyResponse'));
      expect(
        warnSpy.mock.calls.some(
          ([line]) =>
            typeof line === 'string' &&
            line.includes('[PiRuntime] Assistant turn settled without a usable final reply') &&
            line.includes('sessionId=empty-stop') &&
            line.includes('model=glm-5.3-flash') &&
            line.includes('stopReason=stop') &&
            line.includes('rawStopReason=stop') &&
            line.includes('usage={input=44,output=0,cacheRead=31,total=44}') &&
            line.includes('thinkingBlocks=0'),
        ),
      ).toBe(true);
      expect(complete).not.toHaveBeenCalled();
      expect(service.getCurrent('empty-stop')!.runs[0].status).toBe(
        WorkbenchExecutionStatus.Failed,
      );
    } finally {
      warnSpy.mockRestore();
      runtime.stopAllSessions();
      db.close();
    }
  },
);

test('compaction failure after empty stopReason=stop is not treated as finished', async () => {
  const complete = vi.fn();
  const error = vi.fn();
  adapter.on('complete', complete);
  adapter.on('error', error);

  await adapter.startSession('empty-compaction', 'Finish the task', { sessionMode: 'work' });
  const listener = mockSession.subscribe.mock.calls.at(-1)![0];
  listener({ type: 'turn_start' });
  listener({
    type: 'message_end',
    message: { role: 'assistant', content: [], stopReason: PiAssistantStopReason.Stop },
  });
  listener({
    type: 'compaction_end',
    reason: 'threshold',
    errorMessage: 'Compaction failed after empty response.',
  });
  listener({ type: 'agent_settled' });

  await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
  expect(error.mock.calls[0][1].message).toBe('Compaction failed after empty response.');
  expect(complete).not.toHaveBeenCalled();
});

test('specific compaction failure is not replaced by generic assistant cancellation', async () => {
  const complete = vi.fn();
  const error = vi.fn();
  adapter.on('complete', complete);
  adapter.on('error', error);

  await adapter.startSession('compaction-cause', 'Finish the task', { sessionMode: 'work' });
  const listener = mockSession.subscribe.mock.calls.at(-1)![0];
  const active = adapter.activeSessions.get('compaction-cause')!;
  listener({ type: 'turn_start' });
  active.lastCompactionError = new Error('Summary service unavailable');
  listener({ type: 'compaction_end', reason: 'threshold', aborted: true });
  listener({
    type: 'assistant_error',
    message: {
      role: 'assistant',
      content: [],
      stopReason: PiAssistantStopReason.Error,
      errorMessage: 'Auto-compaction cancelled',
    },
  });
  listener({ type: 'agent_settled' });

  await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
  expect(error.mock.calls[0][1].message).toBe('Summary service unavailable');
  expect(complete).not.toHaveBeenCalled();
});

test('Pi settles a failure on its own run when another run was reserved later', async () => {
  const db = new Database(':memory:');
  initializeWorkbenchTaskSchema(db);
  const service = new WorkbenchTaskService(db);
  const runtime = createTestPiRuntime({ workbenchTaskService: service });
  runtime.on('error', vi.fn());
  const sessionId = 'scoped-failure';
  try {
    await runtime.startSession(sessionId, 'First run', { sessionMode: 'work' });
    const running = service.getCurrent(sessionId)!.runs[0];
    const reserved = service.reserveRun({ sessionId, goal: 'Reserved' });
    const listener = mockSession.subscribe.mock.calls.at(-1)![0];
    listener({ type: 'turn_start' });
    listener({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [],
        stopReason: PiAssistantStopReason.Aborted,
      },
    });
    listener({ type: 'agent_settled' });
    expect(service.repository.getRun(running.id)?.status).toBe(WorkbenchExecutionStatus.Failed);
    expect(service.repository.getRun(reserved.runId)?.status).toBe(WorkbenchExecutionStatus.Queued);
  } finally {
    runtime.stopAllSessions();
    db.close();
  }
});

test('a rejected native continuation ends its Workbench run', async () => {
  const db = new Database(':memory:');
  initializeWorkbenchTaskSchema(db);
  const service = new WorkbenchTaskService(db);
  const runtime = createTestPiRuntime({ workbenchTaskService: service });
  runtime.on('error', vi.fn());
  const sessionId = 'rejected-continuation';
  try {
    await runtime.startSession(sessionId, 'First run', { sessionMode: 'work' });
    mockSession.subscribe.mock.calls.at(-1)![0]({ type: 'agent_settled' });
    mockSession.prompt.mockRejectedValueOnce(new Error('Rejected before native settlement'));
    await expect(runtime.continueSession(sessionId, 'Second run')).rejects.toThrow(
      'Rejected before native settlement',
    );
    const run = service.getCurrent(sessionId)!.runs[0];
    expect(run.status).toBe(WorkbenchExecutionStatus.Failed);
    expect(run.failure).toEqual({ message: 'Rejected before native settlement' });
  } finally {
    runtime.stopAllSessions();
    db.close();
  }
});
