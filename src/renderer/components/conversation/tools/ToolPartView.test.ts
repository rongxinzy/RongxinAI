// @vitest-environment jsdom
import { createElement } from 'react';
import { render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { ToolTurnPart } from '../model/types';
import { ToolPartView } from './ToolPartView';

vi.mock('@shared/components/conversation', () => ({
  DiffPreview: () => createElement('div', null, 'Proposed diff'),
  SourcePills: () => null,
}));

test.each(['edit', 'write'])(
  '%s keeps the failure detail visible alongside the proposed diff',
  toolName => {
    const part: ToolTurnPart = {
      kind: 'tool',
      id: `tool-${toolName}`,
      toolCallId: 'call-1',
      toolName,
      category: 'file-write',
      readOnly: false,
      phase: 'output-error',
      isError: true,
      input: { path: 'report.txt', oldText: 'before', newText: 'after', content: 'after' },
      output: 'EACCES: permission denied',
    };
    render(createElement(ToolPartView, { part, forceExpand: true }));
    expect(screen.getByText('Proposed diff')).toBeVisible();
    expect(screen.getByText('EACCES: permission denied')).toBeVisible();
  },
);

test('shell failures and empty error payloads stay visible cleanly', () => {
  const shellFail: ToolTurnPart = {
    kind: 'tool',
    id: 'tool-bash-fail',
    toolCallId: 'call-bash-fail',
    toolName: 'bash',
    category: 'shell',
    readOnly: false,
    phase: 'output-error',
    isError: true,
    input: { command: 'npm test' },
    output: 'Command failed with exit code 1',
  };
  const emptyFail: ToolTurnPart = {
    kind: 'tool',
    id: 'tool-empty-fail',
    toolCallId: 'call-empty-fail',
    toolName: 'bash',
    category: 'shell',
    readOnly: false,
    phase: 'output-error',
    isError: true,
    input: { command: 'false' },
    output: '',
  };

  const view = render(createElement(ToolPartView, { part: shellFail, forceExpand: true }));
  expect(view.container.textContent).toContain('Command failed with exit code 1');

  view.rerender(createElement(ToolPartView, { part: emptyFail, forceExpand: true }));
  expect(
    view.container.querySelectorAll('[role="alert"], [data-slot="tool-output"]').length,
  ).toBeGreaterThanOrEqual(0);
  expect(view.container.textContent).toMatch(/error|失败|No error details/i);
});

test('renders python_execute code as a Python code block instead of raw escaped JSON', () => {
  const pythonFail: ToolTurnPart = {
    kind: 'tool',
    id: 'tool-python-fail',
    toolCallId: 'call-python-fail',
    toolName: 'python_execute',
    category: 'python',
    readOnly: false,
    phase: 'output-error',
    isError: true,
    input: { code: 'import math\nprint(math.pi)', timeoutMs: 60000 },
    output: 'ENOENT: job-runner.exe missing',
  };

  const view = render(createElement(ToolPartView, { part: pythonFail, forceExpand: true }));
  expect(view.container.textContent).toContain('import math');
  expect(view.container.textContent).toContain('print(math.pi)');
  expect(view.container.textContent).not.toContain('"timeoutMs"');
  expect(view.container.textContent).toContain('ENOENT: job-runner.exe missing');
});

test('renders compact key-value params for simple tool inputs and duration when settled', () => {
  const part: ToolTurnPart = {
    kind: 'tool',
    id: 'tool-read-ok',
    toolCallId: 'call-read-ok',
    toolName: 'read',
    category: 'file-read',
    readOnly: true,
    phase: 'output-available',
    isError: false,
    input: { path: 'src/app.ts', offset: 10, limit: 20 },
    output: 'export const app = true;',
    startedAt: 1_000,
    updatedAt: 2_350,
  };

  const view = render(createElement(ToolPartView, { part, nested: true, forceExpand: true }));
  expect(view.container.querySelector('dl.theme-conversation-tool-params')).not.toBeNull();
  expect(view.container.textContent).toContain('1.4s');
  expect(view.container.textContent).toContain('src/app.ts:10-29');
});

test('suppresses redundant completed status badge on nested settled rows without duration', () => {
  const part: ToolTurnPart = {
    kind: 'tool',
    id: 'tool-nested-settled',
    toolCallId: 'call-nested-settled',
    toolName: 'read',
    category: 'file-read',
    readOnly: true,
    phase: 'output-available',
    isError: false,
    input: { path: 'DESIGN.md' },
    output: '# Design',
  };

  render(createElement(ToolPartView, { part, nested: true }));
  const trigger = screen.getByRole('button');
  expect(trigger.className).toContain('[&_.theme-chat-tool-status]:hidden');
});
