import { expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8'),
  },
}));

import { LlamaCppGatewayCredentialVault } from './llamacppGatewayCredentialVault';

const createStore = () => {
  const values = new Map<string, unknown>();
  return {
    get: <T>(key: string) => values.get(key) as T | undefined,
    set: <T>(key: string, value: T) => values.set(key, value),
    delete: (key: string) => values.delete(key),
  };
};

test('rotates the LAN token and persists the replacement', () => {
  const vault = new LlamaCppGatewayCredentialVault(createStore());
  const previousLanToken = vault.ensureLanToken();

  const lanToken = vault.regenerateLanToken();

  expect(lanToken).not.toBe(previousLanToken);
  expect(lanToken.startsWith('sk-')).toBe(true);
  expect(vault.getLanToken()).toBe(lanToken);
});

test('creates prefixed LAN tokens when no credentials exist', () => {
  const vault = new LlamaCppGatewayCredentialVault(createStore());

  expect(vault.ensureLanToken().startsWith('sk-')).toBe(true);
});
