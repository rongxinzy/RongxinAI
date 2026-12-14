import { expect, test } from 'vitest';
import {
  formatPiInvalidFinalResponseDiagnostic,
  invalidatesPiFinalResponse,
  isPiEmptyStopResponse,
  isPiFinalResponse,
} from './piFinalResponse';
import { PiAssistantStopReason, PiContentBlockType } from './piToolConstants';

test('tool-call preambles are not final answers even if the provider reports stop', () => {
  expect(
    isPiFinalResponse({
      stopReason: PiAssistantStopReason.Stop,
      content: [
        { type: PiContentBlockType.Text, text: 'I need to set the fill type.' },
        { type: PiContentBlockType.ToolCall, name: 'edit' },
      ],
    }),
  ).toBe(false);
});
test('only a terminal response qualifies as a final answer', () => {
  expect(
    isPiFinalResponse({
      stopReason: PiAssistantStopReason.Stop,
      content: [{ type: PiContentBlockType.Text, text: 'Final report' }],
    }),
  ).toBe(true);
  expect(isPiFinalResponse({ stopReason: PiAssistantStopReason.Length })).toBe(false);
  expect(isPiFinalResponse({ stopReason: PiAssistantStopReason.Error })).toBe(false);
  expect(isPiFinalResponse({})).toBe(false);
});

test('tool responses and interrupted responses invalidate an earlier final answer', () => {
  expect(invalidatesPiFinalResponse({ stopReason: PiAssistantStopReason.ToolUse })).toBe(true);
  expect(
    invalidatesPiFinalResponse({
      stopReason: PiAssistantStopReason.Stop,
      content: [{ type: PiContentBlockType.ToolCall }],
    }),
  ).toBe(true);
  expect(invalidatesPiFinalResponse({ stopReason: PiAssistantStopReason.Length })).toBe(true);
  expect(invalidatesPiFinalResponse({ stopReason: PiAssistantStopReason.Aborted })).toBe(true);
  expect(invalidatesPiFinalResponse({ stopReason: PiAssistantStopReason.Error })).toBe(true);
});

test.each(['', '   '])('thinking with only %j text cannot be a successful final answer', text => {
  const message = {
    stopReason: PiAssistantStopReason.Stop,
    content: [
      { type: PiContentBlockType.Thinking, thinking: 'Still thinking.' },
      { type: PiContentBlockType.Text, text },
    ],
  };
  expect(isPiFinalResponse(message)).toBe(false);
  expect(invalidatesPiFinalResponse(message)).toBe(true);
  message.content[1]!.text = 'A visible answer';
  expect(isPiFinalResponse(message)).toBe(true);
  expect(invalidatesPiFinalResponse(message)).toBe(false);
});

test.each([
  { label: 'empty array', content: [] },
  { label: 'undefined content', content: undefined },
  {
    label: 'whitespace-only text block',
    content: [{ type: PiContentBlockType.Text, text: '  \n\t' }],
  },
  { label: 'empty string content', content: ' \n\t ' },
])(
  'stop response with $label and no thinking block is not final and invalidates completion',
  ({ content }) => {
    const message = {
      stopReason: PiAssistantStopReason.Stop,
      content,
    };
    expect(isPiFinalResponse(message)).toBe(false);
    expect(invalidatesPiFinalResponse(message)).toBe(true);
    expect(isPiEmptyStopResponse(message)).toBe(true);
  },
);

test('isPiEmptyStopResponse distinguishes stop-without-text from aborted/length/tool calls', () => {
  expect(
    isPiEmptyStopResponse({
      stopReason: PiAssistantStopReason.Stop,
      content: [{ type: PiContentBlockType.Thinking, thinking: 'Internal reasoning' }],
    }),
  ).toBe(true);
  expect(
    isPiEmptyStopResponse({
      stopReason: PiAssistantStopReason.Aborted,
      content: [],
    }),
  ).toBe(false);
  expect(
    isPiEmptyStopResponse({
      stopReason: PiAssistantStopReason.Length,
      content: [],
    }),
  ).toBe(false);
  expect(
    isPiEmptyStopResponse({
      stopReason: PiAssistantStopReason.Stop,
      content: [{ type: PiContentBlockType.ToolCall, name: 'read' }],
    }),
  ).toBe(false);
});

test('formatPiInvalidFinalResponseDiagnostic summarizes stop reason, usage, and block counts without text content', () => {
  const line = formatPiInvalidFinalResponseDiagnostic(
    'sess-42',
    {
      model: 'glm-5.3-flash',
      stopReason: PiAssistantStopReason.Stop,
      rawStopReason: 'stop',
      usage: { input: 44, output: 260, cacheRead: 31, totalTokens: 304 },
      content: [
        { type: PiContentBlockType.Thinking, thinking: 'secret thought' },
        { type: PiContentBlockType.Text, text: '   ' },
      ],
    },
    'fallback-model',
  );
  expect(line).toContain('sessionId=sess-42');
  expect(line).toContain('model=glm-5.3-flash');
  expect(line).toContain('stopReason=stop');
  expect(line).toContain('rawStopReason=stop');
  expect(line).toContain('usage={input=44,output=260,cacheRead=31,total=304}');
  expect(line).toContain(
    'thinkingBlocks=1, thinkingChars=14, textBlocks=1, textChars=3, toolCalls=0',
  );
  expect(line).not.toContain('secret thought');
});
