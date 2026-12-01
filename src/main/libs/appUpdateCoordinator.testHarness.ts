/**
 * Shared fixtures for the app update coordinator tests.
 */
import crypto from 'node:crypto';
import { vi } from 'vitest';

export class MemoryStore {
  private readonly values = new Map<string, unknown>();

  get<T>(key: string): T | undefined {
    return this.values.get(key) as T | undefined;
  }

  set<T>(key: string, value: T): void {
    this.values.set(key, value);
  }

  delete(key: string): void {
    this.values.delete(key);
  }
}

export function signedManifest(
  privateKey: crypto.KeyObject,
  options: {
    version?: string;
    indexSha256?: string;
    indexSize?: number;
    unpackedSize?: number;
    platform?: string;
    arch?: string;
    variant?: string;
    channel?: 'stable' | 'beta';
    includeDesync?: boolean;
  } = {},
) {
  const version = options.version ?? '2026.7.2';
  const platform = options.platform ?? 'darwin';
  const arch = options.arch ?? 'arm64';
  const variant = options.variant ?? (platform === 'darwin' ? 'cpu' : 'lite');
  const channel = options.channel ?? 'stable';
  const indexSha256 = options.indexSha256 ?? 'b'.repeat(64);
  const indexSize = options.indexSize ?? 32;
  const unpackedSize = options.unpackedSize ?? 4096;
  const payload = {
    channel,
    version,
    publishedAt: '2026-08-06T00:00:00.000Z',
    minimumSupportedVersion: '2026.7.1',
    mandatory: false,
    artifact: {
      platform,
      arch,
      variant,
      url: `https://downloads.rongxzyai.com/releases/${version}/${platform}-${arch}-${variant}/${platform === 'win32' ? 'ZhiYuan-Setup.exe' : 'ZhiYuan.dmg'}`,
      size: 1024,
      sha256: 'a'.repeat(64),
      desync:
        options.includeDesync === false
          ? undefined
          : {
              format: 'caidx',
              indexUrl: `https://downloads.rongxzyai.com/releases/${version}/${platform}-${arch}-${variant}/app.caidx`,
              indexSize,
              indexSha256,
              chunkStores: ['https://downloads.rongxzyai.com/chunks/'],
              unpackedSize,
            },
    },
  };
  const payloadBytes = Buffer.from(JSON.stringify(payload));
  return {
    schemaVersion: 1,
    keyId: 'test-release-key',
    algorithm: 'Ed25519',
    payload: payloadBytes.toString('base64url'),
    signature: crypto.sign(null, payloadBytes, privateKey).toString('base64url'),
  };
}

export function manifestFetch(...envelopes: unknown[]) {
  let call = 0;
  return vi.fn(async () => {
    const envelope = envelopes[Math.min(call, envelopes.length - 1)];
    call += 1;
    return new Response(JSON.stringify(envelope), { status: 200 });
  });
}

export function ageReadyStatePastFreshnessWindow(): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 11 * 60 * 1000);
}
