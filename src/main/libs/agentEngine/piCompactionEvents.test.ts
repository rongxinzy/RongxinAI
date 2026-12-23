import { expect, test, vi } from 'vitest';

import { CoworkErrorKind } from '../../../common/coworkError';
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
