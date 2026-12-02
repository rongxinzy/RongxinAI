// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { SidebarNavigationView } from './SidebarNavigationView';

afterEach(() => {
  vi.unstubAllGlobals();
});

const baseProps = () => ({
  newConversation: {
    id: 'conversation' as const,
    icon: 'conversation' as const,
    label: 'New task',
    active: false,
    onClick: vi.fn(),
  },
  entries: [],
});

test('keeps the running indicator static', () => {
  const props = baseProps();
  const { container } = render(
    createElement(SidebarNavigationView, {
      ...props,
      entries: [
        {
          id: 'scheduledTasks',
          icon: 'scheduledTasks',
          label: 'Automation',
          active: true,
          running: true,
          onClick: vi.fn(),
        },
      ],
    }),
  );

  const indicator = container.querySelector('[aria-hidden="true"].bg-primary');
  expect(indicator).not.toHaveClass('animate-pulse');
  expect(indicator).not.toHaveClass('motion-safe:animate-pulse');
});
