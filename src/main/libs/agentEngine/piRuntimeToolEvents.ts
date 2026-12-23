/**
 * Maps Pi tool lifecycle events onto Cowork tool_use/tool_result messages,
 * live tool activity updates, workbench observations, and artifact recording.
 */

import { randomUUID } from 'crypto';

import { CoworkToolActivityPhase } from '../../../shared/cowork/toolActivity';
import { agentResourceDiagnostics } from '../../agentResourceDiagnostics';
import type { CoworkMessage, CoworkStore } from '../../coworkStore';
import { observeWorkbench } from '../../workbenchTask/observe';
import type { WorkbenchTaskService } from '../../workbenchTask/taskService';
import type { ActivePiSession, PiEvent } from './piRuntimeSessionState';
import { syncPiToolResultDisplayText } from './piToolResultDisplayText';
import { getPiPreparingToolActivity, toToolActivityInput } from './toolActivity';

export interface PiRuntimeToolEventHost {
  getStore(sessionId: string): CoworkStore | null;
  getWorkbench(sessionId: string): WorkbenchTaskService | null;
  emit(event: string, ...args: unknown[]): void;
}

/** Track preparing tool-call activity emitted inside assistant message_update deltas. */
export function handlePiPreparingToolCallActivity(
  host: Pick<PiRuntimeToolEventHost, 'emit'>,
  sessionId: string,
  active: ActivePiSession,
  event: PiEvent,
): void {
  const assistantEvent = event.assistantMessageEvent;
  if (!assistantEvent?.type.startsWith('toolcall_')) return;
  const contentIndex = assistantEvent.contentIndex ?? -1;
  const fallbackToolCallId =
    active.preparingToolCallIdByContentIndex.get(contentIndex) ??
    `pi-preparing:${event.message?.id ?? sessionId}:${contentIndex}`;
  const activity = getPiPreparingToolActivity(assistantEvent, fallbackToolCallId);
  if (!activity) return;
  const previousToolCallId = active.preparingToolCallIdByContentIndex.get(contentIndex);
  if (previousToolCallId && previousToolCallId !== activity.toolCallId) {
    const removeEvent = active.toolActivityTracker.remove(previousToolCallId);
    if (removeEvent) host.emit('toolActivity', sessionId, removeEvent);
  }
  active.preparingToolCallIdByContentIndex.set(contentIndex, activity.toolCallId);
  const activityEvent = active.toolActivityTracker.upsert(activity);
  if (activityEvent) host.emit('toolActivity', sessionId, activityEvent);
}

/** Handle Pi tool_execution_start / _end / _update events. Returns true if handled. */
export function handlePiToolExecutionEvent(
  host: PiRuntimeToolEventHost,
  sessionId: string,
  active: ActivePiSession,
  event: PiEvent,
): boolean {
  switch (event.type) {
    case 'tool_execution_start': {
      active.lastCompletedAnswerMessageId = null;
      active.lastCompletedAnswerText = '';
      // Agent invoked a tool → emit a tool_use message so the UI renders the tool card.
      // Preserve the shared tool_use message shape.
      if (!event.toolCallId || !event.toolName) return true;
      const parentToolCallId = (event as { parentToolCallId?: string }).parentToolCallId;
      const runningActivity = active.toolActivityTracker.upsert(
        {
          toolCallId: event.toolCallId,
          parentToolCallId,
          toolName: event.toolName,
          toolInput: toToolActivityInput(event.args),
        },
        CoworkToolActivityPhase.Running,
      );
      active.toolStartedAtByCallId.set(event.toolCallId, Date.now());
      if (runningActivity) host.emit('toolActivity', sessionId, runningActivity);

      // Nested tool calls (carrying parentToolCallId) are live execution events;
      // do not emit standalone tool_use messages into the persisted transcript.
      if (parentToolCallId) return true;

      const toolUseMsg: CoworkMessage = {
        id: randomUUID(),
        type: 'tool_use',
        content: `Using tool: ${event.toolName}`,
        timestamp: Date.now(),
        metadata: {
          toolName: event.toolName,
          toolInput: toToolInputRecord(event.args),
          toolUseId: event.toolCallId,
        },
      };
      // Emit the persisted message (store assigns its own id) to keep the
      // rendered id and DB id in sync — see message_end note.
      const store = host.getStore(sessionId);
      const emittedToolUse = store ? store.messages.addMessage(sessionId, toolUseMsg) : toolUseMsg;
      host.emit('message', sessionId, emittedToolUse);
      active.artifactRecorder?.onToolStart(event.toolCallId, event.toolName, event.args);
      return true;
    }

    case 'tool_execution_end': {
      // Tool finished → emit tool_result linked by toolUseId.
      if (!event.toolCallId) return true;
      const toolCallId = event.toolCallId;
      const removeActivity = active.toolActivityTracker.remove(toolCallId);
      if (removeActivity) host.emit('toolActivity', sessionId, removeActivity);
      const parentToolCallId = (event as { parentToolCallId?: string }).parentToolCallId;
      if (parentToolCallId) return true;
      // Avoid duplicate result for the same call.
      if (active.toolResultMessageIdByCallId.has(toolCallId)) return true;
      const resultText = event.displayResultText ?? syncPiToolResultDisplayText(event.result);
      const resultIsError = Boolean(event.isError) || extractToolResultIsError(event.result);
      agentResourceDiagnostics.recordPiToolResult(sessionId, resultText.length * 2);
      observeWorkbench(sessionId, () => {
        if (active.workbenchRunId) {
          host
            .getWorkbench(sessionId)
            ?.recordToolResult(active.workbenchRunId, toolCallId, event.result, resultIsError);
        }
      });
      const toolResultMsg: CoworkMessage = {
        id: randomUUID(),
        type: 'tool_result',
        content: resultText,
        timestamp: Date.now(),
        metadata: {
          toolUseId: toolCallId,
          isError: resultIsError,
          isStreaming: false,
          isFinal: true,
          ...(active.toolStartedAtByCallId.has(toolCallId)
            ? {
                metrics: {
                  toolDurationMs: Math.max(
                    0,
                    Date.now() - (active.toolStartedAtByCallId.get(toolCallId) ?? Date.now()),
                  ),
                },
              }
            : {}),
        },
      };
      active.toolStartedAtByCallId.delete(toolCallId);
      const store = host.getStore(sessionId);
      const emittedToolResult = store
        ? store.messages.addMessage(sessionId, toolResultMsg)
        : toolResultMsg;
      active.toolResultMessageIdByCallId.set(toolCallId, emittedToolResult.id);
      host.emit('message', sessionId, emittedToolResult);
      active.artifactRecorder?.onToolEnd({
        toolCallId,
        toolName: event.toolName,
        args: event.args,
        result: event.result,
        isError: resultIsError,
        resultMessageId: emittedToolResult.id,
      });
      return true;
    }

    case 'tool_execution_update': {
      if (!event.toolCallId) return true;
      const parentToolCallId = (event as { parentToolCallId?: string }).parentToolCallId;
      const runningActivity = active.toolActivityTracker.upsert(
        {
          toolCallId: event.toolCallId,
          parentToolCallId,
          toolName: event.toolName,
          toolInput: toToolActivityInput(event.args),
          partialResult: (event as { partialResult?: unknown }).partialResult,
        },
        CoworkToolActivityPhase.Running,
      );
      if (runningActivity) {
        host.emit('toolActivity', sessionId, runningActivity);
      }
      return true;
    }

    default:
      return false;
  }
}

/** Normalize Pi tool args into a plain record for CoworkMessage metadata. */
function toToolInputRecord(args: unknown): Record<string, unknown> {
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    return args as Record<string, unknown>;
  }
  if (args === undefined || args === null) return {};
  return { value: args };
}

function extractToolResultIsError(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false;
  const details = (result as { details?: unknown }).details;
  if (!details || typeof details !== 'object') return false;
  return Boolean((details as { isError?: unknown }).isError);
}
