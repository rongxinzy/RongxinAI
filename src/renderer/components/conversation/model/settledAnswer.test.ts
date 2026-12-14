import { describe, expect, test } from 'vitest';

import type { CoworkMessage } from '../../../types/cowork';
import { projectSessionToTurns } from './projectTurns';
import {
  getSettledAnswerSplit,
  getSettledProcessGroupId,
  SETTLED_PROCESS_GROUP_PREFIX,
} from './settledAnswer';

const baseMessages: CoworkMessage[] = [
  { id: 'u1', type: 'user', content: 'Analyze repo', timestamp: 1000 },
  {
    id: 'th1',
    type: 'assistant',
    content: 'Inspecting workspace',
    timestamp: 1001,
    metadata: { isThinking: true, isFinal: true },
  },
  {
    id: 'tu1',
    type: 'tool_use',
    content: '',
    timestamp: 1002,
    metadata: { toolName: 'bash', toolUseId: 'c1', toolInput: { command: 'ls' } },
  },
  {
    id: 'tr1',
    type: 'tool_result',
    content: 'README.md',
    timestamp: 1003,
    metadata: { toolUseId: 'c1' },
  },
  { id: 'a-mid', type: 'assistant', content: 'Scanning files first.', timestamp: 1004 },
  {
    id: 'a-final',
    type: 'assistant',
    content: 'Done!',
    timestamp: 1005,
    metadata: { isFinalAnswer: true },
  },
];

const project = (messages: readonly CoworkMessage[], isStreaming = false) =>
  projectSessionToTurns({
    messages,
    toolActivities: [],
    artifacts: [],
    previewableTypes: new Set(),
    isStreaming,
  }).turns;

describe('getSettledAnswerSplit', () => {
  test('splits a settled turn into final answer, process parts and error notices', () => {
    const [turn] = project([
      ...baseMessages,
      {
        id: 'sys-err',
        type: 'system',
        content: 'Task aborted',
        timestamp: 1006,
        metadata: { error: 'aborted' },
      },
    ]);
    const split = getSettledAnswerSplit(turn);

    expect(split).not.toBeNull();
    expect(split?.finalPart.message.id).toBe('a-final');
    expect(split?.processParts.map(part => part.id)).toEqual(['group:reasoning:th1', 'text:a-mid']);
    expect(split?.errorNotices.map(part => part.id)).toEqual(['notice:sys-err']);
  });

  test('returns null while the turn is still streaming', () => {
    const [turn] = project(baseMessages, true);
    expect(turn.isComplete).toBe(false);
    expect(getSettledAnswerSplit(turn)).toBeNull();
  });

  test('returns null when an approval or question is pending', () => {
    const [turn] = project(baseMessages);
    expect(getSettledAnswerSplit({ ...turn, hasApproval: true })).toBeNull();
  });

  test('returns null without a final answer part', () => {
    const [turn] = project(baseMessages.filter(message => message.id !== 'a-final'));
    expect(getSettledAnswerSplit(turn)).toBeNull();
  });

  test('returns null when there is nothing to fold', () => {
    const [turn] = project([
      { id: 'u1', type: 'user', content: 'Hi', timestamp: 1000 },
      {
        id: 'a1',
        type: 'assistant',
        content: 'Hello!',
        timestamp: 1001,
        metadata: { isFinalAnswer: true },
      },
    ]);
    expect(getSettledAnswerSplit(turn)).toBeNull();
  });

  test('keeps the last final answer when several parts carry the flag', () => {
    const [turn] = project([
      ...baseMessages,
      {
        id: 'a-final-2',
        type: 'assistant',
        content: 'Done again!',
        timestamp: 1007,
        metadata: { isFinalAnswer: true },
      },
    ]);
    expect(getSettledAnswerSplit(turn)?.finalPart.message.id).toBe('a-final-2');
  });

  test('exposes a stable settled group id derived from the turn id', () => {
    expect(getSettledProcessGroupId('turn-7')).toBe(`${SETTLED_PROCESS_GROUP_PREFIX}turn-7`);
  });
});
