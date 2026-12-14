import { expect, test } from 'vitest';

import { AgentSidebarIndicator } from './constants';
import { deriveAgentSidebarIndicator } from './useAgentSidebarState';

test('deriveAgentSidebarIndicator uses the live stream registry for an active session', () => {
  expect(deriveAgentSidebarIndicator('active-session', {}, new Set(['active-session']))).toBe(
    AgentSidebarIndicator.Running,
  );
});

test('deriveAgentSidebarIndicator marks an unread completed session', () => {
  expect(
    deriveAgentSidebarIndicator('completed-session', { 'completed-session': true }, new Set()),
  ).toBe(AgentSidebarIndicator.CompletedUnread);
});
