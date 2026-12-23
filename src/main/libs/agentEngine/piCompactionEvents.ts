/** Preserve native compaction diagnostics without taking over recovery. */
import { classifyCoworkError, CoworkErrorKind, makeCoworkError } from '../../../common/coworkError';
import { PiAgentEventType, PiCompactionReason } from './piStreamConstants';
import { isPiFinalResponse } from './piFinalResponse';
import { PiAssistantStopReason } from './piToolConstants';
import { resolvePiCompactionFailureError } from './piTurnRecoveryFsm';
import type { ActivePiSession, PiEvent } from './piRuntimeSessionState';

export function handlePiCompactionEvent(
  sessionId: string,
  active: ActivePiSession,
  event: PiEvent,
): boolean {
  if (event.type === PiAgentEventType.CompactionStart) {
    console.log(`[PiRuntime] compaction started for session ${sessionId} (${event.reason})`);
    return true;
  }
  if (event.type !== PiAgentEventType.CompactionEnd) return false;
  let deferredError: string | undefined;
  if (event.reason !== PiCompactionReason.Manual) {
    deferredError = active.lastCompactionError?.message;
    active.lastCompactionError = undefined;
  }
  const errorMessage = deferredError ?? event.errorMessage;
  const aborted = deferredError ? false : Boolean(event.aborted);
  if (errorMessage) {
    console.warn(`[PiRuntime] compaction failed for session ${sessionId}: ${errorMessage}`);
    // Defer the error to normal settlement. No prompt, abort, or retry is
    // injected here; a successful native continuation can still clear it.
    // A maintenance failure after a valid final response does not undo work
    // already finished. Preserve the cause when recovery itself was required.
    const unfinished =
      !active.lastAssistantMessage || !isPiFinalResponse(active.lastAssistantMessage);
    if (
      !aborted &&
      event.reason !== PiCompactionReason.Manual &&
      !active.errorSurfaced &&
      unfinished
    ) {
      const classified = classifyCoworkError(errorMessage);
      // Structurally fall back to OutputTruncated when overflow compaction after
      // a length-truncated assistant turn fails with an unrecognized message, so
      // rephrased SDK copy cannot degrade to Unknown while specific upstream
      // causes (e.g. 401/429) remain intact.
      const resolved =
        classified.kind === CoworkErrorKind.Unknown &&
        event.reason === PiCompactionReason.Overflow &&
        active.lastAssistantMessage?.stopReason === PiAssistantStopReason.Length
          ? makeCoworkError(CoworkErrorKind.OutputTruncated, errorMessage)
          : classified;
      const finalResolved = resolvePiCompactionFailureError({
        priorError: active.pendingError?.classified,
        compactionReason: event.reason,
        errorMessage,
        classified: resolved,
      });
      active.pendingError = {
        message: errorMessage,
        classified: finalResolved,
      };
      active.turnFailed = true;
    }
  } else if (aborted) {
    console.log(`[PiRuntime] compaction cancelled for session ${sessionId}`);
  } else if (event.result) {
    // The SDK event crosses an untyped module boundary. Read only scalar
    // diagnostics; never stringify the potentially large summary/history.
    const result = event.result as { tokensBefore?: unknown; estimatedTokensAfter?: unknown };
    const before = typeof result.tokensBefore === 'number' ? result.tokensBefore : 'unknown';
    const after =
      typeof result.estimatedTokensAfter === 'number' ? result.estimatedTokensAfter : 'unknown';
    console.log(
      `[PiRuntime] compaction completed for session ${sessionId} from ${before} to ${after} estimated tokens`,
    );
  }
  return true;
}
