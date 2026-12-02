import { afterEach, expect, test, vi } from 'vitest';

import { createPiAskUserQuestionTool, PiAskUserQuestionTimeoutMs } from './piAskUserQuestion';
import { PiAssistantTranscript } from './piAssistantTranscript';
import { PiRuntimeTurnRecovery } from './piRuntimeTurnRecovery';

const input = {
  questions: [
    {
      question: 'Continue?',
      options: [{ label: 'Yes' }, { label: 'No' }],
    },
  ],
};

test('returns the selected answers as a Pi tool result', async () => {
  const request = vi.fn().mockResolvedValue({
    behavior: 'allow',
    updatedInput: { answers: { 'Continue?': 'Yes' } },
  });
  const tool = createPiAskUserQuestionTool(request) as {
    execute: (id: string, value: typeof input) => Promise<{ content: Array<{ text: string }> }>;
  };

  const result = await tool.execute('tool-1', input);

  expect(request).toHaveBeenCalledWith('tool-1', input, undefined);
  expect(result.content[0]?.text).toBe('Continue?: Yes');
});

test('returns a denial as a Pi tool result', async () => {
  const tool = createPiAskUserQuestionTool(async () => ({
    behavior: 'deny' as const,
    message: 'The user denied the operation.',
  })) as {
    execute: (id: string, value: typeof input) => Promise<{ content: Array<{ text: string }> }>;
  };

  const result = await tool.execute('tool-1', input);

  expect(result.content[0]?.text).toBe('The user denied the operation.');
});

test('defines a ten-minute timeout and carries authorization guidance on tool description', () => {
  expect(PiAskUserQuestionTimeoutMs).toBe(600_000);
  const tool = createPiAskUserQuestionTool(async () => ({ behavior: 'allow' as const })) as {
    description: string;
  };
  expect(tool.description).toContain('Do not repeat existing authorization');
  expect(tool.description).toContain('tool approval is enforced separately');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function createRecoveryHarness() {
  const emitted: Array<{ event: string; args: unknown[] }> = [];
  const pendingAskUserQuestions = new Map();
  const pendingCodingElicitations = new Map();
  const recovery = new PiRuntimeTurnRecovery({
    getModelService: () => undefined,
    getStore: () => null,
    getWorkbench: () => null,
    transcript: new PiAssistantTranscript({
      getMessageStore: () => null,
      emitMessage: () => {},
      emitMessageUpdate: () => {},
      emitMessageRemoved: () => {},
      getActiveSession: () => undefined,
      hasStreamingTextSubscribers: () => false,
    }),
    emit: (event, ...args) => {
      emitted.push({ event, args });
    },
    pendingAskUserQuestions,
    pendingCodingElicitations,
  });
  return { recovery, emitted, pendingAskUserQuestions };
}

test('logs AskUserQuestion lifecycle on answer, timeout, abort, and session stop', async () => {
  vi.useFakeTimers();
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { recovery, emitted } = createRecoveryHarness();

  // 1. Answer
  const answerPromise = recovery.requestAskUserQuestion('s-answer', 'tc-1', input);
  const req1 = (emitted.at(-1)!.args[1] as { requestId: string }).requestId;
  recovery.finishAskUserQuestion(req1, {
    behavior: 'allow',
    updatedInput: { answers: { 'Continue?': 'Yes' } },
  });
  await expect(answerPromise).resolves.toMatchObject({ behavior: 'allow' });

  // 2. Timeout
  const timeoutPromise = recovery.requestAskUserQuestion('s-timeout', 'tc-2', input);
  await vi.advanceTimersByTimeAsync(PiAskUserQuestionTimeoutMs);
  await expect(timeoutPromise).resolves.toMatchObject({
    behavior: 'deny',
    message: expect.stringContaining('timed out'),
  });

  // 3. Abort signal
  const controller = new AbortController();
  const abortPromise = recovery.requestAskUserQuestion('s-abort', 'tc-3', input, controller.signal);
  controller.abort();
  await expect(abortPromise).resolves.toMatchObject({
    behavior: 'deny',
    message: expect.stringContaining('cancelled'),
  });

  // 4. Session stopped
  const stopPromise = recovery.requestAskUserQuestion('s-stop', 'tc-4', input);
  recovery.dismissAskUserQuestionsBySession('s-stop');
  await expect(stopPromise).resolves.toMatchObject({
    behavior: 'deny',
    message: expect.stringContaining('stopped'),
  });

  const logs = logSpy.mock.calls.map(call => String(call[0]));
  const warns = warnSpy.mock.calls.map(call => String(call[0]));
  expect(
    logs.some(
      m =>
        m.includes('AskUserQuestion settled') &&
        m.includes('sessionId=s-answer') &&
        m.includes('outcome=answer') &&
        m.includes('elapsedMs='),
    ),
  ).toBe(true);
  expect(
    warns.some(
      m =>
        m.includes('AskUserQuestion settled') &&
        m.includes('sessionId=s-timeout') &&
        m.includes('outcome=timeout') &&
        m.includes('elapsedMs='),
    ),
  ).toBe(true);
  expect(
    logs.some(
      m =>
        m.includes('AskUserQuestion settled') &&
        m.includes('sessionId=s-abort') &&
        m.includes('outcome=aborted') &&
        m.includes('elapsedMs='),
    ),
  ).toBe(true);
  expect(
    logs.some(
      m =>
        m.includes('AskUserQuestion settled') &&
        m.includes('sessionId=s-stop') &&
        m.includes('outcome=session_stopped') &&
        m.includes('elapsedMs='),
    ),
  ).toBe(true);
});
