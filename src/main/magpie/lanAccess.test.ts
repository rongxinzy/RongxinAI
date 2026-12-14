import { describe, expect, it, vi } from 'vitest';

import type { LlamaCppServiceConfig } from '../../shared/llamacpp';
import {
  isLlamaCppLanAccessEnabled,
  MAGPIE_LAN_ALLOWED_MODELS,
  syncMagpieLanAccessKey,
} from './lanAccess';

type Call = { route: string; body?: Record<string, unknown> };

type FakeCallerKey = {
  id: string;
  name: string;
  off?: boolean;
  secret?: string;
  models?: string[];
};

function fakeManagement(
  initialKeys: FakeCallerKey[],
  options?: {
    failModelsKey?: boolean;
    ignoreModelsKey?: boolean;
    omitKeysOnAdd?: boolean;
    omitKeysOnModelsKey?: boolean;
  },
) {
  const calls: Call[] = [];
  const keys = new Map(
    initialKeys.map(key => [
      key.id,
      { ...key, ...(key.models ? { models: [...key.models] } : {}) },
    ]),
  );
  let nextId = initialKeys.length;
  const projectKeys = () => [...keys.values()].map(({ secret: _secret, ...rest }) => rest);
  const client = {
    calls,
    keys,
    managementJson: vi.fn(
      async (route: string, init?: RequestInit): Promise<Record<string, unknown>> => {
        const body = init?.body
          ? (JSON.parse(String(init.body)) as Record<string, unknown>)
          : undefined;
        calls.push({ route, body });
        if (route === '/api/caller-keys') return { keys: projectKeys() };
        if (route === '/api/caller-keys/copy-key') {
          const key = keys.get(String(body?.key));
          // Mirrors the real handler: the wrapped access.Update result.
          return { keys: [], secret: key?.secret ?? '' };
        }
        if (route === '/api/caller-keys/add-key') {
          if ([...keys.values()].some(key => key.secret === body?.secret)) {
            throw new Error('Another gateway key already has this key');
          }
          nextId += 1;
          const id = `key-${nextId}`;
          keys.set(id, { id, name: String(body?.name), secret: String(body?.secret) });
          return { keys: options?.omitKeysOnAdd ? [] : projectKeys() };
        }
        if (route === '/api/caller-keys/models-key') {
          if (options?.failModelsKey) {
            throw new Error('models-key failed');
          }
          const key = keys.get(String(body?.key));
          if (key && !options?.ignoreModelsKey) {
            key.models = Array.isArray(body?.models) ? body.models.map(String) : [];
          }
          return { keys: options?.omitKeysOnModelsKey ? [] : projectKeys() };
        }
        if (route === '/api/caller-keys/on-key') {
          const key = keys.get(String(body?.key));
          if (key) key.off = false;
          return { keys: projectKeys() };
        }
        if (route === '/api/caller-keys/remove-key') {
          keys.delete(String(body?.key));
          return { keys: projectKeys() };
        }
        throw new Error(`unexpected route ${route}`);
      },
    ),
  };
  return { client, calls, keys };
}

describe('isLlamaCppLanAccessEnabled', () => {
  it('treats either LAN signal as enabled', () => {
    expect(isLlamaCppLanAccessEnabled({})).toBe(false);
    expect(isLlamaCppLanAccessEnabled({ gatewayAccessMode: 'lan' } as LlamaCppServiceConfig)).toBe(
      true,
    );
    expect(isLlamaCppLanAccessEnabled({ listenHost: '0.0.0.0' })).toBe(true);
    expect(isLlamaCppLanAccessEnabled({ listenHost: '127.0.0.1' })).toBe(false);
  });
});

describe('syncMagpieLanAccessKey', () => {
  it('creates the key once, scopes it strictly to local GPU, and keeps it on later syncs', async () => {
    const { client, calls, keys } = fakeManagement([]);
    await syncMagpieLanAccessKey(client, 'sk-lan-one');
    await syncMagpieLanAccessKey(client, 'sk-lan-one');
    const addCalls = calls.filter(call => call.route === '/api/caller-keys/add-key');
    const scopeCalls = calls.filter(call => call.route === '/api/caller-keys/models-key');
    expect(addCalls).toHaveLength(1);
    expect(addCalls[0].body).toEqual({ name: 'zhiyuan-lan', secret: 'sk-lan-one' });
    expect(scopeCalls).toEqual([
      {
        route: '/api/caller-keys/models-key',
        body: { key: 'key-1', models: [...MAGPIE_LAN_ALLOWED_MODELS] },
      },
    ]);
    expect(keys.get('key-1')?.models).toEqual(['zhiyuan-host-local-gpu/*']);
    expect(calls.some(call => call.route === '/api/caller-keys/remove-key')).toBe(false);
  });

  it('issues only the copy probe when the existing key already holds the secret and local GPU scope', async () => {
    const { client, calls } = fakeManagement([
      {
        id: 'key-1',
        name: 'zhiyuan-lan',
        secret: 'sk-lan-one',
        models: ['zhiyuan-host-local-gpu/*'],
      },
    ]);
    await syncMagpieLanAccessKey(client, 'sk-lan-one');
    expect(calls.map(call => call.route)).toEqual([
      '/api/caller-keys',
      '/api/caller-keys/copy-key',
    ]);
  });

  it('tightens an existing unscoped or overly broad LAN key to local GPU only', async () => {
    const { client, calls, keys } = fakeManagement([
      { id: 'key-1', name: 'zhiyuan-lan', secret: 'sk-lan-one', models: ['openai/*'] },
    ]);
    await syncMagpieLanAccessKey(client, 'sk-lan-one');
    expect(calls.map(call => call.route)).toEqual([
      '/api/caller-keys',
      '/api/caller-keys/copy-key',
      '/api/caller-keys/models-key',
    ]);
    expect(keys.get('key-1')?.models).toEqual(['zhiyuan-host-local-gpu/*']);
  });

  it('replaces the key after the token is regenerated, adding and scoping the new secret first', async () => {
    const { client, calls, keys } = fakeManagement([
      {
        id: 'key-1',
        name: 'zhiyuan-lan',
        secret: 'sk-lan-old',
        models: ['zhiyuan-host-local-gpu/*'],
      },
    ]);
    await syncMagpieLanAccessKey(client, 'sk-lan-new');
    const routes = calls.map(call => call.route);
    // The refreshed secret must be created and scoped before the stale key is removed.
    expect(routes.indexOf('/api/caller-keys/add-key')).toBeLessThan(
      routes.indexOf('/api/caller-keys/models-key'),
    );
    expect(routes.indexOf('/api/caller-keys/models-key')).toBeLessThan(
      routes.indexOf('/api/caller-keys/remove-key'),
    );
    const remove = calls.find(call => call.route === '/api/caller-keys/remove-key');
    expect(remove?.body).toEqual({ key: 'key-1' });
    expect([...keys.values()]).toEqual([
      {
        id: 'key-2',
        name: 'zhiyuan-lan',
        secret: 'sk-lan-new',
        models: ['zhiyuan-host-local-gpu/*'],
      },
    ]);
  });

  it('leaves unrelated keys alone', async () => {
    const { client, calls } = fakeManagement([
      { id: 'key-1', name: 'zhiyuan-lan', secret: 'sk-lan-old' },
      { id: 'key-2', name: 'Laptop', secret: 'sk-other' },
    ]);
    await syncMagpieLanAccessKey(client, 'sk-lan-new');
    const removed = calls
      .filter(call => call.route === '/api/caller-keys/remove-key')
      .map(call => call.body?.key);
    expect(removed).toEqual(['key-1']);
  });

  it.each([false, true])(
    'reuses the matching key after interrupted cleanup, scoping before enabling (off=%s)',
    async off => {
      const { client, calls, keys } = fakeManagement([
        { id: 'key-1', name: 'zhiyuan-lan', secret: 'sk-lan-old' },
        { id: 'key-2', name: 'zhiyuan-lan', secret: 'sk-lan-new', off },
      ]);
      await syncMagpieLanAccessKey(client, 'sk-lan-new');
      expect(calls.filter(call => call.route === '/api/caller-keys/add-key')).toEqual([]);
      expect(calls.filter(call => call.route === '/api/caller-keys/models-key')).toEqual([
        {
          route: '/api/caller-keys/models-key',
          body: { key: 'key-2', models: [...MAGPIE_LAN_ALLOWED_MODELS] },
        },
      ]);
      expect(calls.filter(call => call.route === '/api/caller-keys/on-key')).toEqual(
        off ? [{ route: '/api/caller-keys/on-key', body: { key: 'key-2' } }] : [],
      );
      if (off) {
        const routes = calls.map(call => call.route);
        expect(routes.indexOf('/api/caller-keys/models-key')).toBeLessThan(
          routes.indexOf('/api/caller-keys/on-key'),
        );
      }
      expect(calls.filter(call => call.route === '/api/caller-keys/remove-key')).toEqual([
        { route: '/api/caller-keys/remove-key', body: { key: 'key-1' } },
      ]);
      expect(keys.get('key-2')?.models).toEqual(['zhiyuan-host-local-gpu/*']);
    },
  );

  it('falls back to re-listing caller keys if add-key response omits keys', async () => {
    const { client, keys } = fakeManagement([], { omitKeysOnAdd: true });
    await syncMagpieLanAccessKey(client, 'sk-lan-one');
    expect(keys.get('key-1')?.models).toEqual(['zhiyuan-host-local-gpu/*']);
  });

  it('fails closed by removing a newly created key if models-key scoping fails', async () => {
    const { client, calls, keys } = fakeManagement([], { failModelsKey: true });
    await expect(syncMagpieLanAccessKey(client, 'sk-lan-one')).rejects.toThrow('models-key failed');
    expect(calls.filter(call => call.route === '/api/caller-keys/remove-key')).toEqual([
      { route: '/api/caller-keys/remove-key', body: { key: 'key-1' } },
    ]);
    expect(keys.size).toBe(0);
  });

  it('fails closed if Magpie ignores models-key and leaves the key unscoped', async () => {
    const { client, keys } = fakeManagement([], { ignoreModelsKey: true });
    await expect(syncMagpieLanAccessKey(client, 'sk-lan-one')).rejects.toThrow(
      'model scope was not applied',
    );
    expect(keys.size).toBe(0);
  });

  it('re-lists caller keys when models-key omits keys, succeeding if applied and failing closed if unapplied', async () => {
    const applied = fakeManagement([], { omitKeysOnModelsKey: true });
    await syncMagpieLanAccessKey(applied.client, 'sk-lan-one');
    expect(applied.keys.get('key-1')?.models).toEqual(['zhiyuan-host-local-gpu/*']);
    expect(applied.calls.filter(call => call.route === '/api/caller-keys')).toHaveLength(2);

    const unapplied = fakeManagement([], { omitKeysOnModelsKey: true, ignoreModelsKey: true });
    await expect(syncMagpieLanAccessKey(unapplied.client, 'sk-lan-one')).rejects.toThrow(
      'model scope was not applied',
    );
    expect(unapplied.calls.filter(call => call.route === '/api/caller-keys/remove-key')).toEqual([
      { route: '/api/caller-keys/remove-key', body: { key: 'key-1' } },
    ]);
    expect(unapplied.keys.size).toBe(0);
  });

  it('fails closed by removing a legacy unscoped key if tightening its scope fails', async () => {
    const { client, keys } = fakeManagement(
      [{ id: 'key-1', name: 'zhiyuan-lan', secret: 'sk-lan-one' }],
      { failModelsKey: true },
    );
    await expect(syncMagpieLanAccessKey(client, 'sk-lan-one')).rejects.toThrow('models-key failed');
    expect(keys.size).toBe(0);
  });

  it('rejects an empty token', async () => {
    const { client } = fakeManagement([]);
    await expect(syncMagpieLanAccessKey(client, '  ')).rejects.toThrow('LAN access token');
  });
});
