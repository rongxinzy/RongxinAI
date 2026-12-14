// @vitest-environment jsdom

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { CoworkToolActivityPhase } from '../../../../shared/cowork/toolActivity';
import { coworkLiveTextStore } from '../../../services/liveTextStore';
import { i18nService } from '../../../services/i18n';
import type { CoworkMessage } from '../../../types/cowork';
import { projectSessionToTurns } from '../model/projectTurns';
import { ConversationThread } from './ConversationThread';

const LONG_PROMPT =
  'Summarize the key findings from the workspace and explain the remaining questions.';

function renderTurnNavigator() {
  const messages = Array.from({ length: 6 }, (_, index) => [
    {
      id: `u${index}`,
      type: 'user' as const,
      content: index === 0 ? LONG_PROMPT : `Prompt ${index + 1}`,
      timestamp: 1000 + index * 2,
    },
    {
      id: `a${index}`,
      type: 'assistant' as const,
      content: `Reply ${index + 1}`,
      timestamp: 1001 + index * 2,
    },
  ]).flat();
  const { turns } = projectSessionToTurns({
    messages,
    toolActivities: [],
    artifacts: [],
    previewableTypes: new Set(),
    isStreaming: true,
  });
  const scrollRef = React.createRef<HTMLDivElement>();
  render(<ConversationThread turns={turns} skills={[]} scrollContainerRef={scrollRef} />);
  const nav = screen.getByRole('navigation', { name: i18nService.t('coworkConversationTurns') });
  return { nav, scroller: scrollRef.current! };
}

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
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      disconnect(): void {}
      observe(): void {}
      unobserve(): void {}
    },
  );
});

describe('ConversationThread', () => {
  test('renders thinking, tools and answer in strict chronological DOM order without repeating generic header', () => {
    const { turns } = projectSessionToTurns({
      messages: [
        { id: 'u1', type: 'user', content: 'Analyze repo', timestamp: 1000 },
        {
          id: 'th1',
          type: 'assistant',
          content: 'Inspecting workspace',
          timestamp: 1001,
          metadata: { isThinking: true },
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
          metadata: { toolUseId: 'c1', toolResult: 'README.md' },
        },
        { id: 'a1', type: 'assistant', content: 'Done!', timestamp: 1004 },
      ],
      toolActivities: [],
      artifacts: [],
      previewableTypes: new Set(),
      isStreaming: false,
    });

    const scrollRef = React.createRef<HTMLDivElement | null>();
    const { container } = render(
      <ConversationThread turns={turns} skills={[]} scrollContainerRef={scrollRef} />,
    );

    const log = container.querySelector('[role="log"]');
    expect(log).not.toBeNull();
    const scroller = container.querySelector('[role="log"] .cowork-conversation-scroll');
    expect(scroller).not.toBeNull();

    const collapsedGroupTrigger = container.querySelector('[data-slot="tool"]');
    expect(collapsedGroupTrigger).not.toBeNull();
    expect(collapsedGroupTrigger?.getAttribute('aria-expanded')).toBe('false');
    expect(collapsedGroupTrigger?.getAttribute('data-has-reasoning')).toBe('true');

    fireEvent.click(collapsedGroupTrigger!);

    const orderedNodes = Array.from(
      container.querySelectorAll(
        '.theme-fold-reasoning, [data-tool-name], .group.is-assistant .theme-message-body',
      ),
    );
    expect(orderedNodes).toHaveLength(3);
    expect(orderedNodes[0].classList.contains('theme-fold-reasoning')).toBe(true);
    expect(orderedNodes[1].getAttribute('data-tool-name')).toBe('bash');
    expect(orderedNodes[2].classList.contains('theme-message-body')).toBe(true);
    expect(container.querySelector('.theme-thinking-indicator')).toBeNull();
    expect(container.querySelector('.theme-chat-tool-icon')).toBeNull();
  });

  test('renders TurnNavigator rail once conversation reaches 6 turns', () => {
    const { nav } = renderTurnNavigator();
    expect(within(nav).getAllByRole('button')).toHaveLength(6);
  });

  test('opens a preview with the turn prompt when hovering its button', async () => {
    const { nav } = renderTurnNavigator();
    const button = within(nav).getAllByRole('button')[0];
    expect(button).not.toHaveAttribute('title');
    await userEvent.setup().hover(button);
    const preview = await screen.findByText(`${LONG_PROMPT.slice(0, 80)}…`, { selector: 'p' });
    expect(preview.closest('[data-slot="hover-card-content"]')).toBeVisible();
  });

  test('highlights the turn at the reading position and the last turn at the bottom', () => {
    const { nav, scroller } = renderTurnNavigator();
    Object.defineProperty(scroller, 'scrollHeight', { value: 3600 });
    const buttons = within(nav).getAllByRole('button');

    fireEvent.scroll(scroller, { target: { scrollTop: 620 } });
    expect(buttons[1]).toHaveAttribute('aria-current', 'step');
    expect(buttons[5]).not.toHaveAttribute('aria-current');
    expect(buttons[5]).toHaveAttribute('data-turn-state', 'streaming');

    fireEvent.scroll(scroller, { target: { scrollTop: 2960 } });
    expect(buttons[4]).toHaveAttribute('aria-current', 'step');

    fireEvent.scroll(scroller, { target: { scrollTop: 3000 } });
    expect(buttons[5]).toHaveAttribute('aria-current', 'step');
    expect(buttons[4]).not.toHaveAttribute('aria-current');
  });

  test('keeps the settled process and its nested activity group open after history is prepended', () => {
    const thought: CoworkMessage = {
      id: 'settled-thought',
      type: 'assistant',
      content: 'Review the second file.',
      timestamp: 3,
      metadata: { isThinking: true, isFinal: true },
    };
    const latest: CoworkMessage[] = [
      thought,
      {
        id: 'settled-read',
        type: 'tool_use',
        content: '',
        timestamp: 4,
        metadata: { toolName: 'read', toolUseId: 'settled-read' },
      },
      {
        id: 'settled-result',
        type: 'tool_result',
        content: 'Read complete.',
        timestamp: 5,
        metadata: { toolUseId: 'settled-read' },
      },
      {
        id: 'settled-answer',
        type: 'assistant',
        content: 'Analysis complete.',
        timestamp: 6,
        metadata: { isFinalAnswer: true },
      },
    ];
    const earlier: CoworkMessage[] = [
      { id: 'settled-user', type: 'user', content: 'Review both files.', timestamp: 1 },
      {
        ...thought,
        id: 'settled-earlier-thought',
        content: 'Review the first file.',
        timestamp: 2,
      },
    ];
    const scrollRef = React.createRef<HTMLDivElement>();
    const thread = (messages: CoworkMessage[], messagesOffset: number) => (
      <ConversationThread
        sessionId="settled-history"
        messagesOffset={messagesOffset}
        turns={
          projectSessionToTurns({
            messages,
            toolActivities: [],
            artifacts: [],
            previewableTypes: new Set(),
            isStreaming: false,
          }).turns
        }
        skills={[]}
        scrollContainerRef={scrollRef}
      />
    );
    const { container, rerender } = render(thread(latest, earlier.length));
    const summary = 'button[data-conversation-anchor="settled:orphan:settled-thought"]';
    const group = 'button[data-conversation-anchor="group:reasoning:settled-thought"]';

    fireEvent.click(container.querySelector(summary)!);
    fireEvent.click(container.querySelector(group)!);
    rerender(thread([...earlier, ...latest], 0));

    expect(container.querySelector('[data-turn-id="settled-user"]')).not.toBeNull();
    expect(container.querySelector(summary)?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector(group)?.getAttribute('aria-expanded')).toBe('true');
    expect(
      container.querySelector('[data-conversation-anchor="tool:settled-read"]'),
    ).not.toBeNull();
  });

  test('streams live thinking deltas visibly while isStreaming is true before thinking completes', async () => {
    const { turns } = projectSessionToTurns({
      messages: [
        { id: 'u-live', type: 'user', content: 'Think step by step', timestamp: 1000 },
        {
          id: 'th-live',
          type: 'assistant',
          content: 'Step 1:',
          timestamp: 1001,
          metadata: { isThinking: true, isStreaming: true, isFinal: false },
        },
      ],
      toolActivities: [],
      artifacts: [],
      previewableTypes: new Set(),
      isStreaming: true,
    });

    const scrollRef = React.createRef<HTMLDivElement | null>();
    const { container } = render(
      <ConversationThread turns={turns} skills={[]} scrollContainerRef={scrollRef} />,
    );

    const panel = container.querySelector('.theme-reasoning-panel');
    expect(panel).not.toBeNull();
    expect(panel?.hasAttribute('data-open')).toBe(true);
    expect(panel?.textContent).toContain('Step 1:');
    expect(container.querySelector('.theme-thinking-indicator')).toBeNull();
    expect(panel?.querySelector('.theme-conversation-scroll-fade-top')).not.toBeNull();
    expect(panel?.querySelector('.theme-conversation-scroll-fade-bottom')).not.toBeNull();

    await act(async () => {
      coworkLiveTextStore.applyChunk('th-live', { type: 'reasoning-start', id: 'r1' });
      coworkLiveTextStore.applyChunk('th-live', {
        type: 'reasoning-delta',
        id: 'r1',
        delta: 'Step 1: checking AST nodes smoothly',
      });
      await new Promise(resolve => window.requestAnimationFrame(() => resolve(undefined)));
    });

    expect(container.querySelector('.theme-reasoning-panel')?.textContent).toContain(
      'checking AST nodes smoothly',
    );
    coworkLiveTextStore.clear('th-live');
  });

  test('shows bottom status indicator while preparing/running a tool or awaiting next step', () => {
    const { turns: preparingTurns } = projectSessionToTurns({
      messages: [{ id: 'u-tool', type: 'user', content: 'Write code', timestamp: 1000 }],
      toolActivities: [
        {
          toolCallId: 'call-write-1',
          toolName: 'write',
          toolInput: { file_path: 'src/app.ts' },
          phase: CoworkToolActivityPhase.Preparing,
          progress: { argsChars: 640 },
          updatedAt: 1001,
        },
      ],
      artifacts: [],
      previewableTypes: new Set(),
      isStreaming: true,
    });

    const scrollRef = React.createRef<HTMLDivElement | null>();
    const preparingView = render(
      <ConversationThread turns={preparingTurns} skills={[]} scrollContainerRef={scrollRef} />,
    );
    const preparingStatus = preparingView.container.querySelector('[role="status"]');
    expect(preparingStatus).not.toBeNull();
    expect(preparingStatus?.textContent).toContain('640');

    const { turns: postToolTurns } = projectSessionToTurns({
      messages: [
        { id: 'u-post', type: 'user', content: 'Check dir', timestamp: 1000 },
        {
          id: 'tu-post',
          type: 'tool_use',
          content: '',
          timestamp: 1001,
          metadata: { toolName: 'bash', toolUseId: 'c1', toolInput: { command: 'ls' } },
        },
        {
          id: 'tr-post',
          type: 'tool_result',
          content: 'ok',
          timestamp: 1002,
          metadata: { toolUseId: 'c1', toolResult: 'ok' },
        },
      ],
      toolActivities: [],
      artifacts: [],
      previewableTypes: new Set(),
      isStreaming: true,
    });

    const postToolView = render(
      <ConversationThread turns={postToolTurns} skills={[]} scrollContainerRef={scrollRef} />,
    );
    expect(postToolView.container.querySelector('[role="status"]')).not.toBeNull();
  });

  test('omits the bottom waiting indicator while grouped reasoning is actively streaming after a tool', () => {
    const { turns } = projectSessionToTurns({
      messages: [
        { id: 'u-grouped-think', type: 'user', content: 'Inspect and reason', timestamp: 1000 },
        {
          id: 'tu-grouped-think',
          type: 'tool_use',
          content: '',
          timestamp: 1001,
          metadata: { toolName: 'bash', toolUseId: 'c1', toolInput: { command: 'ls' } },
        },
        {
          id: 'tr-grouped-think',
          type: 'tool_result',
          content: 'ok',
          timestamp: 1002,
          metadata: { toolUseId: 'c1', toolResult: 'ok' },
        },
        {
          id: 'th-grouped-think',
          type: 'assistant',
          content: 'Reviewing output...',
          timestamp: 1003,
          metadata: { isThinking: true, isStreaming: true, isFinal: false },
        },
      ],
      toolActivities: [],
      artifacts: [],
      previewableTypes: new Set(),
      isStreaming: true,
    });

    const scrollRef = React.createRef<HTMLDivElement | null>();
    const { container } = render(
      <ConversationThread turns={turns} skills={[]} scrollContainerRef={scrollRef} />,
    );

    const groupTrigger = container.querySelector('[data-slot="tool"]');
    expect(groupTrigger?.textContent).toContain(i18nService.t('codingAgentReasoningActive'));
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  test('virtualizes long sessions to a bounded DOM window', () => {
    const messages = Array.from({ length: 200 }, (_, index) => [
      {
        id: `vu-${index}`,
        type: 'user' as const,
        content: `Turn ${index}`,
        timestamp: 1000 + index * 2,
      },
      {
        id: `va-${index}`,
        type: 'assistant' as const,
        content: `Answer ${index}`,
        timestamp: 1001 + index * 2,
      },
    ]).flat();

    const { turns } = projectSessionToTurns({
      messages,
      toolActivities: [],
      artifacts: [],
      previewableTypes: new Set(),
      isStreaming: false,
    });

    const scrollRef = React.createRef<HTMLDivElement | null>();
    const virtualized = render(
      <ConversationThread
        sessionId="s-virtual"
        turns={turns}
        skills={[]}
        scrollContainerRef={scrollRef}
      />,
    );
    const mountedCount = virtualized.container.querySelectorAll('[data-turn-id]').length;
    expect(mountedCount).toBeGreaterThan(0);
    expect(mountedCount).toBeLessThan(30);
  });
});
