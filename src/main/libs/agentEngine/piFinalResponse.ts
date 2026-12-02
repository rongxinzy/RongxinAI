import { PiAssistantStopReason, PiContentBlockType } from './piToolConstants';

const hasToolCall = (message: { content?: unknown }): boolean =>
  Array.isArray(message.content) &&
  message.content.some(block => block?.type === PiContentBlockType.ToolCall);

export const hasPiVisibleText = (message: { content?: unknown }): boolean => {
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

export const isPiThinkingOnlyResponse = (message: { content?: unknown }): boolean =>
  Array.isArray(message.content) &&
  message.content.some(block => block?.type === PiContentBlockType.Thinking) &&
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
