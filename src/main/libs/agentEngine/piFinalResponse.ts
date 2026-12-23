import { CoworkErrorKind, makeCoworkError, type CoworkError } from '../../../common/coworkError';
import { t } from '../../i18n';
import { PiAssistantStopReason, PiContentBlockType } from './piToolConstants';
import type { PiUsage } from './piRuntimeSessionState';

interface PiDiagnosticAssistantMessage {
  model?: string;
  stopReason?: string;
  rawStopReason?: string;
  usage?: Partial<PiUsage>;
  content?: unknown;
}

const hasToolCall = (message: { content?: unknown }): boolean =>
  Array.isArray(message.content) &&
  message.content.some(block => block?.type === PiContentBlockType.ToolCall);

const hasPiVisibleText = (message: { content?: unknown }): boolean => {
  if (typeof message.content === 'string') {
    return message.content.trim().length > 0;
  }
  if (!Array.isArray(message.content)) return false;
  return message.content.some(
    block =>
      block?.type === PiContentBlockType.Text &&
      typeof block.text === 'string' &&
      block.text.trim().length > 0,
  );
};

const isPiThinkingOnlyResponse = (message: { content?: unknown }): boolean =>
  Array.isArray(message.content) &&
  message.content.some(block => block?.type === PiContentBlockType.Thinking) &&
  !hasToolCall(message) &&
  !hasPiVisibleText(message);

export const isPiEmptyStopResponse = (message: {
  stopReason?: string;
  content?: unknown;
}): boolean =>
  message.stopReason === PiAssistantStopReason.Stop &&
  !hasToolCall(message) &&
  !hasPiVisibleText(message);

export const isPiFinalResponse = (message: { stopReason?: string; content?: unknown }): boolean =>
  message.stopReason === PiAssistantStopReason.Stop &&
  hasPiVisibleText(message) &&
  !hasToolCall(message);

export const invalidatesPiFinalResponse = (message: {
  stopReason?: string;
  content?: unknown;
}): boolean =>
  message.stopReason === PiAssistantStopReason.Aborted ||
  message.stopReason === PiAssistantStopReason.Error ||
  message.stopReason === PiAssistantStopReason.Length ||
  message.stopReason === PiAssistantStopReason.ToolUse ||
  (message.stopReason === PiAssistantStopReason.Stop && !hasPiVisibleText(message)) ||
  hasToolCall(message);

export function resolvePiInvalidFinalResponseError(assistantMessage: {
  stopReason?: string;
  content?: unknown;
}): { kind: CoworkErrorKind; message: string; classified: CoworkError } {
  const isOutputTruncated = assistantMessage.stopReason === PiAssistantStopReason.Length;
  const emptyStop = isPiEmptyStopResponse(assistantMessage);
  const message = isOutputTruncated
    ? t('coworkErrorOutputTruncated')
    : emptyStop
      ? isPiThinkingOnlyResponse(assistantMessage)
        ? t('taskThinkingOnly')
        : t('coworkErrorEmptyResponse')
      : t('modelPoolStreamInterrupted');
  const kind = isOutputTruncated
    ? CoworkErrorKind.OutputTruncated
    : emptyStop
      ? CoworkErrorKind.EmptyResponse
      : CoworkErrorKind.StreamInterrupted;
  return {
    kind,
    message,
    classified: makeCoworkError(kind, message),
  };
}

export function formatPiInvalidFinalResponseDiagnostic(
  sessionId: string,
  message: PiDiagnosticAssistantMessage,
  fallbackModel?: string,
): string {
  let thinkingBlocks = 0;
  let thinkingChars = 0;
  let textBlocks = 0;
  let textChars = 0;
  let toolCalls = 0;

  if (typeof message.content === 'string') {
    if (message.content.length > 0) {
      textBlocks = 1;
      textChars = message.content.length;
    }
  } else if (Array.isArray(message.content)) {
    for (const block of message.content as Array<{
      type?: unknown;
      text?: unknown;
      thinking?: unknown;
    }>) {
      if (block?.type === PiContentBlockType.Thinking) {
        thinkingBlocks += 1;
        if (typeof block.thinking === 'string') thinkingChars += block.thinking.length;
      } else if (block?.type === PiContentBlockType.Text) {
        textBlocks += 1;
        if (typeof block.text === 'string') textChars += block.text.length;
      } else if (block?.type === PiContentBlockType.ToolCall) {
        toolCalls += 1;
      }
    }
  }

  const parts = [
    `sessionId=${sessionId}`,
    `model=${message.model || fallbackModel || 'unknown'}`,
    `stopReason=${message.stopReason ?? 'unknown'}`,
  ];
  if (typeof message.rawStopReason === 'string' && message.rawStopReason.length > 0) {
    parts.push(`rawStopReason=${message.rawStopReason}`);
  }
  if (message.usage) {
    const usageParts = [
      `input=${message.usage.input ?? 0}`,
      `output=${message.usage.output ?? 0}`,
      `cacheRead=${message.usage.cacheRead ?? 0}`,
    ];
    if (typeof message.usage.cacheWrite === 'number' && message.usage.cacheWrite > 0) {
      usageParts.push(`cacheWrite=${message.usage.cacheWrite}`);
    }
    if (typeof message.usage.reasoning === 'number' && message.usage.reasoning > 0) {
      usageParts.push(`reasoning=${message.usage.reasoning}`);
    }
    if (typeof message.usage.totalTokens === 'number') {
      usageParts.push(`total=${message.usage.totalTokens}`);
    }
    parts.push(`usage={${usageParts.join(',')}}`);
  }
  parts.push(
    `thinkingBlocks=${thinkingBlocks}`,
    `thinkingChars=${thinkingChars}`,
    `textBlocks=${textBlocks}`,
    `textChars=${textChars}`,
    `toolCalls=${toolCalls}`,
  );
  return parts.join(', ');
}
