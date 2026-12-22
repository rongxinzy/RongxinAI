import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const electronMocks = vi.hoisted(() => ({
  fetch: vi.fn(),
}));

vi.mock('electron', () => ({
  net: { fetch: electronMocks.fetch },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8'),
  },
}));

import { CommunityAuthSessionManager, resolveCommunityAuthOrigin } from './communityAuthSession';

function createStore() {
  const values = new Map<string, unknown>();
  return {
    values,
    store: {
      get<T>(key: string): T | undefined {
        return values.get(key) as T | undefined;
      },
      set<T>(key: string, value: T): void {
        values.set(key, value);
      },
      delete(key: string): void {
        values.delete(key);
      },
    },
  };
}

function tokenPayload(accessToken: string, refreshToken: string, expiresIn = 900) {
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: expiresIn,
    user: { id: 'user-1', email: 'user@example.com' },
  };
}

beforeEach(() => {
  electronMocks.fetch.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('CommunityAuthSessionManager', () => {
  test('keeps access tokens inside encrypted main-process storage', async () => {
    const { store } = createStore();
    const manager = new CommunityAuthSessionManager(() => store);
    manager.saveTokenPayload(tokenPayload('access-1', 'refresh-1'));

    expect(manager.getUser()).toEqual({ id: 'user-1', email: 'user@example.com' });
    await expect(manager.getAccessToken()).resolves.toBe('access-1');
    expect(electronMocks.fetch).not.toHaveBeenCalled();
  });

  test('deduplicates concurrent refreshes and persists rotated tokens', async () => {
    const { store } = createStore();
    const manager = new CommunityAuthSessionManager(() => store);
    manager.saveTokenPayload(tokenPayload('expired-access', 'refresh-1', 1), 0);
    electronMocks.fetch.mockResolvedValue(
      new Response(JSON.stringify(tokenPayload('access-2', 'refresh-2')), { status: 200 }),
    );

    await expect(
      Promise.all([manager.getAccessToken(), manager.getAccessToken(), manager.getAccessToken()]),
    ).resolves.toEqual(['access-2', 'access-2', 'access-2']);
    expect(electronMocks.fetch).toHaveBeenCalledTimes(1);
    await expect(manager.getAccessToken()).resolves.toBe('access-2');
  });

  test('clears the session when refresh credentials are rejected', async () => {
    const { store } = createStore();
    const manager = new CommunityAuthSessionManager(() => store);
    manager.saveTokenPayload(tokenPayload('expired-access', 'refresh-1', 1), 0);
    electronMocks.fetch.mockResolvedValue(
      new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }),
    );

    await expect(manager.getAccessToken()).rejects.toThrow('status 400');
    expect(manager.getUser()).toBeNull();
  });

  test('resolves ZHIYUAN_COMMUNITY_AUTH_URL override with origin normalization and safe fallback', async () => {
    vi.stubEnv('ZHIYUAN_COMMUNITY_AUTH_URL', '');
    expect(resolveCommunityAuthOrigin()).toBe('https://account.rongxzyai.com');

    vi.stubEnv('ZHIYUAN_COMMUNITY_AUTH_URL', 'https://auth.selfhosted.example/custom/path/');
    expect(resolveCommunityAuthOrigin()).toBe('https://auth.selfhosted.example');

    const { store } = createStore();
    const manager = new CommunityAuthSessionManager(() => store);
    manager.saveTokenPayload(tokenPayload('expired-access', 'refresh-1', 1), 0);
    electronMocks.fetch.mockResolvedValue(
      new Response(JSON.stringify(tokenPayload('access-2', 'refresh-2')), { status: 200 }),
    );
    await expect(manager.getAccessToken()).resolves.toBe('access-2');
    expect(electronMocks.fetch).toHaveBeenCalledWith(
      'https://auth.selfhosted.example/v1/auth/refresh',
      expect.objectContaining({ method: 'POST' }),
    );

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('ZHIYUAN_COMMUNITY_AUTH_URL', 'ftp://invalid.example');
    expect(resolveCommunityAuthOrigin()).toBe('https://account.rongxzyai.com');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });
});
