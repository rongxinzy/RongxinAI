import {
  PiAssistantStopReason,
  PiContentBlockType,
  type PiWriteRecoveryMessage,
} from './piToolConstants';
import { PiSubagentTerminationReason } from './piSubagentConstants';

export const PiSubagentEventType = {
  AgentEnd: 'agent_end',
  AgentSettled: 'agent_settled',
  Error: 'error',
  MessageEnd: 'message_end',
  ToolExecutionStart: 'tool_execution_start',
  ToolExecutionUpdate: 'tool_execution_update',
  ToolExecutionEnd: 'tool_execution_end',
} as const;
export const PiMessageRole = { Assistant: 'assistant' } as const;

export type PiSubagentChildToolEvent = {
  type: 'tool_execution_start' | 'tool_execution_update' | 'tool_execution_end';
  toolCallId: string;
  parentToolCallId?: string;
  toolName: string;
  args?: unknown;
  result?: unknown;
  partialResult?: unknown;
  isError?: boolean;
};

type PiSubagentMessage = PiWriteRecoveryMessage & { role: string; errorMessage?: string };
type PiSubagentEvent = {
  type: string;
  message?: PiSubagentMessage;
  toolCallId?: string;
  toolName?: string;
  args?: unknown;
  result?: unknown;
  partialResult?: unknown;
  isError?: boolean;
};

export interface PiSubagentSession {
  prompt(text: string): Promise<void>;
  subscribe(listener: (event: PiSubagentEvent) => void): () => void;
}
export interface PiSubagentExecutionMetadata {
  terminationReason: (typeof PiSubagentTerminationReason)[keyof typeof PiSubagentTerminationReason];
  durationMs: number;
  assistantTurns: number;
  toolCalls: number;
}
export interface PiSubagentExecutionResult extends PiSubagentExecutionMetadata {
  output: string;
}

/** Default wall-clock ceiling (15 minutes) for a single subagent run. */
export const DEFAULT_SUBAGENT_WALL_CLOCK_TIMEOUT_MS = 15 * 60_000;

/** Default idle-event ceiling (3 minutes) without any Pi session event before failing a wedged subagent. */
export const DEFAULT_SUBAGENT_IDLE_TIMEOUT_MS = 3 * 60_000;

export interface RunPiSubagentOptions {
  signal?: AbortSignal;
  parentToolCallId?: string;
  onChildToolEvent?: (event: PiSubagentChildToolEvent) => void;
  /** Wall-clock timeout in ms (default 15m; pass 0 or Infinity to disable). */
  wallClockTimeoutMs?: number;
  /** Idle-event timeout in ms (default 3m; pass 0 or Infinity to disable). */
  idleTimeoutMs?: number;
}

const resolveOptionalTimeoutMs = (
  value: number | undefined,
  defaultMs: number,
): number | undefined => {
  if (value === undefined) return defaultMs;
  return Number.isFinite(value) && value > 0 ? value : undefined;
};

/** Pi owns retries, compaction and tool turns. The parent owns cancellation and bounded timeouts. */
export function runPiSubagent(
  session: PiSubagentSession,
  task: string,
  options: RunPiSubagentOptions = {},
): Promise<PiSubagentExecutionResult> {
  const wallClockMs = resolveOptionalTimeoutMs(
    options.wallClockTimeoutMs,
    DEFAULT_SUBAGENT_WALL_CLOCK_TIMEOUT_MS,
  );
  const idleMs = resolveOptionalTimeoutMs(options.idleTimeoutMs, DEFAULT_SUBAGENT_IDLE_TIMEOUT_MS);

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let latestAnswer = '';
    let pendingError: string | undefined;
    let settled = false;
    let assistantTurns = 0;
    let toolCalls = 0;
    let unsubscribe = (): void => {};
    let wallClockTimer: ReturnType<typeof setTimeout> | undefined;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimers = (): void => {
      if (wallClockTimer) {
        clearTimeout(wallClockTimer);
        wallClockTimer = undefined;
      }
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = undefined;
      }
    };
    const cleanup = (): void => {
      clearTimers();
      unsubscribe();
      options.signal?.removeEventListener('abort', onAbort);
    };
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const finish = (
      output: string,
      terminationReason: PiSubagentExecutionMetadata['terminationReason'],
    ): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        output,
        terminationReason,
        durationMs: Math.max(0, Date.now() - startedAt),
        assistantTurns,
        toolCalls,
      });
    };
    const armIdleTimer = (): void => {
      if (idleMs === undefined || settled) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        fail(new Error(`Subagent timed out after ${Math.round(idleMs / 1000)}s without activity.`));
      }, idleMs);
      idleTimer.unref?.();
    };
    const onAbort = (): void => fail(options.signal?.reason ?? new Error('Subagent cancelled.'));
    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (wallClockMs !== undefined) {
      wallClockTimer = setTimeout(() => {
        fail(
          new Error(
            `Subagent timed out after ${Math.round(wallClockMs / 1000)}s wall-clock limit.`,
          ),
        );
      }, wallClockMs);
      wallClockTimer.unref?.();
    }
    armIdleTimer();
    try {
      const subscribed = session.subscribe(event => {
        if (settled) return;
        armIdleTimer();
        const message = event.message;
        if (
          event.type === PiSubagentEventType.MessageEnd &&
          message?.role === PiMessageRole.Assistant
        ) {
          assistantTurns += 1;
          if (message.stopReason === PiAssistantStopReason.Error) {
            pendingError = message.errorMessage || 'Subagent encountered an error';
            return;
          }
          pendingError = undefined;
          const text =
            typeof message.content === 'string'
              ? message.content.trim()
              : message.content
                  .filter(
                    block =>
                      block.type === PiContentBlockType.Text && typeof block.text === 'string',
                  )
                  .map(block => block.text)
                  .join('\n')
                  .trim();
          if (text) latestAnswer = text;
        }
        if (
          event.type === PiSubagentEventType.ToolExecutionStart ||
          event.type === PiSubagentEventType.ToolExecutionUpdate ||
          event.type === PiSubagentEventType.ToolExecutionEnd
        ) {
          if (event.type === PiSubagentEventType.ToolExecutionStart) toolCalls += 1;
          if (options.onChildToolEvent && event.toolCallId && event.toolName) {
            options.onChildToolEvent({
              type: event.type,
              toolCallId: event.toolCallId,
              parentToolCallId: options.parentToolCallId,
              toolName: event.toolName,
              args: event.args,
              result: event.result,
              partialResult: event.partialResult,
              isError: event.isError,
            });
          }
        }
        if (event.type === PiSubagentEventType.Error) {
          finish(
            `Error: ${message?.errorMessage || 'Subagent encountered an error'}`,
            PiSubagentTerminationReason.Error,
          );
        } else if (event.type === PiSubagentEventType.AgentSettled) {
          finish(
            pendingError ? `Error: ${pendingError}` : latestAnswer || '(no output)',
            pendingError ? PiSubagentTerminationReason.Error : PiSubagentTerminationReason.Settled,
          );
        }
      });
      unsubscribe = subscribed;
      if (settled) {
        subscribed();
        return;
      }
      options.signal?.throwIfAborted();
      void session.prompt(task).catch(fail);
    } catch (error) {
      fail(error);
    }
  });
}
