import { expect, test, vi } from 'vitest';

import { CoworkErrorKind, makeCoworkError } from '../../../common/coworkError';
import { handlePiCompactionEvent } from './piCompactionEvents';
import type { ActivePiSession } from './piRuntimeSessionState';
import { PiAgentEventType, PiCompactionReason } from './piStreamConstants';
import { PiAssistantStopReason, PiContentBlockType } from './piToolConstants';

test('classifies Pi truncated-response compaction recovery failure as OutputTruncated', () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const active = {
      pendingError: null,
      errorSurfaced: false,
      turnFailed: false,
      lastAssistantMessage: {
        role: 'assistant',
        content: [{ type: PiContentBlockType.Text, text: 'Partial truncated reply' }],
        stopReason: PiAssistantStopReason.Length,
      },
    } as ActivePiSession;
    const errorMessage = 'Truncated response recovery failed after one compact-and-retry attempt.';

    const handled = handlePiCompactionEvent('session-truncated', active, {
      type: PiAgentEventType.CompactionEnd,
      reason: PiCompactionReason.Overflow,
      aborted: false,
      errorMessage,
    });

    expect(handled).toBe(true);
    expect(active.turnFailed).toBe(true);
    expect(active.pendingError?.message).toBe(errorMessage);
    expect(active.pendingError?.classified.kind).toBe(CoworkErrorKind.OutputTruncated);
  } finally {
    warnSpy.mockRestore();
  }
});

test('structurally classifies unrecognized overflow compaction failure after length stop as OutputTruncated', () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const active = {
      pendingError: null,
      errorSurfaced: false,
      turnFailed: false,
      lastAssistantMessage: {
        role: 'assistant',
        content: [{ type: PiContentBlockType.Text, text: 'Partial truncated reply' }],
        stopReason: PiAssistantStopReason.Length,
      },
    } as ActivePiSession;
    const rephrasedError = 'Auto-recovery could not complete after retrying once.';

    const handled = handlePiCompactionEvent('session-rephrased', active, {
      type: PiAgentEventType.CompactionEnd,
      reason: PiCompactionReason.Overflow,
      aborted: false,
      errorMessage: rephrasedError,
    });

    expect(handled).toBe(true);
    expect(active.turnFailed).toBe(true);
    expect(active.pendingError?.message).toBe(rephrasedError);
    expect(active.pendingError?.classified.kind).toBe(CoworkErrorKind.OutputTruncated);
  } finally {
    warnSpy.mockRestore();
  }
});

test.each([
  {
    label: '401 unauthorized event error',
    eventError: 'HTTP 401 unauthorized',
    deferredError: undefined,
    expectedKind: CoworkErrorKind.AuthExpired,
  },
  {
    label: '429 rate limit event error',
    eventError: '429 rate limit exceeded',
    deferredError: undefined,
    expectedKind: CoworkErrorKind.RateLimited,
  },
  {
    label: '429 rate limit deferred compaction error',
    eventError: undefined,
    deferredError: new Error('HTTP 429 too many requests'),
    expectedKind: CoworkErrorKind.RateLimited,
  },
])(
  'preserves specific classified kind ($label) on overflow compaction failure after length stop',
  ({ eventError, deferredError, expectedKind }) => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const active = {
        pendingError: null,
        errorSurfaced: false,
        turnFailed: false,
        lastCompactionError: deferredError,
        lastAssistantMessage: {
          role: 'assistant',
          content: [{ type: PiContentBlockType.Text, text: 'Partial truncated reply' }],
          stopReason: PiAssistantStopReason.Length,
        },
      } as ActivePiSession;

      const handled = handlePiCompactionEvent('session-specific-err', active, {
        type: PiAgentEventType.CompactionEnd,
        reason: PiCompactionReason.Overflow,
        aborted: Boolean(deferredError),
        errorMessage: eventError,
      });

      expect(handled).toBe(true);
      expect(active.turnFailed).toBe(true);
      expect(active.pendingError?.classified.kind).toBe(expectedKind);
    } finally {
      warnSpy.mockRestore();
    }
  },
);

test('does not classify unrecognized overflow compaction failure as OutputTruncated when stopReason is not length', () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const active = {
      pendingError: null,
      errorSurfaced: false,
      turnFailed: false,
      lastAssistantMessage: {
        role: 'assistant',
        content: [],
        stopReason: PiAssistantStopReason.Error,
      },
    } as ActivePiSession;

    const handled = handlePiCompactionEvent('session-non-length', active, {
      type: PiAgentEventType.CompactionEnd,
      reason: PiCompactionReason.Overflow,
      aborted: false,
      errorMessage: 'Unrecognized compaction recovery failure.',
    });

    expect(handled).toBe(true);
    expect(active.turnFailed).toBe(true);
    expect(active.pendingError?.classified.kind).toBe(CoworkErrorKind.Unknown);
  } finally {
    warnSpy.mockRestore();
  }
});

test.each([
  {
    priorKind: CoworkErrorKind.InputTooLong,
    errorMessage:
      'Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.',
  },
  {
    priorKind: CoworkErrorKind.InputTooLong,
    errorMessage: 'Summary instructions leave no room for source text in the model context',
  },
  {
    priorKind: CoworkErrorKind.AuthExpired,
    errorMessage: 'Summarization returned an empty summary',
  },
  {
    priorKind: CoworkErrorKind.BudgetExceeded,
    errorMessage: 'Unrecognized compaction recovery failure.',
  },
])(
  'preserves prior $priorKind root cause when overflow compaction fails with unrecognized error',
  ({ priorKind, errorMessage }) => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const active = {
        pendingError: {
          message: 'Prior turn failure',
          classified: makeCoworkError(priorKind, 'Prior turn failure'),
        },
        errorSurfaced: false,
        turnFailed: true,
        lastAssistantMessage: {
          role: 'assistant',
          content: [],
          stopReason: PiAssistantStopReason.Error,
        },
      } as ActivePiSession;

      const handled = handlePiCompactionEvent('session-preserve-prior', active, {
        type: PiAgentEventType.CompactionEnd,
        reason: PiCompactionReason.Overflow,
        aborted: false,
        errorMessage,
      });

      expect(handled).toBe(true);
      expect(active.turnFailed).toBe(true);
      expect(active.pendingError?.message).toBe(errorMessage);
      expect(active.pendingError?.classified.kind).toBe(priorKind);
    } finally {
      warnSpy.mockRestore();
    }
  },
);
