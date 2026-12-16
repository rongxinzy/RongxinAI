import { describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '2026.12.16-build.1' },
  net: { fetch: vi.fn() },
}));

import {
  DEFAULT_TELEMETRY_ENDPOINT,
  TELEMETRY_ENABLED_STORE_KEY,
  TELEMETRY_INSTALL_ID_STORE_KEY,
  TelemetryEvent,
} from '../../shared/telemetry/constants';
import type { SqliteStore } from '../sqliteStore';
import { TelemetryClient } from './telemetryClient';

class MemoryStore {
  private readonly values = new Map<string, unknown>();

  get<T>(key: string): T | undefined {
    return this.values.get(key) as T | undefined;
  }

  set(key: string, value: unknown): void {
    this.values.set(key, value);
  }
}

describe('TelemetryClient', () => {
  test('sends anonymous payload and persists generated installId across events', async () => {
    const store = new MemoryStore();
    const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
    const client = new TelemetryClient(store as unknown as SqliteStore, {
      isPackaged: true,
      version: '2026.12.16-build.1',
      platform: 'darwin',
      arch: 'arm64',
      edition: 'lite',
      fetchFn: async (url, init) => {
        sent.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
        return { ok: true, status: 204 };
      },
    });

    expect(await client.send(TelemetryEvent.AppStart)).toBe(true);
    expect(await client.send(TelemetryEvent.UpdateFailed, 'download')).toBe(true);
    expect(sent).toHaveLength(2);
    expect(sent[0].url).toBe(DEFAULT_TELEMETRY_ENDPOINT);
    expect(sent[0].body).toMatchObject({
      event: TelemetryEvent.AppStart,
      version: '2026.12.16-build.1',
      platform: 'darwin',
      arch: 'arm64',
      edition: 'lite',
      channel: 'stable',
    });
    expect(typeof sent[0].body.installId).toBe('string');
    expect(sent[1].body.installId).toBe(sent[0].body.installId);
    expect(sent[1].body.detail).toBe('download');
    expect(store.get<string>(TELEMETRY_INSTALL_ID_STORE_KEY)).toBe(sent[0].body.installId);
  });

  test('skips reporting when disabled by user, enterprise build, or unpackaged dev run', async () => {
    const fetchFn = vi.fn(async () => ({ ok: true, status: 204 }));
    const store = new MemoryStore();
    store.set(TELEMETRY_ENABLED_STORE_KEY, false);

    const optedOut = new TelemetryClient(store as unknown as SqliteStore, {
      isPackaged: true,
      edition: 'lite',
      fetchFn,
    });
    expect(await optedOut.send(TelemetryEvent.AppStart)).toBe(false);

    const enterprise = new TelemetryClient(new MemoryStore() as unknown as SqliteStore, {
      enterpriseBuild: true,
      isPackaged: true,
      edition: 'lite',
      fetchFn,
    });
    expect(await enterprise.send(TelemetryEvent.AppStart)).toBe(false);

    const unpackaged = new TelemetryClient(new MemoryStore() as unknown as SqliteStore, {
      isPackaged: false,
      edition: 'lite',
      fetchFn,
    });
    expect(await unpackaged.send(TelemetryEvent.AppStart)).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  test('never throws when network request fails or returns non-2xx', async () => {
    const failing = new TelemetryClient(new MemoryStore() as unknown as SqliteStore, {
      isPackaged: true,
      edition: 'lite',
      fetchFn: async () => {
        throw new Error('offline');
      },
    });
    expect(await failing.send(TelemetryEvent.AppStart)).toBe(false);

    const rejected = new TelemetryClient(new MemoryStore() as unknown as SqliteStore, {
      isPackaged: true,
      edition: 'lite',
      fetchFn: async () => ({ ok: false, status: 503 }),
    });
    expect(await rejected.send(TelemetryEvent.UpdateApplied, '2026.12.16')).toBe(false);
  });
});
