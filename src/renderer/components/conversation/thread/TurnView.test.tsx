// @vitest-environment jsdom

import { fireEvent, render } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { CoworkErrorKind } from '../../../../common/coworkError';
import { i18nService } from '../../../services/i18n';
import type { CoworkMessage } from '../../../types/cowork';
import { projectSessionToTurns } from '../model/projectTurns';
import { TurnView } from './TurnView';

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    value: 600,
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    value: 800,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    value: 600,
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      disconnect(): void {}
      observe(): void {}
      unobserve(): void {}
    },
  );
});

const settledMessages: CoworkMessage[] = [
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
    metadata: { isFinalAnswer: true, metrics: { completedAt: 43_000 } },
  },
];

interface RenderOptions {
  isStreaming?: boolean;
  forceExpand?: boolean;
  hasApproval?: boolean;
  messages?: readonly CoworkMessage[];
}

const getFirstTurn = ({
  isStreaming = false,
  hasApproval = false,
  messages = settledMessages,
}: RenderOptions = {}) => {
  const { turns } = projectSessionToTurns({
    messages,
    toolActivities: [],
    artifacts: [],
    previewableTypes: new Set(),
    isStreaming,
  });
  return hasApproval ? { ...turns[0], hasApproval: true } : turns[0];
};

const renderFirstTurn = (options: RenderOptions = {}) =>
  render(<TurnView turn={getFirstTurn(options)} skills={[]} forceExpand={options.forceExpand} />);

const findSettledTrigger = (container: HTMLElement): HTMLElement | null =>
  container.querySelector<HTMLElement>('button[data-conversation-anchor^="settled:"]');

describe('TurnView settled process folding (DESIGN.md v6.2)', () => {
  test('folds the intermediate process behind a collapsed summary, keeping the final answer and error notices visible', () => {
    const { container } = renderFirstTurn({
      messages: [
        ...settledMessages,
        {
          id: 'sys-err',
          type: 'system',
          content: 'Task aborted',
          timestamp: 1006,
          metadata: { error: 'aborted' },
        },
      ],
    });

    const trigger = findSettledTrigger(container);
    expect(trigger).not.toBeNull();
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).toContain('Done!');
    expect(container.textContent).toContain('Task aborted');
    expect(container.textContent).not.toContain('Scanning files first.');
  });

  test.each([
    [0, '0 秒', '0s'],
    [59, '59 秒', '59s'],
    [60, '1 分钟', '1m'],
    [61, '1 分钟 1 秒', '1m 1s'],
    [3599, '59 分钟 59 秒', '59m 59s'],
    [3600, '1 小时', '1h'],
    [3723, '1 小时 2 分钟 3 秒', '1h 2m 3s'],
  ])('formats %i elapsed seconds using hours, minutes and seconds', (seconds, zh, en) => {
    const { container } = renderFirstTurn({
      messages: settledMessages.map(message =>
        message.id === 'a-final'
          ? {
              ...message,
              metadata: { isFinalAnswer: true, metrics: { completedAt: 1000 + seconds * 1000 } },
            }
          : message,
      ),
    });

    expect(findSettledTrigger(container)?.textContent).toBe(
      i18nService.getLanguage() === 'zh' ? `已完成 · 用时 ${zh}` : `Completed · Took ${en}`,
    );
  });

  test.each([undefined, 999])(
    'omits an unavailable or invalid completion time (%s)',
    completedAt => {
      const { container } = renderFirstTurn({
        messages: settledMessages.map(message =>
          message.id === 'a-final'
            ? { ...message, metadata: { isFinalAnswer: true, metrics: { completedAt } } }
            : message,
        ),
      });

      expect(findSettledTrigger(container)?.textContent).toBe(
        i18nService.t('coworkSettledProcessCompleted'),
      );
    },
  );

  test('expands the process group on click and reveals the intermediate text', () => {
    const { container } = renderFirstTurn();
    const trigger = findSettledTrigger(container);
    expect(trigger).not.toBeNull();

    fireEvent.click(trigger!);
    expect(trigger?.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('Scanning files first.');
  });

  test('keeps the streaming turn flat until it settles', () => {
    const messages = settledMessages.map(message =>
      message.id === 'u1' ? { ...message, id: 'u-streaming' } : message,
    );
    const { container, rerender } = renderFirstTurn({ isStreaming: true, messages });

    expect(findSettledTrigger(container)).toBeNull();
    expect(container.textContent).toContain('Scanning files first.');
    expect(container.textContent).toContain('Done!');

    rerender(<TurnView turn={getFirstTurn({ messages })} skills={[]} />);

    expect(findSettledTrigger(container)?.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('Scanning files first.');
    expect(container.textContent).toContain('Done!');
  });

  test('keeps turns with a pending approval or question flat', () => {
    const { container } = renderFirstTurn({ hasApproval: true });

    expect(findSettledTrigger(container)).toBeNull();
    expect(container.textContent).toContain('Scanning files first.');
  });

  test('keeps export rendering fully flat and expanded', () => {
    const { container } = renderFirstTurn({ forceExpand: true });

    expect(findSettledTrigger(container)).toBeNull();
    expect(container.textContent).toContain('Scanning files first.');
  });

  test('stays collapsed with failure details inside the process', () => {
    // Distinct turn id: the previous test's manual expansion persists globally.
    const { container } = renderFirstTurn({
      messages: settledMessages.map(message => {
        if (message.id === 'u1') return { ...message, id: 'u-err' };
        if (message.id === 'tr1') {
          return { ...message, metadata: { toolUseId: 'c1', isError: true } };
        }
        return message;
      }),
    });

    const trigger = findSettledTrigger(container);
    expect(trigger).not.toBeNull();
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-tool-state="output-error"]')).toBeNull();

    fireEvent.click(trigger!);
    expect(container.querySelector('[data-tool-state="output-error"]')).not.toBeNull();
  });

  test('renders OutputTruncated with output-limit guidance instead of stream interruption', () => {
    const previousLanguage = i18nService.getLanguage();
    i18nService.setLanguage('zh', { persist: false });
    try {
      const expected = i18nService.t('coworkErrorOutputTruncated');
      const { container } = renderFirstTurn({
        messages: [
          ...settledMessages,
          {
            id: 'sys-output-truncated',
            type: 'system',
            content: '',
            timestamp: 1006,
            metadata: {
              error: expected,
              errorKind: CoworkErrorKind.OutputTruncated,
            },
          },
        ],
      });
      expect(container.textContent).toContain(expected);
      expect(container.textContent).not.toContain(i18nService.t('coworkErrorStreamInterrupted'));
    } finally {
      i18nService.setLanguage(previousLanguage, { persist: false });
    }
  });
});
