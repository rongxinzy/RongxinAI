/**
 * Maps Pi session events onto Cowork messages, tool activity, and run completion.
 *
 * Completion stays on agent_settled. Pi owns execution and queued inputs;
 * the adapter projects events and retains user authorization.
 */

import { observeWorkbench } from '../../workbenchTask/observe';

import {
  classifyCoworkError,
  CoworkErrorKind,
  makeCoworkError,
  shouldTriggerMagpieRecovery,
} from '../../../common/coworkError';
import { t } from '../../i18n';
import { CoworkSessionStatus } from '../../../shared/cowork/constants';
import { agentResourceDiagnostics } from '../../agentResourceDiagnostics';
import type { WorkbenchTaskService } from '../../workbenchTask/taskService';
import { handlePiCompactionEvent } from './piCompactionEvents';
import { PiAssistantEventType } from './piStreamConstants';
import { PiAssistantStopReason } from './piToolConstants';
import { evaluateTruncatedToolCallStreak } from './piTurnRecoveryFsm';
import {
  formatPiInvalidFinalResponseDiagnostic,
  invalidatesPiFinalResponse,
  isPiFinalResponse,
  resolvePiInvalidFinalResponseError,
} from './piFinalResponse';
import {
  handlePiPreparingToolCallActivity,
  handlePiToolExecutionEvent,
} from './piRuntimeToolEvents';
import type { PiAssistantTranscript } from './piAssistantTranscript';
import { clonePiStreamMessage } from './piStreamMessageClone';
import { piAssistantEventIgnoresSnapshot } from './piStreamSnapshotPolicy';
import { resolveCoworkStreamMessageId } from './piStreamChunkEmit';
import type { PiSessionEvent } from './piTranslate/piEvents';
import {
  closeOpenTextAndReasoningParts,
  setStreamedAssistantText,
  synthesizeReasoningDeltaChunks,
  synthesizeTextDeltaChunks,
  translatePiSessionEventToUiChunks,
} from './piTranslate/piTranslateUiMessageChunk';
import { evaluateSummaryObligation } from './piSummaryObligation';
import type { UIMessageChunk } from 'ai';
import { ProviderName } from '../../../shared/providers';
import type { MagpieModelService } from '../../magpie/modelService';
import type { ActivePiSession, PiEvent, PiStartupLatency } from './piRuntimeSessionState';
import type { SessionMemoryCompletion } from '../../memory/sessionMemoryExtractor';
import type { CoworkPersistedArtifact } from '../../../shared/cowork/artifacts';

const MAX_ERROR_DETAIL_CHARS = 512;

function truncateErrorDetail(value: string): string {
  return value.length <= MAX_ERROR_DETAIL_CHARS
    ? value
    : `${value.slice(0, MAX_ERROR_DETAIL_CHARS)}... (${value.length} chars)`;
}

function formatAssistantErrorDetail(content: unknown): string {
  if (!content) return '(no content)';
  if (typeof content === 'string') return truncateErrorDetail(content);
  try {
    const serialized = JSON.stringify(content, (_key, val: unknown) =>
      typeof val === 'string' && val.length > MAX_ERROR_DETAIL_CHARS
        ? truncateErrorDetail(val)
        : val,
    );
    return serialized ? truncateErrorDetail(serialized) : '(no content)';
  } catch {
    return '(unserializable content)';
  }
}

export type PiSummaryOmission = Pick<
  ActivePiSession,
  | 'workspaceRoot'
  | 'workbenchRunId'
  | 'lastCompletedAnswerMessageId'
  | 'lastCompletedAnswerText'
  | 'summaryCheckpointGoal'
  | 'turnFailed'
>;

export interface PiRuntimeTurnHost {
  getModelService(): MagpieModelService | undefined;
  getStore(sessionId: string): import('../../coworkStore').CoworkStore | null;
  getWorkbench(sessionId: string): WorkbenchTaskService | null;
  readonly transcript: PiAssistantTranscript;
  sessionCount(): number;
  activeSessions(): ActivePiSession[];
  getActiveSession(sessionId: string): ActivePiSession | undefined;
  emit(event: string, ...args: unknown[]): void;
  flushControlActions(sessionId: string, active: ActivePiSession): Promise<void>;
  onPiUserMessageStart?: (
    sessionId: string,
    active: ActivePiSession,
    message: NonNullable<PiEvent['message']>,
  ) => void;
  failPendingFollowUps?: (sessionId: string, active: ActivePiSession, reason: string) => void;
  reconcileQueueOnTurnSettled?: (sessionId: string, active: ActivePiSession) => void;
  flushPendingError(sessionId: string, active: ActivePiSession): void;
  createSessionMemoryCompletion(active: ActivePiSession): SessionMemoryCompletion;
  recordSummaryOmission(
    sessionId: string,
    turn: PiSummaryOmission,
    artifacts: readonly CoworkPersistedArtifact[],
  ): Promise<void>;
}

export class PiRuntimeTurnEvents {
  constructor(private readonly host: PiRuntimeTurnHost) {}

  /** Translate a Pi session event into UI stream chunks (stateful translator). */
  private translatePiEvent(active: ActivePiSession, event: PiEvent): UIMessageChunk[] {
    return translatePiSessionEventToUiChunks(
      event as unknown as PiSessionEvent,
      active.piTranslatorState,
    );
  }

  /**
   * Emit already-translated chunks. Chunks that resolve to no Cowork message
   * (tool streams, envelope start/finish) are dropped here — the renderer
   * never consumes them on the stream path (S2/N3).
   */
  private emitChunks(
    sessionId: string,
    active: ActivePiSession,
    chunks: readonly UIMessageChunk[],
  ): void {
    for (const chunk of chunks) {
      const messageId = resolveCoworkStreamMessageId(
        sessionId,
        active,
        chunk,
        this.host.transcript,
      );
      if (!messageId) continue;
      this.host.emit('uiStreamChunk', sessionId, messageId, chunk);
    }
  }

  private emitTranslatedPiEvent(sessionId: string, active: ActivePiSession, event: PiEvent): void {
    this.emitChunks(sessionId, active, this.translatePiEvent(active, event));
  }

  // ── Private: event mapping ──

  private recordFirstVisibleToken(sessionId: string, active: ActivePiSession): void {
    const firstTokenAt = active.firstVisibleTextAt ?? Date.now();
    active.firstVisibleTextAt = firstTokenAt;
    if (active.startupLatencyRecorded || active.agentStartedAt === null) return;

    const startupLatency: PiStartupLatency = {
      sessionCreatedAt: active.piSessionCreatedAt,
      agentStartedAt: active.agentStartedAt,
      firstTokenAt,
      sessionCreateToAgentStartMs: Math.max(0, active.agentStartedAt - active.piSessionCreatedAt),
      agentStartToFirstTokenMs: Math.max(0, firstTokenAt - active.agentStartedAt),
      sessionCreateToFirstTokenMs: Math.max(0, firstTokenAt - active.piSessionCreatedAt),
    };
    active.startupLatency = startupLatency;
    active.startupLatencyRecorded = true;
    console.log(
      `[PiRuntime] startup latency for ${sessionId}: ` +
        `create-to-agent_start=${startupLatency.sessionCreateToAgentStartMs}ms, ` +
        `agent_start-to-first_token=${startupLatency.agentStartToFirstTokenMs}ms, ` +
        `create-to-first_token=${startupLatency.sessionCreateToFirstTokenMs}ms`,
    );
  }

  handlePiEvent(sessionId: string, active: ActivePiSession, event: PiEvent): void {
    // Late events from an aborted turn must not touch state.
    if (active.aborted) return;
    if (handlePiCompactionEvent(sessionId, active, event)) return;
    if (handlePiToolExecutionEvent(this.host, sessionId, active, event)) return;
    switch (event.type) {
      case 'agent_start':
        active.isRunning = true;
        active.turnAgentStarted = true;
        active.lastUsedAt = Date.now();
        if (active.agentStartedAt === null) {
          active.agentStartedAt = Date.now();
          console.log(
            `[PiRuntime] agent_start for ${sessionId} after ${active.agentStartedAt - active.piSessionCreatedAt}ms from Pi session creation`,
          );
        } else {
          console.log(`[PiRuntime] agent_start for ${sessionId} (continuation turn)`);
        }
        this.host.emit('started', sessionId);
        active.artifactRecorder?.onRunStart(active.workbenchRunId);
        break;

      case 'turn_start':
        active.isRunning = true;
        active.lastUsedAt = Date.now();
        console.log(
          `[PiRuntime] turn_start for ${sessionId} (retryReuse=${active.retryStreamReusePending})`,
        );
        active.toolStartedAtByCallId.clear();
        active.preparingToolCallIdByContentIndex.clear();
        {
          const clearActivity = active.toolActivityTracker.clear();
          if (clearActivity) this.host.emit('toolActivity', sessionId, clearActivity);
        }
        let retryReseedAnswer: string | null = null;
        if (active.retryStreamReusePending) {
          // Auto-retry continues in the same assistant/thinking bubbles.
          active.retryStreamReusePending = false;
          const priorAnswer = active.answerText;
          const priorThinking = active.thinkingText;
          active.retryPriorAnswer = priorAnswer;
          this.host.transcript.reopenStreamingMessagesForRetry(sessionId, active);
          active.answerText = '';
          active.streamAccumulator.reset();
          active.thinkingLifecycle.reset();
          retryReseedAnswer = priorAnswer;
          active.thinkingText = priorThinking;
        } else {
          // New turn → fresh answer + thinking messages, created lazily on first content.
          active.retryPriorAnswer = '';
          active.assistantMessageId = null;
          active.thinkingMessageId = null;
          active.lastAssistantMessage = undefined;
          active.answerText = '';
          active.thinkingText = '';
          active.streamAccumulator.reset();
          active.thinkingLifecycle.reset();
        }
        this.emitTranslatedPiEvent(sessionId, active, { type: 'turn_start' });
        // Reseed AFTER translating turn_start so its reset of
        // streamedAssistantText does not wipe the preserved retry body.
        if (retryReseedAnswer !== null) {
          setStreamedAssistantText(active.piTranslatorState, retryReseedAnswer);
        }
        break;

      case 'message_start':
        if (event.message?.role === 'user') {
          active.consecutiveTruncatedToolCalls = 0;
          this.host.onPiUserMessageStart?.(sessionId, active, event.message);
        }
        active.requestStartedAt = Date.now();
        active.firstVisibleTextAt = null;
        this.emitTranslatedPiEvent(sessionId, active, event);
        break;

      case 'message_update': {
        handlePiPreparingToolCallActivity(this.host, sessionId, active, event);
        // Translate this event before touching session state: its delta
        // lengths let us classify the new accumulated text as an append with
        // an O(segment count) structural check over the accumulator's segment
        // tables — no character access that would flatten the accumulated cons
        // strings, so per-delta CPU stays independent of content length.
        // message_end remains the final authority for the complete text.
        const chunks = this.translatePiEvent(active, event);
        let textDeltaLen = 0;
        let reasoningDeltaLen = 0;
        for (const chunk of chunks) {
          if (chunk.type === 'text-delta') {
            textDeltaLen += chunk.delta.length;
          } else if (chunk.type === 'reasoning-delta') {
            reasoningDeltaLen += chunk.delta.length;
          }
        }
        if (textDeltaLen > 0) {
          active.retryPriorAnswer = '';
        }
        // Pi 0.84 emits fine-grained assistantMessageEvent deltas. Keep support
        // for older cumulative snapshots, then reconcile against message_end.
        const priorAnswer = active.answerText;
        const priorThinking = active.thinkingText;
        const segmentEventType = event.assistantMessageEvent?.type;
        const { text, thinking } = active.streamAccumulator.update(
          event.assistantMessageEvent,
          piAssistantEventIgnoresSnapshot(segmentEventType)
            ? undefined
            : clonePiStreamMessage(event.message),
        );
        const thinkingEnded = segmentEventType === PiAssistantEventType.ThinkingEnd;
        if (
          segmentEventType === PiAssistantEventType.ThinkingDelta &&
          (event.assistantMessageEvent?.delta?.length ?? 0) > 0
        ) {
          active.thinkingLifecycle.start();
        } else if (thinkingEnded) {
          active.thinkingLifecycle.finish();
        }

        // Chunks this event still emits itself. A snapshot path drops the
        // start/delta chunks of the part its snapshot already covers, so the
        // same content is never streamed twice.
        let outgoing = chunks;
        const dropTextStartAndDelta = (): void => {
          outgoing = outgoing.filter(
            chunk => chunk.type !== 'text-start' && chunk.type !== 'text-delta',
          );
        };
        const dropReasoningStartAndDelta = (): void => {
          outgoing = outgoing.filter(
            chunk => chunk.type !== 'reasoning-start' && chunk.type !== 'reasoning-delta',
          );
        };
        // Both snapshot paths share this shape: close open stream parts,
        // reseed the renderer with one authoritative full-text snapshot, and
        // drop this event's start/delta chunks for that part — the snapshot
        // already contains their content.
        const emitReasoningSnapshot = (messageId: string, content: string): void => {
          this.emitChunks(
            sessionId,
            active,
            closeOpenTextAndReasoningParts(active.piTranslatorState),
          );
          this.host.emit('uiStreamSnapshot', sessionId, messageId, content);
          dropReasoningStartAndDelta();
        };
        const emitAnswerSnapshot = (messageId: string, content: string): void => {
          this.emitChunks(
            sessionId,
            active,
            closeOpenTextAndReasoningParts(active.piTranslatorState),
          );
          // Reseed the translator so later deltas are relative to the
          // rewritten text; message_end gap-fill compares against this value.
          setStreamedAssistantText(active.piTranslatorState, content);
          this.host.emit('uiStreamSnapshot', sessionId, messageId, content);
          dropTextStartAndDelta();
        };

        if (thinking !== active.thinkingText) {
          active.thinkingText = thinking;
          if (thinking.length > 0 && !thinkingEnded) active.thinkingLifecycle.start();
          const thinkingId = this.host.transcript.ensureMessage(
            sessionId,
            active,
            'thinking',
            thinking,
          );
          // B1: the append classification uses only lengths and segment
          // structure (O(segment count)); reading characters (endsWith,
          // charCodeAt, ===) would flatten the accumulated cons strings in
          // O(N) per delta. This is a structural check, not a byte-by-byte
          // comparison: an equal-length rewrite inside a single segment is not
          // detectable, but Pi's delta events are by definition prior+delta,
          // genuine rewrites arrive as delta-less message_updates, and
          // message_end re-asserts the authoritative full text over the
          // terminal channel — so a miss only affects the live view mid-stream
          // and the final state corrects it.
          const thinkingAppendOnly =
            reasoningDeltaLen > 0 &&
            thinking.length === priorThinking.length + reasoningDeltaLen &&
            active.streamAccumulator.lastUpdateAppendedOnly('thinking', reasoningDeltaLen);
          if (reasoningDeltaLen === 0) {
            // B2: delta-less cumulative snapshot. The equal case
            // (`thinking === prior`) is excluded by the guard above and sends
            // nothing. A pure suffix extension is converted into synthesized
            // reasoning increments (reasoning-start when no part is open, then
            // the real suffix delta); only a genuine non-prefix rewrite falls
            // back to a snapshot. startsWith is O(N) but runs only on
            // delta-less events, never per delta.
            const thinkingExtendsPrior =
              (priorThinking.length === 0 && thinking.length > 0) ||
              (thinking.length > priorThinking.length && thinking.startsWith(priorThinking));
            if (thinkingExtendsPrior) {
              outgoing = outgoing.concat(
                synthesizeReasoningDeltaChunks(active.piTranslatorState, priorThinking, thinking),
              );
            } else {
              emitReasoningSnapshot(thinkingId, thinking);
            }
          } else if (priorThinking.length > 0 && !thinkingAppendOnly) {
            emitReasoningSnapshot(thinkingId, thinking);
          }
          this.host.transcript.streamInto(sessionId, active, 'thinking', thinking);
        }

        // Do not finalize thinking mid-message on thinking_end or text arrival:
        // an assistant message may interleave thinking -> text -> thinking, and
        // premature finalization would emit post-final deltas, clear 2M
        // truncation state, and commit two terminal bodies for the same id.
        // Only pause the thinking duration timer here; message_end finalizes once.
        if (text !== active.answerText) {
          if (text.length > 0) {
            this.recordFirstVisibleToken(sessionId, active);
            if (active.thinkingLifecycle.isSegmentOpen) {
              active.thinkingLifecycle.finish();
            }
          }
          active.answerText = text;
          const answerId = this.host.transcript.ensureMessage(sessionId, active, 'answer', text);
          // B1: same structural length/segment check as the thinking side;
          // see the comment above.
          const answerAppendOnly =
            textDeltaLen > 0 &&
            text.length === priorAnswer.length + textDeltaLen &&
            active.streamAccumulator.lastUpdateAppendedOnly('text', textDeltaLen);
          if (textDeltaLen === 0) {
            // B2: delta-less cumulative snapshot of the answer. Equal text is
            // excluded above (nothing is sent). A pure suffix extension is
            // synthesized as increments — text-start when the translator has
            // no open text part, then the real suffix delta — and
            // streamedAssistantText is advanced so message_end gap-fill only
            // appends the true trailing suffix. startsWith stays O(N) but is
            // confined to delta-less events.
            const answerExtendsPrior =
              (priorAnswer.length === 0 && text.length > 0) ||
              (text.length > priorAnswer.length && text.startsWith(priorAnswer));
            if (answerExtendsPrior) {
              outgoing = outgoing.concat(
                synthesizeTextDeltaChunks(active.piTranslatorState, priorAnswer, text),
              );
            } else {
              emitAnswerSnapshot(answerId, text);
            }
          } else if (priorAnswer.length > 0 && !answerAppendOnly) {
            emitAnswerSnapshot(answerId, text);
          }
          this.host.transcript.streamInto(sessionId, active, 'answer', text);
        }
        this.emitChunks(sessionId, active, outgoing);
        break;
      }

      case 'message_end': {
        if (event.message?.role === 'assistant') {
          active.lastAssistantMessage = event.message;
          if (event.message.stopReason === 'error') {
            // The turn was already reported as failed (non-retryable error).
            if (active.errorSurfaced) return;
            const { text, thinking } = active.streamAccumulator.reconcile(
              clonePiStreamMessage(event.message),
            );
            if (thinking && thinking !== active.thinkingText) {
              active.thinkingText = thinking;
              active.thinkingLifecycle.markContentStreaming();
            }
            if (text) {
              active.answerText = text;
              this.recordFirstVisibleToken(sessionId, active);
            }
            // Close the open stream parts on the IPC path before any terminal
            // state (finalize / closeIdlePlaceholders below) reaches the
            // renderer — a finalized message must not receive further deltas.
            this.emitTranslatedPiEvent(sessionId, active, event);
            this.host.transcript.finalizeActiveThinking(sessionId, active);
            const errMsg = event.message.errorMessage || 'Pi agent error';
            const errDetail = formatAssistantErrorDetail(event.message.content);
            console.error('[PiRuntime] Assistant error:', errMsg, 'detail:', errDetail);
            // Defer surfacing: Pi may auto-retry this turn (auto_retry_start).
            // Persisting/emitting here would produce one error bubble per failed
            // attempt — flushPendingError surfaces the error exactly once when
            // the run settles (auto_retry_end / agent_settled).
            const classified = classifyCoworkError(errMsg);
            active.pendingError ??= { message: errMsg, classified };
            active.turnFailed = true;
            active.retryStreamReusePending = false;
            this.host.transcript.closeIdlePlaceholders(sessionId, active, {
              finalize: true,
            });
            return;
          }

          const isAbortedMessage = event.message.stopReason === PiAssistantStopReason.Aborted;
          if (!isAbortedMessage) {
            // A successful assistant message after failed attempts means the retry
            // recovered — drop the deferred error so it is never surfaced, and
            // clear the flag so agent_end still finalizes and completes the turn.
            active.errorSurfaced = false;
            active.pendingError = null;
            active.turnFailed = false;
          }

          const { nextStreak, shouldTripBreaker } = evaluateTruncatedToolCallStreak(
            active.consecutiveTruncatedToolCalls ?? 0,
            event.message,
          );
          active.consecutiveTruncatedToolCalls = nextStreak;

          const { text, thinking } = active.streamAccumulator.reconcile(
            clonePiStreamMessage(event.message),
          );
          const finalThinking = thinking || active.thinkingText;
          const finalAnswer = text || active.answerText;

          if (invalidatesPiFinalResponse(event.message)) {
            active.lastCompletedAnswerMessageId = null;
            active.lastCompletedAnswerText = '';
          }

          // Emit the translated terminal chunks (trailing suffix deltas and
          // part ends) BEFORE any finalize: once a message turns final, the
          // renderer must never receive another delta for it.
          this.emitTranslatedPiEvent(sessionId, active, event);

          // Finalize thinking bubble (if any) on its own id.
          if (finalThinking.trim()) {
            if (finalThinking !== active.thinkingText) {
              active.thinkingLifecycle.markContentStreaming();
            }
            active.thinkingText = finalThinking;
            this.host.transcript.finalizeActiveThinking(sessionId, active);
          }
          // Finalize the answer bubble on its own id.
          if (finalAnswer.trim()) {
            this.recordFirstVisibleToken(sessionId, active);
            const startupLatency = active.startupLatency;
            active.startupLatency = undefined;
            active.answerText = finalAnswer;
            this.host.transcript.finalizeMessage(sessionId, active, 'answer', finalAnswer);
            if (isPiFinalResponse(event.message)) {
              active.lastCompletedAnswerMessageId = active.assistantMessageId;
              active.lastCompletedAnswerText = finalAnswer;
            }
            this.host.transcript.scheduleContextUsageSync(
              sessionId,
              active.assistantMessageId,
              event.message.usage,
              event.message.model,
              active.requestStartedAt,
              active.firstVisibleTextAt,
              startupLatency,
            );
          }

          // A turn can finish without any text (it answered with a tool call).
          // Its placeholder bubbles must still be closed: they were created with
          // isStreaming and would otherwise keep every later view of the session
          // spinning.
          this.host.transcript.closeIdlePlaceholders(sessionId, active);

          // Turn's segments are done; next turn starts fresh messages.
          active.retryPriorAnswer = '';
          active.assistantMessageId = null;
          active.thinkingMessageId = null;
          active.answerText = '';
          active.thinkingText = '';
          active.streamAccumulator.reset();

          if (shouldTripBreaker) {
            const truncatedMessage = t('coworkErrorOutputTruncated');
            console.warn(
              `[PiRuntime] Tripped truncated tool-call breaker for ${sessionId} after ${nextStreak} consecutive length-truncated tool calls`,
            );
            active.pendingError = {
              message: truncatedMessage,
              classified: makeCoworkError(CoworkErrorKind.OutputTruncated, truncatedMessage),
            };
            active.turnFailed = true;
            this.host.failPendingFollowUps?.(sessionId, active, truncatedMessage);
            try {
              void active.piSession?.abort?.()?.catch(error => {
                console.warn(
                  `[PiRuntime] Truncated tool-call breaker abort failed for ${sessionId}:`,
                  error,
                );
              });
            } catch (error) {
              console.warn(
                `[PiRuntime] Truncated tool-call breaker abort threw for ${sessionId}:`,
                error,
              );
            }
          }
        }
        break;
      }

      case 'turn_end':
        this.host.transcript.flushContextUsageSync(sessionId);
        break;

      case 'agent_end': {
        this.host.transcript.finalizeActiveThinking(sessionId, active);
        active.toolStartedAtByCallId.clear();
        const clearActivity = active.toolActivityTracker.clear();
        if (clearActivity) this.host.emit('toolActivity', sessionId, clearActivity);
        if (active.pendingError) {
          const willRetry = (event as { willRetry?: boolean }).willRetry;
          if (
            willRetry === true &&
            (active.assistantMessageId !== null || active.thinkingMessageId !== null)
          ) {
            active.retryStreamReusePending = true;
          } else {
            active.retryStreamReusePending = false;
          }
          if (willRetry === false) {
            // Non-retryable error or final retry exhaustion: clear Pi's native
            // queue before _handlePostAgentRun checks hasQueuedMessages().
            this.host.failPendingFollowUps?.(sessionId, active, active.pendingError.message);
          }
        }
        // Failed attempt (deferred error pending): do not continue the agent
        // loop, mark completed, or emit complete. flushPendingError surfaces
        // the error when the run settles (auto_retry_end / agent_settled).
        // A non-retryable error is flushed the moment it is seen, so the turn
        // is already reported as failed by the time agent_end arrives.
        if (active.pendingError || active.errorSurfaced) break;
        // agent_end is not the terminal signal: the SDK may follow it with an
        // automatic compaction continuation turn, whose tool calls still need
        // a live run. Completion happens on agent_settled.
        break;
      }

      case 'auto_retry_start':
        if (active.assistantMessageId || active.thinkingMessageId) {
          active.retryStreamReusePending = true;
        }
        // If a loopback Magpie request hit a transport/gateway interruption
        // (e.g. after system sleep, gateway restart, or dropped stream), kick
        // recovery now so Pi's retry backoff can connect to the healthy gateway.
        if (
          active.pendingError !== null &&
          shouldTriggerMagpieRecovery(active.pendingError.classified.kind) &&
          active.harnessModelProfile?.provider === ProviderName.Magpie
        ) {
          void this.host
            .getModelService()
            ?.recoverIfNeeded()
            .catch(error => {
              console.warn(
                `[PiRuntime] Magpie recovery during retry failed for ${sessionId}:`,
                error,
              );
            });
        }
        // Pi is retrying after an error. Retrying is invisible otherwise — the
        // failed attempt is deferred until the run settles — so the user is told
        // once per turn that the model answered with an error.
        active.retryAttempts += 1;
        if (!active.retryNoticeEmitted && active.pendingError) {
          active.retryNoticeEmitted = true;
          this.host.emit('retryNotice', sessionId, {
            sessionId,
            kind: active.pendingError.classified.kind,
            message: active.pendingError.classified.message,
            attempt: typeof event.attempt === 'number' ? event.attempt : active.retryAttempts,
          });
        }
        break;

      case 'auto_retry_end':
        // The runtime already ended and reported this turn: retry bookkeeping
        // must not reopen the error.
        if (active.errorSurfaced) break;
        // Pi reports both recovered retries and final exhaustion here.
        if (event.success === true) {
          active.pendingError = null;
          active.turnFailed = false;
          break;
        }
        if (event.finalError) {
          active.pendingError = {
            message: event.finalError,
            classified: classifyCoworkError(event.finalError),
          };
        }
        // Clear Pi's native queue immediately before _handlePostAgentRun runs
        // so exhausted retries never drain queued follow-ups into a second run.
        this.host.failPendingFollowUps?.(
          sessionId,
          active,
          active.pendingError?.message ?? event.finalError ?? 'Auto-retry exhausted.',
        );
        // A scoped caller keeps its session until Pi actually settles. An
        // exhausted retry can still be followed by native settlement work.
        if (!active.onSettled) this.host.flushPendingError(sessionId, active);
        break;

      case 'agent_settled':
        // Terminal signal: exactly once per prompt, after every continuation
        // the SDK runs on its own (compaction, queued follow-ups, retries).
        this.handleTurnSettled(sessionId, active);
        break;

      default:
        break;
    }
  }

  /**
   * Terminal signal for a prompt: agent_settled arrives exactly once, after
   * every continuation the SDK runs on its own (compaction, queued follow-ups,
   * retries). Completion must not happen earlier — an agent_end may still be
   * followed by a compaction continuation turn whose tool calls need a live
   * run.
   */
  private handleTurnSettled(sessionId: string, active: ActivePiSession): void {
    active.isRunning = false;
    active.turnAgentStarted = false;
    active.continuingSession = false;
    active.consecutiveTruncatedToolCalls = 0;
    const onSettled = active.onSettled;
    active.onSettled = undefined;
    // Flush artifact capture before completion: the final diff anchors to the
    // last completed answer message.
    const finalWorkVersion = active.artifactRecorder?.onRunSettled(
      active.lastCompletedAnswerMessageId,
    );
    // Pi has exhausted its own continuations. A truncated/aborted/tool-only
    // or thinking-only final attempt is never a successful task completion.
    if (
      active.lastAssistantMessage &&
      invalidatesPiFinalResponse(active.lastAssistantMessage) &&
      !active.pendingError &&
      !active.errorSurfaced
    ) {
      const assistantMessage = active.lastAssistantMessage;
      console.warn(
        `[PiRuntime] Assistant turn settled without a usable final reply (${formatPiInvalidFinalResponseDiagnostic(sessionId, assistantMessage, active.harnessModelProfile?.model)})`,
      );
      const { message, classified } = resolvePiInvalidFinalResponseError(assistantMessage);
      active.pendingError = { message, classified };
    }
    // Run settled with a deferred or surfaced failure: never complete it.
    // flushPendingError is idempotent after auto_retry_end.
    if (active.pendingError || active.errorSurfaced) {
      const failureReason = active.pendingError?.message ?? 'Pi failed before settlement.';
      console.warn(
        `[PiRuntime] agent_settled for ${sessionId} (outcome=failed, reason=${failureReason})`,
      );
      agentResourceDiagnostics.finishPiTurn(
        sessionId,
        this.host.sessionCount(),
        this.host.activeSessions().filter(session => session.isRunning).length,
        { failed: true, reason: failureReason },
      );
      onSettled?.({
        ok: false,
        error: failureReason,
      });
      this.host.failPendingFollowUps?.(sessionId, active, failureReason);
      this.host.flushPendingError(sessionId, active);
      void this.host.flushControlActions(sessionId, active);
      // Reset per-turn failure state once this turn's queued control actions
      // have been dropped so later idle control actions execute normally.
      active.turnFailed = false;
      return;
    }
    this.host.reconcileQueueOnTurnSettled?.(sessionId, active);
    active.retryPriorAnswer = '';
    const sessionSettledWithAnswer = this.host.transcript.markFinalAnswer(sessionId, active);
    this.host.transcript.flushContextUsageSync(sessionId);
    this.host.transcript.clearThrottleStateBySession(sessionId, false);
    active.lastUsedAt = Date.now();
    console.log(`[PiRuntime] agent_settled for ${sessionId} (outcome=completed)`);
    agentResourceDiagnostics.finishPiTurn(
      sessionId,
      this.host.sessionCount(),
      this.host.activeSessions().filter(session => session.isRunning).length,
      { failed: false },
    );
    const checkpoint = {
      checkpointWritten: active.summaryCheckpointWritten === true,
      checkpointSkipped: active.summaryCheckpointSkipped !== undefined,
      coveredWorkVersion: active.summaryCheckpointWorkVersion,
    };
    const summaryTurn: PiSummaryOmission = {
      workspaceRoot: active.workspaceRoot,
      workbenchRunId: active.workbenchRunId,
      lastCompletedAnswerMessageId: active.lastCompletedAnswerMessageId,
      lastCompletedAnswerText: active.lastCompletedAnswerText,
      summaryCheckpointGoal: active.summaryCheckpointGoal,
      turnFailed: active.turnFailed,
    };
    observeWorkbench(sessionId, () => {
      if (active.workbenchRunId) {
        this.host.getWorkbench(sessionId)?.settleObservedRun({
          sessionId,
          runId: active.workbenchRunId,
          artifactsReady: finalWorkVersion?.then(() => {}),
          onArtifactsReady: finalWorkVersion
            ? async artifacts => {
                const workVersion = await finalWorkVersion;
                const obligation = evaluateSummaryObligation({
                  ...checkpoint,
                  hasRecordedFiles: workVersion > 0,
                  workVersion,
                });
                if (obligation === 'fallback') {
                  await this.host.recordSummaryOmission(sessionId, summaryTurn, artifacts);
                }
              }
            : undefined,
          memoryCompletion: active.resourceState.chatMode
            ? undefined
            : this.host.createSessionMemoryCompletion(active),
          workspaceRoot: active.workspaceRoot,
          finalAnswer: active.lastCompletedAnswerText,
        });
      }
    });
    if (!sessionSettledWithAnswer) {
      this.host.getStore(sessionId)?.updateSession(sessionId, { status: CoworkSessionStatus.Idle });
    }
    onSettled?.({ ok: true, output: active.lastCompletedAnswerText.trim() || null });
    this.host.emit('complete', sessionId);
    void this.host.flushControlActions(sessionId, active);
  }
}
