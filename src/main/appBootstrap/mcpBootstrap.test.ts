import { beforeEach, expect, test, vi } from 'vitest';

import type { McpServerRecord } from '../mcpStore';
import { refreshMcpOAuthHeaders } from './mcpOAuthHeaders';

vi.mock('./runtimeServices', () => ({
  getStore: () => ({ get: () => true }),
  getMcpStore: vi.fn(() => ({
    listServers: () => [],
    getEnabledServers: () => [{ name: 'fixture', enabled: true }],
  })),
}));
vi.mock('./mcpOAuthHeaders', () => ({
  refreshMcpOAuthHeaders: vi.fn(async (records: McpServerRecord[]) => records),
}));

const onConfigurationChanged = vi.fn();
const loadBootstrap = () => import('./mcpBootstrap');

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

test('publishes saved configuration to Pi without connecting to MCP servers', async () => {
  const bootstrap = await loadBootstrap();
  await expect(bootstrap.refreshMcpBridge(onConfigurationChanged)).resolves.toEqual({ tools: 0 });
  expect(onConfigurationChanged).toHaveBeenCalledOnce();
  expect(refreshMcpOAuthHeaders).not.toHaveBeenCalled();
});
